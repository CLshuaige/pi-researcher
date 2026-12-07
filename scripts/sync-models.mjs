import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export async function syncModelConfiguration(root, agentDir) {
  root = resolve(root);
  const directory = resolve(root, agentDir || process.env.PI_CODING_AGENT_DIR || '.pi/agent');
  const target = join(directory, 'models.json');
  const template = JSON.parse(await readFile(join(root, 'package/config/models.json'), 'utf8'));
  let config;
  let changed = false;
  try {
    config = JSON.parse(await readFile(target, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    config = template;
    changed = true;
  }
  config.providers ||= {};
  for (const [id, source] of Object.entries(template.providers || {})) {
    // "$VAR" 占位符按真实环境值渲染；变量为空则保留现有值，UI 手填的明文不会被清掉
    const reference = String(source.apiKey || '');
    const resolved = reference.startsWith('$') ? process.env[reference.slice(1)] : undefined;
    const provider = config.providers[id];
    if (!provider) {
      config.providers[id] = resolved ? { ...source, apiKey: resolved } : source;
      changed = true;
      continue;
    }
    for (const [key, value] of Object.entries(source)) {
      if (key !== 'models' && !Object.hasOwn(provider, key)) {
        provider[key] = value;
        changed = true;
      }
    }
    if (resolved && provider.apiKey !== resolved) {
      provider.apiKey = resolved;
      changed = true;
    }
    provider.models ||= [];
    const modelsById = new Map(provider.models.map(model => [model.id, model]));
    for (const model of source.models || []) {
      const existing = modelsById.get(model.id);
      if (!existing) {
        provider.models.push(model);
        modelsById.set(model.id, model);
        changed = true;
      } else if (
        id === 'blsc' && model.id === 'Kimi-K3.1-Pro' &&
        provider.baseUrl === source.baseUrl && provider.api === source.api &&
        model.compat?.supportsReasoningEffort === true &&
        isDeepStrictEqual(existing, { ...model, compat: { ...model.compat, supportsReasoningEffort: false } })
      ) {
        // Upgrade the previous bundled model definition so existing installs can send high effort.
        existing.compat.supportsReasoningEffort = true;
        changed = true;
      }
    }
  }
  if (!changed) return false;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  await syncModelConfiguration(root);
}
