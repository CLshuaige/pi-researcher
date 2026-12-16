/**
 * Host-level Python tool environments (shared by every session, independent of research mode).
 *
 * Layout (all under `<project>/.pi/tool-envs/`, gitignored):
 *   index.json            env -> { key, dir, python, ... }  (alias entries reuse another env's dir)
 *   <env>/venv/           the virtualenv (Windows: Scripts/python.exe, Linux: bin/python)
 *   <env>/env.json        marker: requirements hash, python version, freeze
 *   <env>/install.log     last pip / venv log
 *   .cache/pip/           pip download cache shared across envs
 *   .locks/<env>.lock     install mutex
 *
 * Two tools that need the same dependencies share one install:
 * - same `env` name in both manifests -> same entry;
 * - different names but identical normalized requirements -> content hash matches, the second
 *   name is recorded as an alias of the first environment (no second install).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, relative, resolve } from 'node:path';

export interface ToolEnvManifest {
  /** Logical environment name, e.g. "docs". */
  env: string;
  /** Extension directory name, e.g. "docs". */
  extension: string;
  /** Absolute path of requirements.txt. */
  requirements: string;
  /** Import names verified after install. */
  modules: string[];
  /** Optional base Python constraint note (not enforced beyond >= 3.8). */
  python?: string;
  /** Commands run with the env interpreter after pip install (e.g. "python -m playwright install chromium"). */
  postInstall?: string[][];
}

export interface ToolEnvEntry {
  env: string;
  key: string;
  /** Directory name under .pi/tool-envs that holds the venv. */
  dir: string;
  /** Python executable relative to .pi/tool-envs (forward slashes). */
  python: string;
  pythonVersion: string;
  installedAt: string;
  requirements: string;
  modules: string[];
  packages?: string[];
  /** Set when this env name reuses another env's identical install. */
  aliasOf?: string;
}

interface ToolEnvIndex {
  version: 1;
  envs: Record<string, ToolEnvEntry>;
}

export interface ToolEnvStatus {
  env: string;
  available: boolean;
  reason?: string;
  python?: string;
  pythonVersion?: string;
  installedAt?: string;
  requirements?: string;
  dir?: string;
  aliasOf?: string;
  usedBy?: string[];
}

export interface EnsureResult extends ToolEnvStatus {
  installed?: boolean;
  log?: string;
}

const MIN_PYTHON = 308;
const INSTALL_TIMEOUT_MS = 600_000;

export const toolEnvRoot = (root: string) => join(root, '.pi', 'tool-envs');

function readIndex(root: string): ToolEnvIndex {
  const path = join(toolEnvRoot(root), 'index.json');
  if (!existsSync(path)) return { version: 1, envs: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.envs) return parsed as ToolEnvIndex;
  } catch {
    /* corrupted index: rebuild lazily */
  }
  return { version: 1, envs: {} };
}

function writeIndex(root: string, index: ToolEnvIndex): void {
  const dir = toolEnvRoot(root);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'index.json');
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(index, null, 2) + '\n', 'utf8');
  renameSync(temp, path);
}

/** Normalize requirements so formatting and ordering never cause a second install. */
export function normalizeRequirements(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+#.*$/, '').trim())
    .filter((line) => line && !line.startsWith('#'))
    .sort()
    .join('\n');
}

export function requirementsKey(requirementsText: string, pythonSpec = ''): string {
  return createHash('sha256')
    .update(`${normalizeRequirements(requirementsText)}\n#python:${pythonSpec}`)
    .digest('hex')
    .slice(0, 16);
}

/** Read every package/extensions/<ext>/manifest.json that declares a Python environment. */
export function findManifestsSync(root: string): ToolEnvManifest[] {
  const extensionsDir = join(root, 'package', 'extensions');
  const manifests: ToolEnvManifest[] = [];
  let entries: string[];
  try {
    entries = readdirSync(extensionsDir);
  } catch {
    return manifests;
  }
  for (const extension of entries) {
    const manifestPath = join(extensionsDir, extension, 'manifest.json');
    if (!existsSync(manifestPath)) continue;
    try {
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        env?: string;
        requirements?: string;
        modules?: string[];
        python?: string;
        postInstall?: unknown;
      };
      if (!raw.env) continue;
      const postInstall = Array.isArray(raw.postInstall)
        ? raw.postInstall
            .filter((cmd): cmd is unknown[] => Array.isArray(cmd) && cmd.length > 0)
            .map((cmd) => cmd.map((part) => String(part)))
            .filter((cmd) => cmd.every((part) => part.length > 0))
        : [];
      manifests.push({
        env: raw.env,
        extension,
        requirements: resolve(extensionsDir, extension, raw.requirements || 'requirements.txt'),
        modules: Array.isArray(raw.modules) ? raw.modules.filter((m) => typeof m === 'string') : [],
        python: typeof raw.python === 'string' ? raw.python : undefined,
        ...(postInstall.length ? { postInstall } : {}),
      });
    } catch {
      /* ignore malformed manifest */
    }
  }
  return manifests;
}

export function interpreterPath(root: string, entry: ToolEnvEntry): string {
  // `entry.python` is stored relative to .pi/tool-envs (and already includes the env dir).
  return join(toolEnvRoot(root), entry.python.replace(/\//g, process.platform === 'win32' ? '\\' : '/'));
}

function entryReady(root: string, entry: ToolEnvEntry | undefined): boolean {
  if (!entry) return false;
  try {
    return statSync(interpreterPath(root, entry)).isFile();
  } catch {
    return false;
  }
}

/** Synchronous status used by catalog availability checks and listings. Never installs. */
export function toolEnvStatus(root: string, manifest: ToolEnvManifest): ToolEnvStatus {
  const base = {
    env: manifest.env,
    requirements: relative(root, manifest.requirements).replace(/\\/g, '/'),
  };
  if (!existsSync(manifest.requirements)) {
    return { ...base, available: false, reason: `缺少依赖清单：${base.requirements}` };
  }
  const key = requirementsKey(readFileSync(manifest.requirements, 'utf8'), manifest.python ?? '');
  const entry = readIndex(root).envs[manifest.env];
  if (!entry) {
    return {
      ...base,
      available: false,
      reason: `工具环境 ${manifest.env} 尚未安装（首次调用会自动安装，或运行 /tools install ${manifest.env}）`,
    };
  }
  if (entry.key !== key) {
    return {
      ...base,
      available: false,
      reason: `工具环境 ${manifest.env} 的依赖清单已变更，需要重新安装（/tools install ${manifest.env}）`,
    };
  }
  if (!entryReady(root, entry)) {
    return { ...base, available: false, reason: `工具环境 ${manifest.env} 的目录损坏，请重新安装（/tools install ${manifest.env}）` };
  }
  return {
    ...base,
    available: true,
    python: interpreterPath(root, entry),
    pythonVersion: entry.pythonVersion,
    installedAt: entry.installedAt,
    dir: entry.dir,
    aliasOf: entry.aliasOf,
  };
}

function cleanPythonEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    'VIRTUAL_ENV',
    'VIRTUAL_ENV_PROMPT',
    'CONDA_PREFIX',
    'CONDA_DEFAULT_ENV',
    'CONDA_SHLVL',
    'PYTHONHOME',
    'PYTHONPATH',
    'BASH_ENV',
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

function pathLookup(name: string, env: NodeJS.ProcessEnv): string[] {
  const hasExtension = /\.[A-Za-z0-9]+$/.test(name);
  const extensions =
    process.platform === 'win32' && !hasExtension
      ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : [''];
  const found: string[] = [];
  for (const dir of (env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const candidate = join(dir, name + extension);
      try {
        if (statSync(candidate).isFile()) found.push(candidate);
      } catch {
        /* keep looking */
      }
    }
  }
  return found;
}

interface BasePython {
  exe: string;
  prefix: string[];
  version: string;
  executable: string;
}

function probePython(exe: string, prefix: string[]): BasePython | null {
  if (/windowsapps/i.test(exe)) return null; // Microsoft Store placeholder
  const probe = spawnSync(
    exe,
    [
      ...prefix,
      '-c',
      'import sys; print(sys.version_info[0] * 100 + sys.version_info[1]); print(sys.executable); print(sys.version.split()[0])',
    ],
    { encoding: 'utf8', timeout: 10_000, windowsHide: true, env: cleanPythonEnv() },
  );
  if (probe.error || probe.status !== 0) return null;
  const [versionCode, executable, version] = String(probe.stdout || '').trim().split(/\r?\n/);
  if (!versionCode || Number(versionCode) < MIN_PYTHON || !executable) return null;
  return { exe, prefix, version: version || '', executable: executable.trim() };
}

/** Find a base interpreter (3.8+) for creating tool environments. */
export function findBasePython(env: NodeJS.ProcessEnv = process.env): BasePython {
  const override = env.TOOL_ENV_PYTHON?.trim();
  const candidates: { exe: string; prefix: string[] }[] = [];
  if (override) {
    candidates.push({ exe: override, prefix: [] });
  } else if (process.platform === 'win32') {
    for (const exe of pathLookup('py', env)) candidates.push({ exe, prefix: ['-3'] });
    for (const name of ['python.exe', 'python3.exe']) for (const exe of pathLookup(name, env)) candidates.push({ exe, prefix: [] });
    const local = env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'Python') : '';
    if (local && existsSync(local)) {
      for (const dir of readdirSync(local).filter((name) => /^Python3/i.test(name)).sort().reverse()) {
        candidates.push({ exe: join(local, dir, 'python.exe'), prefix: [] });
      }
    }
  } else {
    for (const name of ['python3', 'python']) for (const exe of pathLookup(name, env)) candidates.push({ exe, prefix: [] });
  }
  for (const candidate of candidates) {
    const probed = probePython(candidate.exe, candidate.prefix);
    if (probed) return probed;
  }
  throw new Error(
    '未找到可用的基础 Python（需要 3.8+）。请安装 Python 或通过环境变量 TOOL_ENV_PYTHON 指定解释器路径；本工具不会自动安装 Python。',
  );
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {
      /* already gone */
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

function runStreaming(
  exe: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; log: (chunk: string) => void },
): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((resolvePromise) => {
    const child = spawn(exe, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, options.timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (chunk: Buffer) => options.log(chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => options.log(chunk.toString('utf8')));
    child.once('error', (error) => {
      clearTimeout(timer);
      options.log(`\n${String(error)}\n`);
      resolvePromise({ code: -1, timedOut });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code, timedOut });
    });
  });
}

async function acquireLock(lockPath: string, timeoutMs: number): Promise<() => void> {
  mkdirSync(dirname(lockPath), { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(lockPath, 'wx');
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          rmSync(lockPath, { force: true });
        } catch {
          /* ignore */
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 10 * 60_000) {
          rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        /* lock vanished */
      }
      if (Date.now() - started > timeoutMs) throw new Error(`等待工具环境安装锁超时：${lockPath}`);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
  }
}

async function createVenv(base: BasePython, venvDir: string, log: (text: string) => void): Promise<string> {
  const venvPython =
    process.platform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python');
  const withPip = spawnSync(base.exe, [...base.prefix, '-m', 'venv', venvDir], {
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    env: cleanPythonEnv(),
  });
  log(`\n[venv] ${base.exe} -m venv ${venvDir}\n${withPip.stdout || ''}${withPip.stderr || ''}`);
  if (withPip.status === 0 && existsSync(venvPython)) {
    const pip = spawnSync(venvPython, ['-m', 'pip', '--version'], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
    if (pip.status === 0) return venvPython;
  }
  // Fallback: venv without pip, then bootstrap with the official get-pip.py (some hosts omit ensurepip).
  rmSync(venvDir, { recursive: true, force: true });
  const withoutPip = spawnSync(base.exe, [...base.prefix, '-m', 'venv', '--without-pip', venvDir], {
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    env: cleanPythonEnv(),
  });
  log(`\n[venv --without-pip]\n${withoutPip.stdout || ''}${withoutPip.stderr || ''}`);
  if (withoutPip.status !== 0 || !existsSync(venvPython)) {
    throw new Error(`创建虚拟环境失败：${(withoutPip.stderr || withoutPip.stdout || '').trim().slice(-400)}`);
  }
  const pip = spawnSync(venvPython, ['-m', 'pip', '--version'], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (pip.status === 0) return venvPython;
  const response = await fetch('https://bootstrap.pypa.io/get-pip.py').catch(() => null);
  if (!response?.ok) throw new Error('虚拟环境缺少 pip，且无法下载 https://bootstrap.pypa.io/get-pip.py');
  const script = Buffer.from(await response.arrayBuffer());
  const getPip = join(venvDir, '.get-pip.py');
  writeFileSync(getPip, script);
  try {
    const boot = spawnSync(venvPython, [getPip, '--disable-pip-version-check'], {
      encoding: 'utf8',
      timeout: 180_000,
      windowsHide: true,
      cwd: venvDir,
      env: cleanPythonEnv(),
    });
    log(`\n[get-pip]\n${boot.stdout || ''}${boot.stderr || ''}`);
    if (boot.status !== 0) throw new Error(`pip 引导失败：${(boot.stderr || boot.stdout || '').trim().slice(-400)}`);
  } finally {
    rmSync(getPip, { force: true });
  }
  const verify = spawnSync(venvPython, ['-m', 'pip', '--version'], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (verify.status !== 0) throw new Error('pip 引导后仍不可用');
  return venvPython;
}

/**
 * Make sure the tool environment declared by `manifest` is installed and up to date.
 * Auto-installs on first use (or after the requirements file changes). Serialized per env.
 */
export async function ensureToolEnv(
  root: string,
  manifest: ToolEnvManifest,
  options: { force?: boolean; timeoutMs?: number } = {},
): Promise<EnsureResult> {
  const envRoot = toolEnvRoot(root);
  const requirementsRel = relative(root, manifest.requirements).replace(/\\/g, '/');
  if (!existsSync(manifest.requirements)) {
    return { env: manifest.env, available: false, reason: `缺少依赖清单：${requirementsRel}`, requirements: requirementsRel };
  }
  const key = requirementsKey(readFileSync(manifest.requirements, 'utf8'), manifest.python ?? '');
  const ready = (entry: ToolEnvEntry, installed: boolean): EnsureResult => ({
    env: manifest.env,
    available: true,
    installed,
    python: interpreterPath(root, entry),
    pythonVersion: entry.pythonVersion,
    installedAt: entry.installedAt,
    dir: entry.dir,
    aliasOf: entry.aliasOf,
    requirements: requirementsRel,
  });

  const existing = readIndex(root).envs[manifest.env];
  if (!options.force && existing && existing.key === key && entryReady(root, existing)) {
    return ready(existing, false);
  }

  let release: (() => void) | undefined;
  try {
    release = await acquireLock(join(envRoot, '.locks', `${manifest.env}.lock`), options.timeoutMs ?? INSTALL_TIMEOUT_MS);
    // Another caller may have finished the install while we waited for the lock.
    const current = readIndex(root);
    const afterLock = current.envs[manifest.env];
    if (!options.force && afterLock && afterLock.key === key && entryReady(root, afterLock)) {
      return ready(afterLock, false);
    }
    // Dedupe: reuse an existing environment with the same dependency hash under another name.
    if (!options.force) {
      const twin = Object.values(current.envs).find(
        (entry) => entry.env !== manifest.env && entry.key === key && entryReady(root, entry),
      );
      if (twin) {
        const alias: ToolEnvEntry = {
          ...twin,
          env: manifest.env,
          aliasOf: twin.aliasOf ?? twin.env,
          requirements: requirementsRel,
          modules: manifest.modules,
        };
        current.envs[manifest.env] = alias;
        writeIndex(root, current);
        return ready(alias, false);
      }
    }

    const base = findBasePython();
    const envDir = join(envRoot, manifest.env);
    const venvDir = join(envDir, 'venv');
    mkdirSync(envRoot, { recursive: true });
    // Dependencies changed: keep the existing venv when it is healthy so pip only installs the
    // delta (already-satisfied shared packages are left untouched instead of reinstalled).
    const previousEntry = current.envs[manifest.env];
    const venvPythonPath =
      process.platform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python');
    const reusable =
      !options.force &&
      existsSync(venvPythonPath) &&
      (!previousEntry || (!previousEntry.aliasOf && previousEntry.dir === manifest.env));
    if (!reusable) {
      rmSync(envDir, { recursive: true, force: true });
      mkdirSync(envDir, { recursive: true });
    }
    const logPath = join(envDir, 'install.log');
    const logLines: string[] = [];
    const log = (text: string) => {
      logLines.push(text);
      try {
        writeFileSync(logPath, logLines.join(''), 'utf8');
      } catch {
        /* best effort */
      }
    };
    log(
      `[${new Date().toISOString()}] env=${manifest.env} ${reusable ? 'incremental-update' : options.force ? 'force-install' : 'fresh-install'} base=${base.exe} (${base.version}) key=${key}\n`,
    );
    try {
      const venvPython = reusable ? venvPythonPath : await createVenv(base, venvDir, log);
      const timeoutMs = options.timeoutMs ?? INSTALL_TIMEOUT_MS;
      const install = await runStreaming(
        venvPython,
        ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '-r', manifest.requirements],
        {
          cwd: root,
          env: cleanPythonEnv({
            PIP_CACHE_DIR: join(envRoot, '.cache', 'pip'),
            PIP_DISABLE_PIP_VERSION_CHECK: '1',
          }),
          timeoutMs,
          log,
        },
      );
      if (install.timedOut) throw new Error(`pip install 超时（${Math.round(timeoutMs / 1000)} 秒）`);
      if (install.code !== 0) {
        const tail = logLines.join('').trim().slice(-800);
        throw new Error(`pip install 失败（exit ${install.code}）：${tail}`);
      }
      for (const command of manifest.postInstall ?? []) {
        log(`\n[post-install] ${command.join(' ')}\n`);
        const step = await runStreaming(venvPython, command, {
          cwd: root,
          env: cleanPythonEnv({
            PIP_CACHE_DIR: join(envRoot, '.cache', 'pip'),
            PLAYWRIGHT_BROWSERS_PATH: join(envRoot, '.cache', 'ms-playwright'),
          }),
          timeoutMs,
          log,
        });
        if (step.timedOut) throw new Error(`后置安装超时（${Math.round(timeoutMs / 1000)} 秒）：${command.join(' ')}`);
        if (step.code !== 0) {
          const tail = logLines.join('').trim().slice(-800);
          throw new Error(`后置安装失败（exit ${step.code}，${command.join(' ')}）：${tail}`);
        }
      }
      if (manifest.modules.length) {
        const check = spawnSync(venvPython, ['-c', `import ${manifest.modules.join(', ')}`], {
          encoding: 'utf8',
          timeout: 120_000,
          windowsHide: true,
          env: cleanPythonEnv(),
        });
        if (check.status !== 0) {
          const detail = (check.stderr || check.stdout || (check.error ? String(check.error) : '')).trim().slice(-400);
          throw new Error(`依赖安装后导入校验失败：${detail || `exit ${check.status ?? 'unknown'}`}`);
        }
      }
      const versionProbe = spawnSync(venvPython, ['-c', 'import sys; print(sys.version.split()[0])'], {
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
      });
      const pythonVersion = String(versionProbe.stdout || '').trim();
      const freeze = spawnSync(venvPython, ['-m', 'pip', 'freeze'], {
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      });
      const packages = String(freeze.stdout || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const entry: ToolEnvEntry = {
        env: manifest.env,
        key,
        dir: manifest.env,
        python: relative(envRoot, venvPython).replace(/\\/g, '/'),
        pythonVersion,
        installedAt: new Date().toISOString(),
        requirements: requirementsRel,
        modules: manifest.modules,
        packages,
      };
      writeFileSync(
        join(envDir, 'env.json'),
        JSON.stringify({ ...entry, basePython: base.executable }, null, 2) + '\n',
        'utf8',
      );
      const latest = readIndex(root);
      // Drop aliases that pointed at the previous install of this env name.
      for (const [name, item] of Object.entries(latest.envs)) {
        if (name !== manifest.env && item.env !== name) continue;
        if (name !== manifest.env && item.aliasOf === manifest.env) delete latest.envs[name];
      }
      latest.envs[manifest.env] = entry;
      writeIndex(root, latest);
      return { ...ready(entry, true), log: logLines.join('').trim().slice(-1200) };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        env: manifest.env,
        available: false,
        installed: false,
        reason: detail,
        requirements: requirementsRel,
        log: logLines.join('').trim().slice(-1200),
      };
    }
  } catch (error) {
    return {
      env: manifest.env,
      available: false,
      reason: error instanceof Error ? error.message : String(error),
      requirements: requirementsRel,
    };
  } finally {
    release?.();
  }
}
