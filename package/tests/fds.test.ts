import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import fdsExtension, {
  assertCaseDeck,
  resolveFds,
  runFds,
} from '../extensions/fds/index.ts';

const DECK = "&HEAD CHID='case', TITLE='room' /\n&TAIL /\n";

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'fds-tool-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'case.fds'), DECK);
  return dir;
}

/** A fake FDS written in Node, so the test suite never needs a real solver. */
function fakeFds(t: TestContext, dir: string, body: string) {
  const path = join(dir, 'fake-fds.cjs');
  writeFileSync(path, body);
  t.after(() => rmSync(path, { force: true }));
  return [process.execPath, path];
}

test('the extension registers one model-facing tool', () => {
  const registered: { name: string; description: string }[] = [];
  fdsExtension({
    registerTool: (tool: { name: string; description: string }) => registered.push(tool),
  } as never);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'fds_simulate');
  assert.match(registered[0].description, /never try to install FDS/);
});

test('missing runtime is reported, never installed', () => {
  assert.throws(() => resolveFds('definitely-not-fds', { PATH: '' }), /FDS executable unavailable/);
});

test('a deck without CHID=case is rejected before the solver starts', () => {
  assert.throws(() => assertCaseDeck("&HEAD CHID='room' /", 'deck'), /CHID='case'/);
  assert.doesNotThrow(() => assertCaseDeck(DECK, 'deck'));
});

test('successful run returns structured status, run directory and artifacts', async (t) => {
  const dir = workspace(t);
  const command = fakeFds(
    t,
    dir,
    "const fs=require('node:fs');fs.writeFileSync('case.out','STOP: FDS completed successfully\\n');" +
      "fs.writeFileSync('case_hrr.csv','time,hrr\\n0,0\\n');fs.writeFileSync('case_devc.csv','time,t\\n0,20\\n');",
  );
  const result = await runFds({ cwd: dir, casePath: 'case.fds', command, timeoutMs: 30_000 });
  assert.equal(result.status, 'completed');
  assert.ok(result.runDir && result.runDir.startsWith(dir));
  assert.deepEqual(
    result.artifacts.filter((name) => name !== 'run.log'),
    ['case.fds', 'case.out', 'case_devc.csv', 'case_hrr.csv'],
  );
  assert.equal(result.exitCode, 0);
});

test('ERROR( in case.out fails the run even when the process exits 0', async (t) => {
  const dir = workspace(t);
  const command = fakeFds(
    t,
    dir,
    "const fs=require('node:fs');fs.writeFileSync('case.out','STOP: FDS completed successfully\\nERROR( bad input\\n');" +
      "fs.writeFileSync('case_hrr.csv','time,hrr\\n0,0\\n');",
  );
  const result = await runFds({ cwd: dir, casePath: 'case.fds', command, timeoutMs: 30_000 });
  assert.equal(result.status, 'failed');
  assert.match(result.error || '', /ERROR\(/);
  assert.ok(result.runDir, 'failed runs keep their evidence directory');
});

test('a timeout kills the run and reports it distinctly', async (t) => {
  const dir = workspace(t);
  const command = fakeFds(t, dir, 'setInterval(() => {}, 1000);');
  const result = await runFds({ cwd: dir, casePath: 'case.fds', command, timeoutMs: 300 });
  assert.equal(result.status, 'failed');
  assert.equal(result.timedOut, true);
  assert.match(result.error || '', /timeout/);
});

test('reading or writing outside the workspace is refused', async (t) => {
  const dir = workspace(t);
  await assert.rejects(
    runFds({ cwd: dir, casePath: '../escape.fds', command: [process.execPath, 'noop.cjs'] }),
    /leaves the research workspace|FDS input unavailable/,
  );
});
