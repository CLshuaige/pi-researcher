import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import bioExtension, { BIO_MANIFEST, BIO_TOOL_IDS, runBioTool } from '../extensions/bio/index.ts';

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'bio-tool-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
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

test('the extension registers the bio tools and declares its tool env', () => {
  const registered: { name: string; description: string }[] = [];
  bioExtension({ registerTool: (tool: { name: string; description: string }) => registered.push(tool) } as never);
  assert.deepEqual(registered.map((tool) => tool.name), [...BIO_TOOL_IDS]);
  assert.equal(registered.length, 12);
  assert.equal(BIO_MANIFEST.env, 'bio');
  assert.equal(BIO_MANIFEST.extension, 'bio');
  assert.deepEqual(BIO_MANIFEST.modules, ['Bio', 'pyteomics']);
  assert.ok(
    BIO_MANIFEST.requirements.replace(/\\/g, '/').endsWith('package/extensions/bio/requirements.txt'),
  );
  for (const id of [
    'bio_gff3_stats',
    'bio_gff3_to_tsv',
    'bio_peptide_monoisotopic_mass',
    'bio_peptide_gravy',
    'bio_peptide_decoy_sequence',
    'bio_peptide_mass_to_mz',
    'bio_peptide_mz_to_neutral_mass',
  ]) assert.ok((BIO_TOOL_IDS as readonly string[]).includes(id), id);
});

test('arguments are forwarded to the runner and timeoutSeconds is stripped', async (t) => {
  const dir = workspace(t);
  const command = fakeRunner(t, dir, ECHO);
  const result = await runBioTool({
    cwd: dir,
    tool: 'bio_motif_search',
    args: { sequence: 'ATATAT', motif: 'ATA', overlapping: false, timeoutSeconds: 30 },
    command,
  });
  assert.equal(result.status, 'completed');
  const received = (result.result as { received: { tool: string; arguments: Record<string, unknown> } }).received;
  assert.equal(received.tool, 'bio_motif_search');
  assert.deepEqual(received.arguments, { sequence: 'ATATAT', motif: 'ATA', overlapping: false });
});

test('unknown tool ids are rejected before spawning anything', async (t) => {
  const dir = workspace(t);
  await assert.rejects(
    runBioTool({ cwd: dir, tool: 'bio_not_a_tool', args: {}, command: fakeRunner(t, dir, ECHO) }),
    /未知的生物工具/,
  );
});

test('runner failures and crashes become structured failed results', async (t) => {
  const dir = workspace(t);
  const failedCommand = fakeRunner(
    t,
    dir,
    "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({status:'failed',error:'sequence 含有不支持的符号: X'})));",
  );
  const failed = await runBioTool({ cwd: dir, tool: 'bio_sequence_stats', args: { sequence: 'ACGTX' }, command: failedCommand });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error || '', /不支持的符号/);

  const crashCommand = fakeRunner(t, dir, "process.stderr.write('boom');process.exit(3);");
  const crashed = await runBioTool({ cwd: dir, tool: 'bio_translate', args: { sequence: 'ATG' }, command: crashCommand });
  assert.equal(crashed.status, 'failed');
  assert.match(crashed.error || '', /exit 3/);
});

test('a slow runner is killed and reported as a timeout', async (t) => {
  const dir = workspace(t);
  const command = fakeRunner(t, dir, 'setInterval(() => {}, 1000);');
  const result = await runBioTool({ cwd: dir, tool: 'bio_reverse_complement', args: { sequence: 'ACGT' }, timeoutMs: 300, command });
  assert.equal(result.status, 'failed');
  assert.match(result.error || '', /超时/);
});

test('an unparseable runner output fails cleanly', async (t) => {
  const dir = workspace(t);
  const command = fakeRunner(t, dir, "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('not json'));");
  const result = await runBioTool({ cwd: dir, tool: 'bio_protein_molecular_weight', args: { sequence: 'ACDE' }, command });
  assert.equal(result.status, 'failed');
  assert.match(result.error || '', /无法解析|异常退出/);
});
