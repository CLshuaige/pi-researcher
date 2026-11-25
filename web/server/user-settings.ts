import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const defaults = { profile: { name: '研究者', avatar: '' }, general: { theme: 'light' } };
/** 门户用户各自一份偏好；无归属（本机开发、历史数据）继续用全局文件。 */
function settingsPath(dataDir: string, userId: string) {
  const safe = String(userId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return safe
    ? join(dataDir, 'users', safe, 'user-settings.json')
    : join(dataDir, 'user-settings.json');
}
async function readSavedSettings(dataDir: string, userId: string) {
  for (const path of [settingsPath(dataDir, userId), join(dataDir, 'user-settings.json')]) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch {
      /* 该用户还没存过就退回上一份 */
    }
  }
  return defaults;
}
function agentDir(root: string) {
  return resolve(root, process.env.PI_CODING_AGENT_DIR || '.pi/agent');
}
export async function readModelConfiguration(root: string) {
  for (const path of [
    join(agentDir(root), 'models.json'),
    join(root, 'package/config/models.json'),
  ]) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return { providers: {} };
}
export async function readUserSettings(root: string, dataDir: string, userId = '') {
  const saved = await readSavedSettings(dataDir, userId);
  const config = await readModelConfiguration(root);
  return {
    profile: { ...defaults.profile, ...saved.profile },
    general: { ...defaults.general, ...saved.general },
    providers: Object.entries(config.providers || {}).map(([id, provider]: [string, any]) => {
      const reference = String(provider.apiKey || '');
      const configured = reference.startsWith('$')
        ? !!process.env[reference.slice(1)]
        : !!(process.env[reference] || reference);
      return { id, name: provider.name || id, configured };
    }),
  };
}
export async function writeUserSettings(root: string, dataDir: string, input: any, userId = '') {
  const invalid = () => {
    throw Object.assign(new Error('用户设置格式无效'), { status: 400 });
  };
  if (!input || typeof input !== 'object') invalid();
  const { profile, general, apiKeys = {} } = input;
  if (
    !profile ||
    typeof profile.name !== 'string' ||
    !profile.name.trim() ||
    profile.name.length > 40 ||
    typeof profile.avatar !== 'string' ||
    profile.avatar.length > 750000 ||
    (profile.avatar &&
      !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(profile.avatar)) ||
    !general ||
    !['light', 'dark', 'system'].includes(general.theme) ||
    !apiKeys ||
    typeof apiKeys !== 'object' ||
    Array.isArray(apiKeys)
  )
    invalid();
  const config = await readModelConfiguration(root);
  let credentialsChanged = false;
  for (const [provider, key] of Object.entries(apiKeys)) {
    if (
      !Object.hasOwn(config.providers || {}, provider) ||
      typeof key !== 'string' ||
      key.length > 8192
    )
      invalid();
    if ((key as string).trim()) {
      config.providers[provider].apiKey = (key as string).trim();
      credentialsChanged = true;
    }
  }
  if (credentialsChanged) {
    const dir = agentDir(root);
    await mkdir(dir, { recursive: true });
    const path = join(dir, 'models.json');
    await writeFile(path, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    await chmod(path, 0o600);
  }
  const settingsFile = settingsPath(dataDir, userId);
  await mkdir(dirname(settingsFile), { recursive: true, mode: 0o700 });
  await writeFile(
    settingsFile,
    JSON.stringify(
      {
        profile: { name: profile.name.trim(), avatar: profile.avatar },
        general: { theme: general.theme },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  return readUserSettings(root, dataDir, userId);
}
