import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
    const provider = config.providers[id];
    if (!provider) {
      config.providers[id] = source;
      changed = true;
      continue;
    }
    for (const [key, value] of Object.entries(source)) {
      if (key !== 'models' && !Object.hasOwn(provider, key)) {
        provider[key] = value;
        changed = true;
      }
    }
    provider.models ||= [];
    const ids = new Set(provider.models.map(model => model.id));
    for (const model of source.models || []) {
      if (!ids.has(model.id)) {
        provider.models.push(model);
        ids.add(model.id);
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
