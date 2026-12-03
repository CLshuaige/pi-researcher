import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { syncModelConfiguration } from './sync-models.mjs';

const temporaryDirectories = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'sync-models-'));
  temporaryDirectories.push(root);
  const configDir = join(root, 'package/config');
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, 'models.json'), JSON.stringify({
    providers: {
      blsc: {
        name: 'Template BLSC', baseUrl: 'https://template.example/v1', api: 'openai-completions',
        apiKey: '$TEMPLATE_KEY', authHeader: true, headers: { 'X-Template': 'yes' },
        models: [{ id: 'Kimi-K3', name: 'Template Kimi' }, { id: 'Qwen3.8-Max', name: 'Template Qwen' }],
      },
      fresh: { name: 'Fresh', models: [{ id: 'fresh-model', name: 'Fresh model' }] },
    },
  }));
  return root;
}
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

test('merges missing IDs while preserving user provider fields, models, and providers', async () => {
  const root = await fixture();
  const agentDir = join(root, 'runtime');
  await mkdir(agentDir);
  const before = {
    providers: {
      blsc: {
        name: 'User BLSC', baseUrl: 'https://user.example/v2', api: 'openai-completions',
        apiKey: 'user-key-value', authHeader: false, headers: { 'X-User': 'yes' },
        models: [{ id: 'Kimi-K3', name: 'User Kimi' }, { id: 'custom-model', name: 'Custom' }],
      },
      local: { name: 'Local', models: [{ id: 'local-model', name: 'Local model' }] },
    },
  };
  await writeFile(join(agentDir, 'models.json'), JSON.stringify(before));

  assert.equal(await syncModelConfiguration(root, agentDir), true);
  const after = JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8'));
  assert.deepEqual(after.providers.blsc, {
    ...before.providers.blsc,
    models: [...before.providers.blsc.models, { id: 'Qwen3.8-Max', name: 'Template Qwen' }],
  });
  assert.deepEqual(after.providers.local, before.providers.local);
  assert.deepEqual(after.providers.fresh, {
    name: 'Fresh', models: [{ id: 'fresh-model', name: 'Fresh model' }],
  });
  if (process.platform !== 'win32')
    assert.equal((await stat(join(agentDir, 'models.json'))).mode & 0o777, 0o600);
});

test('initializes a missing runtime and honors relative PI_CODING_AGENT_DIR', async () => {
  const root = await fixture();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = 'custom/agent';
  try {
    assert.equal(await syncModelConfiguration(root), true);
    const config = JSON.parse(await readFile(resolve(root, 'custom/agent/models.json'), 'utf8'));
    assert.deepEqual(config.providers.blsc.models.map(model => model.id), ['Kimi-K3', 'Qwen3.8-Max']);
    if (process.platform !== 'win32')
      assert.equal((await stat(resolve(root, 'custom/agent/models.json'))).mode & 0o777, 0o600);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});

test('does not replace same-ID definitions and is idempotent after adding a provider', async () => {
  const root = await fixture();
  const agentDir = join(root, '.pi/agent');
  await mkdir(agentDir, { recursive: true });
  const runtime = { providers: { blsc: { models: [{ id: 'Kimi-K3', name: 'User override' }, { id: 'Qwen3.8-Max', name: 'Existing custom definition' }] } } };
  await writeFile(join(agentDir, 'models.json'), JSON.stringify(runtime));
  assert.equal(await syncModelConfiguration(root), true);
  const output = await readFile(join(agentDir, 'models.json'), 'utf8');
  const config = JSON.parse(output);
  assert.equal(config.providers.blsc.models[0].name, 'User override');
  assert.equal(config.providers.blsc.models[1].name, 'Existing custom definition');
  assert.deepEqual(config.providers.fresh, { name: 'Fresh', models: [{ id: 'fresh-model', name: 'Fresh model' }] });
  const modified = await stat(join(agentDir, 'models.json'));
  assert.equal(await syncModelConfiguration(root), false);
  assert.equal(await readFile(join(agentDir, 'models.json'), 'utf8'), output);
  assert.equal((await stat(join(agentDir, 'models.json'))).mtimeMs, modified.mtimeMs);
});

test('fills missing provider API while preserving model-level API and credentials', async () => {
  const root = await fixture();
  const agentDir = join(root, '.pi/agent');
  await mkdir(agentDir, { recursive: true });
  const runtime = {
    providers: {
      blsc: {
        name: 'User BLSC', baseUrl: 'https://user.example/v2', apiKey: 'user-key-value',
        authHeader: false, headers: { 'X-User': 'yes' },
        models: [{ id: 'Kimi-K3', name: 'User Kimi', api: 'openai-completions' }],
      },
    },
  };
  await writeFile(join(agentDir, 'models.json'), JSON.stringify(runtime));
  assert.equal(await syncModelConfiguration(root), true);
  const config = JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8'));
  assert.equal(config.providers.blsc.api, 'openai-completions');
  assert.equal(config.providers.blsc.models[0].api, 'openai-completions');
  assert.equal(config.providers.blsc.baseUrl, 'https://user.example/v2');
  assert.equal(config.providers.blsc.apiKey, 'user-key-value');
  assert.equal(config.providers.blsc.authHeader, false);
  assert.deepEqual(config.providers.blsc.headers, { 'X-User': 'yes' });
});

test('rejects invalid runtime JSON without overwriting it', async () => {
  const root = await fixture();
  const agentDir = join(root, '.pi/agent');
  await mkdir(agentDir, { recursive: true });
  const invalid = '{invalid';
  await writeFile(join(agentDir, 'models.json'), invalid);
  await assert.rejects(syncModelConfiguration(root), SyntaxError);
  assert.equal(await readFile(join(agentDir, 'models.json'), 'utf8'), invalid);
});

test('enables reasoning effort for the previous bundled Kimi Pro definition only', async () => {
  const root = await fixture();
  const templatePath = join(root, 'package/config/models.json');
  const template = JSON.parse(await readFile(templatePath, 'utf8'));
  const model = {
    id: 'Kimi-K3.1-Pro', name: 'BLSC Kimi-K3.1-Pro', reasoning: true,
    compat: { thinkingFormat: 'deepseek', supportsReasoningEffort: true },
  };
  template.providers.blsc.models.push(model);
  await writeFile(templatePath, JSON.stringify(template));
  const previous = { ...model, compat: { ...model.compat, supportsReasoningEffort: false } };
  for (const [agentDir, existing, expected] of [
    ['stock', previous, model],
    ['custom', { ...previous, name: 'Custom Kimi' }, { ...previous, name: 'Custom Kimi' }],
  ]) {
    const config = structuredClone(template);
    config.providers.blsc.models[2] = existing;
    await mkdir(join(root, agentDir));
    const path = join(root, agentDir, 'models.json');
    await writeFile(path, JSON.stringify(config));
    assert.equal(await syncModelConfiguration(root, agentDir), agentDir === 'stock');
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).providers.blsc.models[2], expected);
    assert.equal(await syncModelConfiguration(root, agentDir), false);
  }
});
