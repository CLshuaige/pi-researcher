import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { deflateRawSync, deflateSync } from 'node:zlib';
import docsExtension, { DOC_TOOL_IDS, runDocumentTool } from '../extensions/docs/index.ts';
import { htmlToText, markdownToHtml } from '../extensions/docs/markdown.ts';

// ---------- helpers to build tiny OOXML / PDF fixtures without any dependency ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, compressed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuf);
    offset += 30 + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  const count = Object.keys(files).length;
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, end]);
}

function buildDocx(): Buffer {
  return buildZip({
    'word/document.xml':
      '<w:document xmlns:w="w"><w:body>' +
      '<w:p><w:r><w:t>第一段</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Second &amp; line</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>H1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>H2</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '</w:body></w:document>',
  });
}

function buildXlsx(): Buffer {
  return buildZip({
    'xl/workbook.xml':
      '<workbook xmlns:r="r"><sheets><sheet name="数据" sheetId="1" r:id="rId1"/><sheet name="Other" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>名称</t></si><si><t>数值</t></si><si><t>甲, "乙"</t></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>3.5</v></c></row>' +
      '</sheetData></worksheet>',
    'xl/worksheets/sheet2.xml':
      '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>第二表</t></is></c><c r="C1"><v>1</v></c></row></sheetData></worksheet>',
  });
}

function pdfObject(number: number, body: string, stream?: Buffer): Buffer {
  if (!stream) return Buffer.from(`${number} 0 obj\n${body}\nendobj\n`, 'latin1');
  return Buffer.concat([
    Buffer.from(`${number} 0 obj\n${body}\nstream\n`, 'latin1'),
    stream,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
  ]);
}

function buildPdf(): Buffer {
  const content = deflateSync(Buffer.from('BT /F1 12 Tf 72 720 Td (Hello FDS) Tj 0 -14 Td (Second line) Tj ET', 'latin1'));
  const cmap = Buffer.from(
    'begincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' +
      '2 beginbfchar\n<0001> <4E2D>\n<0002> <6587>\nendbfchar\nendcmap',
    'latin1',
  );
  const content2 = Buffer.from('BT /F2 12 Tf 72 700 Td <00010002> Tj ET', 'latin1');
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n', 'latin1'),
    pdfObject(1, '<< /Type /Catalog /Pages 2 0 R >>'),
    pdfObject(2, '<< /Type /Pages /Kids [3 0 R 7 0 R] /Count 2 >>'),
    pdfObject(3, '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>'),
    pdfObject(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
    pdfObject(5, `<< /Length ${content.length} /Filter /FlateDecode >>`, content),
    pdfObject(6, `<< /Length ${cmap.length} >>`, cmap),
    pdfObject(7, '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F2 8 0 R >> >> /Contents 9 0 R >>'),
    pdfObject(8, '<< /Type /Font /Subtype /Type0 /BaseFont /Test /Encoding /Identity-H /ToUnicode 6 0 R >>'),
    pdfObject(9, '<< /Length ' + content2.length + ' >>', content2),
    Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1'),
  ]);
}

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'docs-tool-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'paper.pdf'), buildPdf());
  writeFileSync(join(dir, 'doc.docx'), buildDocx());
  writeFileSync(join(dir, 'sheet.xlsx'), buildXlsx());
  return dir;
}

test('the extension registers the five document tools', () => {
  const registered: { name: string; description: string }[] = [];
  docsExtension({ registerTool: (tool: { name: string; description: string }) => registered.push(tool) } as never);
  assert.deepEqual(registered.map((tool) => tool.name), [...DOC_TOOL_IDS]);
  assert.equal(registered.length, 5);
});

test('Markdown renders headings, code, tables, lists, quotes and inline styles', () => {
  const html = markdownToHtml(
    [
      '# 标题',
      '',
      '带 **粗体**、*斜体*、`code` 和 [链接](https://example.com/a?x=1&y=2)。',
      '',
      '```python',
      'print("hi")',
      '```',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '- 一',
      '- 二',
      '',
      '> 引用',
    ].join('\n'),
  );
  assert.match(html, /<h1>标题<\/h1>/);
  assert.match(html, /<strong>粗体<\/strong>/);
  assert.match(html, /<em>斜体<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.com\/a\?x=1&amp;y=2">链接<\/a>/);
  assert.match(html, /<pre><code class="language-python">print\(&quot;hi&quot;\)<\/code><\/pre>/);
  assert.match(html, /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
  assert.match(html, /<ul><li>一<\/li><li>二<\/li><\/ul>/);
  assert.match(html, /<blockquote><p>引用<\/p><\/blockquote>/);
});

test('HTML to text strips scripts/styles and keeps title, links and entities', () => {
  const page = htmlToText(
    '<html><head><title>标题 &amp; 测试</title><style>.a{color:red}</style></head>' +
      '<body><script>alert(1)</script><h1>正文</h1><p>第一段&nbsp;&lt;ok&gt;</p>' +
      '<a href="https://example.com/x">链接一</a></body></html>',
    200_000,
  );
  assert.equal(page.title, '标题 & 测试');
  assert.equal(page.links.length, 1);
  assert.deepEqual(page.links[0], { text: '链接一', href: 'https://example.com/x' });
  assert.match(page.text, /正文/);
  assert.match(page.text, /第一段 <ok>/);
  assert.ok(!page.text.includes('alert'));
  assert.ok(!page.text.includes('color:red'));
});

test('DOCX extraction returns paragraphs, tables and combined text', (t) => {
  const dir = workspace(t);
  const result = runDocumentTool('docx_text_extract', dir, { path: 'doc.docx' });
  assert.equal(result.status, 'completed');
  const value = result.result as { text: string; paragraph_count: number; table_count: number; tables: string[][][]; truncated: boolean };
  assert.equal(value.paragraph_count, 2);
  assert.equal(value.table_count, 1);
  assert.deepEqual(value.tables[0], [['H1', 'H2'], ['1', '2']]);
  assert.match(value.text, /第一段/);
  assert.match(value.text, /Second & line/);
  assert.match(value.text, /H1 \| H2/);
  assert.equal(value.truncated, false);
});

test('XLSX converts a sheet to CSV with escaping and honors maxRows/sheet', (t) => {
  const dir = workspace(t);
  const first = runDocumentTool('xlsx_to_csv', dir, { path: 'sheet.xlsx' });
  assert.equal(first.status, 'completed');
  const value = first.result as { sheet: string; csv: string; rows: number; truncated: boolean };
  assert.equal(value.sheet, '数据');
  assert.equal(value.rows, 2);
  assert.equal(value.csv, '名称,数值\n"甲, ""乙""",3.5');

  const second = runDocumentTool('xlsx_to_csv', dir, { path: 'sheet.xlsx', sheet: 'Other' });
  assert.equal((second.result as { csv: string }).csv, '第二表,,1');

  const limited = runDocumentTool('xlsx_to_csv', dir, { path: 'sheet.xlsx', maxRows: 1 });
  assert.equal((limited.result as { rows: number; truncated: boolean }).rows, 1);
  assert.equal((limited.result as { truncated: boolean }).truncated, true);

  const missing = runDocumentTool('xlsx_to_csv', dir, { path: 'sheet.xlsx', sheet: '没有' });
  assert.equal(missing.status, 'failed');
  assert.match(missing.error || '', /工作表不存在/);
});

test('PDF extraction reads FlateDecode text and ToUnicode CID fonts across pages', (t) => {
  const dir = workspace(t);
  const result = runDocumentTool('pdf_text_extract', dir, { path: 'paper.pdf' });
  assert.equal(result.status, 'completed');
  const value = result.result as { page_count: number; extracted_pages: number; start_page: number; text: string; truncated: boolean; characters: number };
  assert.equal(value.page_count, 2);
  assert.equal(value.extracted_pages, 2);
  assert.equal(value.start_page, 1);
  assert.equal(value.text, 'Hello FDS\nSecond line\n\n中文');
  assert.equal(value.truncated, false);

  const second = runDocumentTool('pdf_text_extract', dir, { path: 'paper.pdf', startPage: 2, maxPages: 1 });
  const page2 = second.result as { text: string; extracted_pages: number; start_page: number; truncated: boolean };
  assert.equal(page2.text, '中文');
  assert.equal(page2.extracted_pages, 1);
  assert.equal(page2.start_page, 2);
  assert.equal(page2.truncated, false);
});

test('missing files and paths outside the workspace fail as structured errors', (t) => {
  const dir = workspace(t);
  const missing = runDocumentTool('pdf_text_extract', dir, { path: 'nope.pdf' });
  assert.equal(missing.status, 'failed');
  assert.match(missing.error || '', /文档输入不可用|leaves the research workspace/);

  const escape = runDocumentTool('pdf_text_extract', dir, { path: '../outside.pdf' });
  assert.equal(escape.status, 'failed');
  assert.match(escape.error || '', /leaves the research workspace|文档输入不可用/);

  const badMarkdown = runDocumentTool('markdown_to_html', dir, { markdown: '' });
  assert.equal(badMarkdown.status, 'failed');
  assert.match(badMarkdown.error || '', /markdown/);

  const badHtml = runDocumentTool('html_to_text', dir, { html: 42 });
  assert.equal(badHtml.status, 'failed');
});

test('content tools complete on valid input', (t) => {
  const dir = workspace(t);
  const md = runDocumentTool('markdown_to_html', dir, { markdown: '# hi' });
  assert.equal(md.status, 'completed');
  assert.equal((md.result as { html: string; length: number }).html, '<h1>hi</h1>');
  const html = runDocumentTool('html_to_text', dir, { html: '<p>你好</p>' });
  assert.equal(html.status, 'completed');
  assert.equal((html.result as { text: string }).text, '你好');
});
