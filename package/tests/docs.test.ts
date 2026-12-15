import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import docsExtension, { DOC_TOOL_IDS, runDocTool } from '../extensions/docs/index.ts';

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'docs-tool-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'paper.pdf'), '%PDF-1.4 placeholder');
  writeFileSync(join(dir, 'report.docx'), 'placeholder');
  writeFileSync(join(dir, 'deck.pptx'), 'placeholder');
  return dir;
}

/** A fake Python runner written in Node, so these tests never need the real tool environment. */
function fakeRunner(t: TestContext, dir: string, body: string) {
  const path = join(dir, 'fake-runner.cjs');
  writeFileSync(path, body);
  t.after(() => rmSync(path, { force: true }));
  return [process.execPath, path];
}

const ECHO = [
  "let raw='';",
  "process.stdin.on('data', (chunk) => (raw += chunk));",
  "process.stdin.on('end', () => {",
  '  const request = JSON.parse(raw);',
  "  process.stdout.write(JSON.stringify({ status: 'completed', result: { received: request } }));",
  '});',
].join('\n');

test('the extension registers the six document tools', () => {
  const registered: { name: string; description: string }[] = [];
  docsExtension({ registerTool: (tool: { name: string; description: string }) => registered.push(tool) } as never);
  assert.deepEqual(registered.map((tool) => tool.name), [...DOC_TOOL_IDS]);
  assert.equal(registered.length, 6);
  assert.ok(registered.some((tool) => tool.name === 'pptx_text_extract'));
});

test('file tools pass absolute paths and snake_case arguments to the runner', async (t) => {
  const dir = workspace(t);
  const command = fakeRunner(t, dir, ECHO);
  const result = await runDocTool({
    cwd: dir,
    tool: 'pdf_text_extract',
    args: { path: 'paper.pdf', startPage: 2, maxPages: 5 },
    command,
  });
  assert.equal(result.status, 'completed');
  const received = (result.result as { received: { tool: string; arguments: Record<string, unknown> } }).received;
  assert.equal(received.tool, 'pdf_text_extract');
  assert.equal(received.arguments.path, join(dir, 'paper.pdf'));
  assert.equal(received.arguments.start_page, 2);
  assert.equal(received.arguments.max_pages, 5);
  assert.equal(received.arguments.startPage, undefined);
});

test('docx mapping covers includeTables and content tools pass raw text', async (t) => {
  const dir = workspace(t);
  const command = fakeRunner(t, dir, ECHO);
  const docx = await runDocTool({ cwd: dir, tool: 'docx_text_extract', args: { path: 'report.docx', includeTables: false }, command });
  const docxArgs = (docx.result as { received: { arguments: Record<string, unknown> } }).received.arguments;
  assert.equal(docxArgs.include_tables, false);

  const md = await runDocTool({ cwd: dir, tool: 'markdown_to_html', args: { markdown: '# hi' }, command });
  const mdArgs = (md.result as { received: { arguments: Record<string, unknown> } }).received.arguments;
  assert.equal(mdArgs.markdown, '# hi');
});

test('pptx extraction resolves workspace paths like the other file tools', async (t) => {
  const dir = workspace(t);
  const command = fakeRunner(t, dir, ECHO);
  const result = await runDocTool({
    cwd: dir,
    tool: 'pptx_text_extract',
    args: { path: 'deck.pptx', timeoutSeconds: 30 },
    command,
  });
  assert.equal(result.status, 'completed');
  const received = (result.result as { received: { tool: string; arguments: Record<string, unknown> } }).received;
  assert.equal(received.tool, 'pptx_text_extract');
  assert.deepEqual(received.arguments, { path: join(dir, 'deck.pptx') });
});

test('runner failures and crashes become structured failed results', async (t) => {
  const dir = workspace(t);
  const failedCommand = fakeRunner(
    t,
    dir,
    "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({status:'failed',error:'工作表不存在: X'})));",
  );
  const failed = await runDocTool({ cwd: dir, tool: 'xlsx_to_csv', args: { path: 'report.docx' }, command: failedCommand });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error || '', /工作表不存在/);

  const crashCommand = fakeRunner(t, dir, "process.stderr.write('boom');process.exit(3);");
  const crashed = await runDocTool({ cwd: dir, tool: 'pdf_text_extract', args: { path: 'paper.pdf' }, command: crashCommand });
  assert.equal(crashed.status, 'failed');
  assert.match(crashed.error || '', /exit 3/);
});

test('a slow runner is killed and reported as a timeout', async (t) => {
  const dir = workspace(t);
  const command = fakeRunner(t, dir, 'setInterval(() => {}, 1000);');
  const result = await runDocTool({ cwd: dir, tool: 'markdown_to_html', args: { markdown: 'x' }, timeoutMs: 300, command });
  assert.equal(result.status, 'failed');
  assert.match(result.error || '', /超时/);
});

test('missing files and paths outside the workspace are rejected', async (t) => {
  const dir = workspace(t);
  const command = fakeRunner(t, dir, ECHO);
  await assert.rejects(
    runDocTool({ cwd: dir, tool: 'pdf_text_extract', args: { path: 'nope.pdf' }, command }),
    /文档输入不可用|leaves the research workspace/,
  );
  await assert.rejects(
    runDocTool({ cwd: dir, tool: 'pdf_text_extract', args: { path: '../escape.pdf' }, command }),
    /leaves the research workspace|文档输入不可用/,
  );
  await assert.rejects(
    runDocTool({ cwd: dir, tool: 'pdf_text_extract', args: {}, command }),
    /缺少工作区内的文件路径/,
  );
});
