import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import pptExtension, { preparePptPaths, runPptExport } from '../extensions/ppt/index.ts';

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'ppt-tool-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'deck.html'),
    '<html><body><section class="slide" data-layout="cover"><h1>示例</h1></section></body></html>',
  );
  return dir;
}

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
  "  process.stdout.write(JSON.stringify({ status: 'completed', result: { pptx: request.output_path, slides: 1, theme: request.theme, aspect_ratio: request.aspect_ratio, bytes: 1024, layouts: { cover: 1 }, request } }));",
  '});',
].join('\n');

test('the extension registers pptx_export', () => {
  const registered: { name: string }[] = [];
  pptExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);
  assert.deepEqual(registered.map((tool) => tool.name), ['pptx_export']);
});

test('paths are workspace-confined and output defaults to the HTML name', (t) => {
  const dir = workspace(t);
  const { html, output } = preparePptPaths(dir, 'deck.html');
  assert.equal(html, join(dir, 'deck.html'));
  assert.equal(output, join(dir, 'deck.pptx'));
  assert.throws(() => preparePptPaths(dir, '../deck.html'), /leaves the research workspace/);
  assert.throws(() => preparePptPaths(dir, 'missing.html'), /幻灯片 HTML 不可用/);
  writeFileSync(join(dir, 'deck.txt'), 'not html');
  assert.throws(() => preparePptPaths(dir, 'deck.txt'), /\.html/);
});

test('the runner receives the normalized request', async (t) => {
  const dir = workspace(t);
  const command = fakeRunner(t, dir, ECHO);
  const result = await runPptExport({
    cwd: dir,
    htmlPath: 'deck.html',
    theme: 'pitch',
    aspectRatio: '4:3',
    command,
  });
  assert.equal(result.status, 'completed');
  const request = (result as unknown as { request: Record<string, unknown> }).request;
  assert.equal(request.theme, 'pitch');
  assert.equal(request.aspect_ratio, '4:3');
  assert.equal(request.workspace_root, dir);
  assert.equal(request.html_path, join(dir, 'deck.html'));
  assert.equal(result.slides, 1);
});

test('renderer failures and crashes become structured errors', async (t) => {
  const dir = workspace(t);
  const failed = fakeRunner(
    t,
    dir,
    "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({status:'failed',error:'没有找到幻灯片'})));",
  );
  const failedResult = await runPptExport({ cwd: dir, htmlPath: 'deck.html', command: failed });
  assert.equal(failedResult.status, 'failed');
  assert.match(failedResult.error || '', /没有找到幻灯片/);

  const crash = fakeRunner(t, dir, "process.stderr.write('boom');process.exit(2);");
  const crashed = await runPptExport({ cwd: dir, htmlPath: 'deck.html', command: crash });
  assert.equal(crashed.status, 'failed');
  assert.match(crashed.error || '', /exit 2/);

  const slow = fakeRunner(t, dir, 'setInterval(() => {}, 1000);');
  const timeout = await runPptExport({ cwd: dir, htmlPath: 'deck.html', timeoutMs: 300, command: slow });
  assert.equal(timeout.status, 'failed');
  assert.match(timeout.error || '', /超时/);
});

test('a mismatched base interpreter is reported instead of silently skipped', async (t) => {
  const dir = workspace(t);
  const previous = process.env.TOOL_ENV_PYTHON;
  process.env.TOOL_ENV_PYTHON = join(dir, 'nope-python');
  t.after(() => {
    if (previous === undefined) delete process.env.TOOL_ENV_PYTHON;
    else process.env.TOOL_ENV_PYTHON = previous;
  });
  await assert.rejects(
    runPptExport({ cwd: dir, htmlPath: 'deck.html', root: dir }),
    /PPT 导出环境不可用/,
  );
});
