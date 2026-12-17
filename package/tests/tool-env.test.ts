import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  findManifestsSync,
  normalizeRequirements,
  requirementsKey,
  toolEnvStatus,
  type ToolEnvManifest,
} from '../extensions/shared/tool-env.ts';

const ROOT = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'tool-env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'package/extensions/demo'), { recursive: true });
  writeFileSync(join(root, 'package/extensions/demo/requirements.txt'), 'pypdf>=6,<8\n# comment\nopenpyxl>=3.1\n');
  writeFileSync(
    join(root, 'package/extensions/demo/manifest.json'),
    JSON.stringify({ env: 'demo', requirements: 'requirements.txt', modules: ['pypdf'], python: '>=3.8' }),
  );
  return root;
}

test('requirements normalization ignores order, comments, CRLF and blank lines', () => {
  const a = normalizeRequirements('pypdf>=6,<8\r\nopenpyxl>=3.1 # pinned\r\n\r\n# note\n');
  const b = normalizeRequirements('openpyxl>=3.1\npypdf>=6,<8\n');
  assert.equal(a, b);
  assert.equal(a, 'openpyxl>=3.1\npypdf>=6,<8');
  assert.equal(requirementsKey(a, '>=3.8'), requirementsKey(b, '>=3.8'), 'same deps must share one key');
  assert.notEqual(requirementsKey(a, '>=3.8'), requirementsKey(b, '>=3.12'), 'python spec participates in the key');
  assert.notEqual(requirementsKey(a, '>=3.8'), requirementsKey(a + '\nnumpy>=2', '>=3.8'));
});

test('manifests are discovered from package/extensions/*/manifest.json', (t) => {
  const root = fixture(t);
  const manifests = findManifestsSync(root);
  assert.equal(manifests.length, 1);
  assert.equal(manifests[0].env, 'demo');
  assert.equal(manifests[0].extension, 'demo');
  assert.deepEqual(manifests[0].modules, ['pypdf']);
  assert.equal(manifests[0].requirements, join(root, 'package/extensions/demo/requirements.txt'));

  const shipped = findManifestsSync(ROOT).find((item) => item.env === 'docs');
  assert.ok(shipped, 'docs manifest should exist in the repo');
  assert.deepEqual(shipped!.modules, ['pypdf', 'docx', 'openpyxl', 'pptx', 'markdown', 'bs4', 'pdfplumber', 'pypdfium2', 'mammoth']);

  const bio = findManifestsSync(ROOT).find((item) => item.env === 'bio');
  assert.ok(bio, 'bio manifest should exist in the repo');
  assert.equal(bio!.extension, 'bio');
  assert.deepEqual(bio!.modules, ['Bio', 'pyteomics']);

  const chem = findManifestsSync(ROOT).find((item) => item.env === 'chem');
  assert.ok(chem, 'chem manifest should exist in the repo');
  assert.equal(chem!.extension, 'chem');
  assert.deepEqual(chem!.modules, ['rdkit', 'PIL']);
});

test('status is unavailable before install, available with a matching marker, stale after changes', (t) => {
  const root = fixture(t);
  const manifest = findManifestsSync(root)[0];
  const fresh = toolEnvStatus(root, manifest);
  assert.equal(fresh.available, false);
  assert.match(fresh.reason || '', /尚未安装/);

  const key = requirementsKey('pypdf>=6,<8\nopenpyxl>=3.1\n', '>=3.8');
  mkdirSync(join(root, '.pi/tool-envs/demo/venv/Scripts'), { recursive: true });
  writeFileSync(join(root, '.pi/tool-envs/demo/venv/Scripts/python.exe'), 'stub');
  const entry = {
    env: 'demo',
    key,
    dir: 'demo',
    python: 'demo/venv/Scripts/python.exe',
    pythonVersion: '3.13.0',
    installedAt: '2026-01-01T00:00:00.000Z',
    requirements: 'package/extensions/demo/requirements.txt',
    modules: ['pypdf'],
  };
  writeFileSync(join(root, '.pi/tool-envs/index.json'), JSON.stringify({ version: 1, envs: { demo: entry } }));
  const ready = toolEnvStatus(root, manifest);
  assert.equal(ready.available, true);
  assert.equal(ready.pythonVersion, '3.13.0');

  // Requirements change -> the old install must be reported as stale instead of silently reused.
  writeFileSync(join(root, 'package/extensions/demo/requirements.txt'), 'pypdf>=6,<8\nopenpyxl>=3.1\nnumpy>=2\n');
  const stale = toolEnvStatus(root, manifest);
  assert.equal(stale.available, false);
  assert.match(stale.reason || '', /依赖清单已变更/);

  // Alias entry: another env name reusing the same dir is reported with aliasOf.
  writeFileSync(join(root, 'package/extensions/demo/requirements.txt'), 'pypdf>=6,<8\nopenpyxl>=3.1\n');
  writeFileSync(
    join(root, '.pi/tool-envs/index.json'),
    JSON.stringify({
      version: 1,
      envs: {
        demo: entry,
        twin: { ...entry, env: 'twin', requirements: 'package/extensions/twin/requirements.txt', aliasOf: 'demo' },
      },
    }),
  );
  const twin: ToolEnvManifest = { ...manifest, env: 'twin', extension: 'twin' };
  const aliased = toolEnvStatus(root, twin);
  assert.equal(aliased.available, true);
  assert.equal(aliased.dir, 'demo');
  assert.equal(aliased.aliasOf, 'demo');
});
