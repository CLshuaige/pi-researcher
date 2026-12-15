/** Pure-Node DOCX / XLSX text extraction on top of the built-in zlib. */
import { posix as posixPath } from 'node:path';
import { ZipArchive } from './zip.ts';
import { decodeEntities } from './markdown.ts';

export interface DocxResult {
  text: string;
  truncated: boolean;
  paragraph_count: number;
  table_count: number;
  tables: string[][][];
}

export interface XlsxResult {
  sheet: string;
  csv: string;
  rows: number;
  truncated: boolean;
}

function clip(text: string, limit: number): { text: string; truncated: boolean } {
  return text.length > limit ? { text: text.slice(0, limit), truncated: true } : { text, truncated: false };
}

/** Text of one `<w:p>` run sequence: `<w:t>` content with tabs and soft breaks. */
function paragraphText(xml: string): string {
  let out = '';
  for (const match of xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)\s*\/>/g)) {
    if (match[0].startsWith('<w:t')) out += decodeEntities(match[1] ?? '');
    else if (match[0].startsWith('<w:tab')) out += '\t';
    else out += '\n';
  }
  return out;
}

export function extractDocx(data: Buffer, includeTables: boolean, limit: number): DocxResult {
  const archive = new ZipArchive(data);
  if (!archive.has('word/document.xml')) throw new Error('不是有效的 .docx 文件（缺少 word/document.xml）');
  const document = archive.text('word/document.xml');

  const tables: string[][][] = [];
  if (includeTables) {
    for (const tableMatch of document.matchAll(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g)) {
      const rows: string[][] = [];
      for (const rowMatch of tableMatch[0].matchAll(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g)) {
        const cells: string[] = [];
        for (const cellMatch of rowMatch[0].matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)) {
          const pieces: string[] = [];
          for (const piece of cellMatch[0].matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
            const text = paragraphText(piece[0]).trim();
            if (text) pieces.push(text);
          }
          cells.push(pieces.join('\n'));
        }
        rows.push(cells);
      }
      tables.push(rows);
      if (tables.length >= 20) break;
    }
  }

  const body = document.replace(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g, '');
  const paragraphs: string[] = [];
  for (const match of body.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
    const text = paragraphText(match[0]).trim();
    if (text) paragraphs.push(text);
  }

  const parts = [...paragraphs];
  for (const table of tables) {
    for (const row of table) parts.push(row.join(' | '));
  }
  const clipped = clip(parts.join('\n'), limit);
  return {
    text: clipped.text,
    truncated: clipped.truncated,
    paragraph_count: paragraphs.length,
    table_count: tables.length,
    tables,
  };
}

function columnIndex(cellRef: string | undefined): number {
  const match = /^([A-Za-z]+)/.exec(cellRef ?? '');
  if (!match) return -1;
  let index = 0;
  for (const ch of match[1].toUpperCase()) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function readRelationships(archive: ZipArchive, path: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!archive.has(path)) return map;
  const xml = archive.text(path);
  for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = match[1];
    const id = /\bId\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    const target = /\bTarget\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    if (id && target) map.set(id, target);
  }
  return map;
}

export function xlsxToCsv(
  data: Buffer,
  options: { sheet?: string; maxRows: number },
  limit: number,
): XlsxResult {
  const archive = new ZipArchive(data);
  if (!archive.has('xl/workbook.xml')) throw new Error('不是有效的 .xlsx 文件（缺少 xl/workbook.xml）');
  const workbook = archive.text('xl/workbook.xml');
  const rels = readRelationships(archive, 'xl/_rels/workbook.xml.rels');
  const sheets: { name: string; path: string }[] = [];
  for (const match of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attrs = match[1];
    const name = decodeEntities(/\bname\s*=\s*"([^"]*)"/.exec(attrs)?.[1] ?? '');
    const relId = /\br:id\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    const target = relId ? rels.get(relId) : undefined;
    if (name && target) {
      const normalized = target.startsWith('/') ? target.slice(1) : posixPath.normalize(posixPath.join('xl', target));
      sheets.push({ name, path: normalized });
    }
  }
  if (!sheets.length) throw new Error('工作簿中没有工作表');
  const wanted = options.sheet
    ? sheets.find((sheet) => sheet.name === options.sheet)
    : sheets[0];
  if (!wanted) {
    throw new Error(`工作表不存在：${options.sheet}（可用：${sheets.map((sheet) => sheet.name).join('、')}）`);
  }
  if (!archive.has(wanted.path)) throw new Error(`缺少工作表数据：${wanted.path}`);

  const shared: string[] = [];
  if (archive.has('xl/sharedStrings.xml')) {
    const xml = archive.text('xl/sharedStrings.xml');
    for (const match of xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) {
      let value = '';
      for (const text of match[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) value += decodeEntities(text[1]);
      shared.push(value);
    }
  }

  const sheetXml = archive.text(wanted.path);
  const lines: string[] = [];
  let rows = 0;
  let truncated = false;
  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (rows >= options.maxRows) {
      truncated = true;
      break;
    }
    const cells: string[] = [];
    let nextColumn = 0;
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] ?? '';
      const column = columnIndex(/\br\s*=\s*"([^"]*)"/.exec(attrs)?.[1]);
      const target = column >= 0 ? column : nextColumn;
      while (cells.length < target) cells.push('');
      const type = /\bt\s*=\s*"([^"]*)"/.exec(attrs)?.[1] ?? 'n';
      let value = '';
      if (type === 'inlineStr') {
        for (const text of inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) value += decodeEntities(text[1]);
      } else {
        const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '';
        if (type === 's') value = shared[Number(raw)] ?? '';
        else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'str' || type === 'e') value = decodeEntities(raw);
        else value = decodeEntities(raw);
      }
      cells[target] = value;
      nextColumn = target + 1;
    }
    lines.push(cells.map(csvCell).join(','));
    rows++;
  }

  const joined = lines.join('\n');
  const clipped = clip(joined, limit);
  return {
    sheet: wanted.name,
    csv: clipped.text,
    rows,
    truncated: truncated || clipped.truncated,
  };
}
