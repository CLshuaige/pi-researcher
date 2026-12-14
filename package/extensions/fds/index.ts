/**
 * FDS (Fire Dynamics Simulator) single-deck runner.
 *
 * Why this is a tool and not a skill: the vendor wrapper (`SciToolWorld-FDS/run_fds.py`)
 * has a deterministic contract — one deck in, structured JSON plus artifacts out. The
 * methodology (deck authoring, HRR interpretation, mesh independence) belongs in a skill.
 *
 * Cross-platform contract (Linux production, Windows development):
 * - The binary is spawned directly with an argv array, never through a shell, so paths with
 *   spaces or non-ASCII characters behave the same on both platforms.
 * - Linux installs ship `fds`; Windows installs ship `fds.exe`. Lookup walks PATH and honors
 *   PATHEXT on Windows.
 * - A timeout kills the whole process tree (taskkill /T on Windows, process-group SIGKILL
 *   elsewhere) because FDS may spawn MPI helpers that would otherwise survive.
 * - Every run gets its own directory, so concurrent decks never share output files.
 *
 * Missing runtime is reported as structured failure, never installed from here.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { workspacePath } from '../researcher/store.ts';

const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 86_400_000;
const SUCCESS_MARKER = 'STOP: FDS completed successfully';

export interface RunOptions {
  /** Workspace root; every read and write is confined to it. */
  cwd: string;
  /** Deck path, absolute or relative to `cwd`. The deck must use CHID='case'. */
  casePath: string;
  timeoutMs?: number;
  /** Explicit binary (tool parameter or caller override). */
  fdsBin?: string;
  signal?: AbortSignal;
  /** Test seam: full argv prefix, receives `case.fds` as its last argument. */
  command?: string[];
}

export interface RunResult {
  status: 'completed' | 'failed';
  runDir: string | null;
  artifacts: string[];
  error?: string;
  exitCode?: number | null;
  signal?: string | null;
  timedOut?: boolean;
  durationMs?: number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== 'win32') accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** PATH lookup that behaves the same on both platforms (Windows appends PATHEXT extensions). */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const hasExtension = /\.[A-Za-z0-9]+$/.test(name);
  const extensions =
    process.platform === 'win32' && !hasExtension
      ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : [''];
  for (const dir of (env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const candidate = join(dir, name + extension);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Resolve the FDS binary the same way on Linux and Windows.
 * Precedence: explicit argument > FDS_BIN > PATH.
 */
export function resolveFds(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const requested = explicit?.trim() || env.FDS_BIN?.trim() || 'fds';
  if (isAbsolute(requested) || /[\\/]/.test(requested)) {
    if (!isExecutable(requested)) {
      throw new Error(
        `FDS executable unavailable: ${requested}. Install FDS or set FDS_BIN; this tool never installs it.`,
      );
    }
    return requested;
  }
  const found = findOnPath(requested, env);
  if (!found) {
    throw new Error(
      `FDS executable unavailable: ${requested}. Install FDS or set FDS_BIN; this tool never installs it.`,
    );
  }
  return found;
}

/** FDS derives its output prefix from CHID, and this tool expects `case.*`. */
export function assertCaseDeck(deck: string, label: string): void {
  if (!/CHID\s*=\s*['"]case['"]/i.test(deck)) {
    throw new Error(`${label} must use CHID='case' so FDS writes case.out and case_hrr.csv`);
  }
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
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

function runDirectoryName(): string {
  const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 17);
  return `fds-run-${stamp}-${randomBytes(3).toString('hex')}`;
}

/**
 * Run one deck. Never throws for solver-level problems: returns `status: 'failed'` with the
 * evidence path so the model can read `run.log` instead of guessing.
 */
export async function runFds(options: RunOptions): Promise<RunResult> {
  const started = Date.now();
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS);
  const root = realpathSync(options.cwd);
  const deck = workspacePath(root, options.casePath);
  if (!existsSync(deck) || !statSync(deck).isFile()) {
    throw new Error(`FDS input unavailable: ${options.casePath}`);
  }
  assertCaseDeck(readFileSync(deck, 'utf8'), options.casePath);

  let bin: string;
  if (options.command?.length) bin = options.command[0];
  else {
    if (options.fdsBin && !/^fds[^\\/]*$/i.test(basename(options.fdsBin))) {
      throw new Error(`fdsBin must point at an FDS executable (fds or fds.exe), got: ${options.fdsBin}`);
    }
    bin = resolveFds(options.fdsBin);
  }
  const argv = options.command?.length ? [...options.command, 'case.fds'] : [bin, 'case.fds'];

  const runDir = join(root, runDirectoryName());
  mkdirSync(runDir, { recursive: true });
  copyFileSync(deck, join(runDir, 'case.fds'));

  const logPath = join(runDir, 'run.log');
  const logFd = openSync(logPath, 'a');
  let timedOut = false;
  let exitCode: number | null = null;
  let exitSignal: string | null = null;

  try {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const child = spawn(bin, argv.slice(1), {
        cwd: runDir,
        stdio: ['ignore', logFd, logFd],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
      const abort = () => {
        killTree(child.pid);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child.pid);
      }, timeoutMs);
      timer.unref?.();
      options.signal?.addEventListener('abort', abort, { once: true });
      child.once('error', (error) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        rejectPromise(error);
      });
      child.once('close', (code, sig) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        exitCode = code;
        exitSignal = sig ?? null;
        resolvePromise();
      });
    });
  } catch (error) {
    closeSync(logFd);
    return {
      status: 'failed',
      runDir,
      artifacts: listArtifacts(runDir),
      error: `FDS could not start: ${message(error)}`,
      durationMs: Date.now() - started,
    };
  } finally {
    try {
      closeSync(logFd);
    } catch {
      /* already closed */
    }
  }

  const artifacts = listArtifacts(runDir);
  const failure = (error: string): RunResult => ({
    status: 'failed',
    runDir,
    artifacts,
    error,
    exitCode,
    signal: exitSignal,
    timedOut,
    durationMs: Date.now() - started,
  });

  if (timedOut) return failure(`FDS exceeded the ${Math.round(timeoutMs / 1000)}-second timeout`);
  if (exitCode !== 0) return failure(`FDS exited with status ${exitCode ?? exitSignal ?? 'unknown'}`);
  if (options.signal?.aborted) return failure('FDS run cancelled');

  const outputPath = join(runDir, 'case.out');
  if (!existsSync(outputPath)) return failure('FDS produced no case.out (see run.log)');
  const output = readFileSync(outputPath, 'utf8');
  if (output.includes('ERROR(')) return failure('FDS reported ERROR( in case.out');
  if (!output.includes(SUCCESS_MARKER)) return failure('FDS completion check failed in case.out');

  const hrrPath = join(runDir, 'case_hrr.csv');
  if (!existsSync(hrrPath) || statSync(hrrPath).size === 0) {
    return failure('FDS produced no heat release rate CSV');
  }

  return { status: 'completed', runDir, artifacts, exitCode, durationMs: Date.now() - started };
}

function listArtifacts(runDir: string): string[] {
  try {
    return readdirSync(runDir)
      .filter((name) => statSync(join(runDir, name)).isFile())
      .sort();
  } catch {
    return [];
  }
}

export default function fdsExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: 'fds_simulate',
    label: 'FDS fire simulation',
    description:
      'Run one FDS (Fire Dynamics Simulator) deck inside the workspace and return structured status, the run directory and artifact names. ' +
      'The deck must use CHID=\'case\'. Requires an installed FDS runtime (fds on Linux, fds.exe on Windows) or FDS_BIN. ' +
      'If the runtime is missing, report the missing dependency to the user; never try to install FDS or switch to Conda.',
    parameters: Type.Object(
      {
        casePath: Type.String({
          minLength: 1,
          description: 'Deck path, absolute or relative to the workspace root. Must contain CHID=\'case\'.',
        }),
        timeoutSeconds: Type.Optional(
          Type.Integer({
            minimum: 1,
            maximum: MAX_TIMEOUT_MS / 1000,
            description: 'Wall-clock limit in seconds. Default 300.',
          }),
        ),
        fdsBin: Type.Optional(
          Type.String({ minLength: 1, description: 'Optional fds / fds.exe path or name resolved through PATH.' }),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal, _update, ctx) {
      try {
        const details = await runFds({
          cwd: ctx.cwd,
          casePath: params.casePath,
          timeoutMs: (params.timeoutSeconds ?? DEFAULT_TIMEOUT_MS / 1000) * 1000,
          fdsBin: params.fdsBin,
          signal,
        });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(details, null, 2) }],
          details,
          isError: details.status !== 'completed',
        };
      } catch (error) {
        const details: RunResult = {
          status: 'failed',
          runDir: null,
          artifacts: [],
          error: message(error),
        };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(details, null, 2) }],
          details,
          isError: true,
        };
      }
    },
  });
}
