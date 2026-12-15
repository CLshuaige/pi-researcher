/**
 * Simple bioinformatics tools for the research workspace (DNA sequence stats, motif search,
 * reverse complement, translation, protein molecular weight).
 *
 * Python implementation, managed by the host-level tool-env manager (same contract as docs):
 * - Declares its dependency env in manifest.json ("bio") and requirements.txt.
 * - The first call (or a call after requirements change) auto-installs that env into
 *   `.pi/tool-envs/bio/venv` via `ensureToolEnv`.
 * - Works identically whether the research workflow is on or off.
 * - Invalid sequences or missing runtimes come back as structured `{ status: 'failed', error }` results.
 */
import { execFileSync, spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { ensureToolEnv, type ToolEnvManifest } from '../shared/tool-env.ts';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const RUNNER = fileURLToPath(new URL('./runner.py', import.meta.url));

export const BIO_TOOL_IDS = [
  'bio_sequence_stats',
  'bio_motif_search',
  'bio_reverse_complement',
  'bio_translate',
  'bio_protein_molecular_weight',
] as const;

export const BIO_MANIFEST: ToolEnvManifest = {
  env: 'bio',
  extension: 'bio',
  requirements: fileURLToPath(new URL('./requirements.txt', import.meta.url)),
  modules: ['Bio'],
  python: '>=3.8',
};

export interface BioRunOptions {
  /** Workspace root; used as the working directory for the runner. */
  cwd: string;
  tool: string;
  args: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam: full argv replacing [python, runner.py]. */
  command?: string[];
  /** Project root used for tool-env lookup. */
  root?: string;
}

export interface BioRunResult {
  status: 'completed' | 'failed';
  tool: string;
  result?: Record<string, unknown>;
  error?: string;
  durationMs: number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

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

/**
 * Run one bio tool. Invalid arguments come back as `status: 'failed'` with the error text
 * (the runner validates sequences), so the model can report them precisely.
 */
export async function runBioTool(options: BioRunOptions): Promise<BioRunResult> {
  const started = Date.now();
  if (!(BIO_TOOL_IDS as readonly string[]).includes(options.tool)) {
    throw new Error(`未知的生物工具：${options.tool}`);
  }
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS);
  const root = realpathSync(options.cwd);

  let bin: string;
  let argv: string[];
  if (options.command?.length) {
    bin = options.command[0];
    argv = options.command.slice(1);
  } else {
    const projectRoot = options.root ?? PROJECT_ROOT;
    const env = await ensureToolEnv(projectRoot, BIO_MANIFEST);
    if (!env.available || !env.python) {
      const details = [env.reason, env.log ? `安装日志：${env.log}` : ''].filter(Boolean).join('\n');
      throw new Error(`生物工具 Python 运行时不可用：${details || '未知原因'}`);
    }
    bin = env.python;
    argv = [RUNNER];
  }

  return new Promise<BioRunResult>((resolvePromise) => {
    const child = spawn(bin, argv, {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const finish = (result: Omit<BioRunResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolvePromise({ ...result, durationMs: Date.now() - started });
    };
    const fail = (error: string) => finish({ status: 'failed', tool: options.tool, error });
    const onAbort = () => {
      aborted = true;
      killTree(child.pid);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    timer.unref?.();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= MAX_STDOUT_BYTES) stdout.push(chunk);
      else {
        killTree(child.pid);
        fail(`生物工具输出超过 ${MAX_STDOUT_BYTES / (1024 * 1024)} MB 上限`);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      if (stderr.length > 64) stderr.shift();
    });
    child.once('error', (error) => {
      fail(`生物工具无法启动：${message(error)}`);
    });
    child.stdin.once('error', () => {
      /* the child may exit before reading stdin; the close handler reports why */
    });
    child.once('close', (code, signal) => {
      if (timedOut) return fail(`生物工具超过 ${Math.round(timeoutMs / 1000)} 秒超时`);
      if (aborted) return fail('生物工具运行已取消');
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(stdout).toString('utf8'));
      } catch {
        const detail = Buffer.concat(stderr).toString('utf8').trim().slice(-400);
        return fail(
          code === 0
            ? '生物工具返回了无法解析的结果'
            : `生物工具进程异常退出（exit ${code ?? signal ?? 'unknown'}）${detail ? `：${detail}` : ''}`,
        );
      }
      const payload = parsed as { status?: unknown; result?: unknown; error?: unknown };
      if (payload?.status === 'completed' && payload.result && typeof payload.result === 'object') {
        return finish({
          status: 'completed',
          tool: options.tool,
          result: payload.result as Record<string, unknown>,
        });
      }
      if (payload?.status === 'failed') return fail(String(payload.error ?? '生物工具执行失败'));
      fail('生物工具返回了未知结果');
    });
    try {
      const { timeoutSeconds: _timeout, ...args } = options.args ?? {};
      child.stdin.end(JSON.stringify({ tool: options.tool, arguments: args }));
    } catch (error) {
      fail(`生物工具输入写入失败：${message(error)}`);
    }
  });
}

export default function bioExtension(pi: ExtensionAPI) {
  const timer = (description: string) =>
    Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_TIMEOUT_MS / 1000, description }));

  async function call(ctxCwd: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const { timeoutSeconds, ...rest } = args;
    try {
      const details = await runBioTool({
        cwd: ctxCwd,
        tool,
        args: rest,
        timeoutMs:
          typeof timeoutSeconds === 'number' && timeoutSeconds > 0
            ? timeoutSeconds * 1000
            : undefined,
        signal,
      });
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(details, null, 2) }],
        details,
        isError: details.status !== 'completed',
      };
    } catch (error) {
      const details: BioRunResult = { status: 'failed', tool, error: message(error), durationMs: 0 };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(details, null, 2) }],
        details,
        isError: true,
      };
    }
  }

  pi.registerTool({
    name: 'bio_sequence_stats',
    label: 'DNA sequence statistics',
    description:
      'Normalize an IUPAC DNA sequence (whitespace ignored, uppercased) and report base counts, GC/AT content and the ambiguous-base count. ' +
      'Use for quick sequence composition checks; invalid symbols fail with a clear error.',
    parameters: Type.Object(
      {
        sequence: Type.String({ minLength: 1, maxLength: 1000000, description: 'DNA sequence using IUPAC symbols; whitespace is ignored.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'bio_sequence_stats', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'bio_motif_search',
    label: 'DNA motif search',
    description:
      'Find literal occurrences of a DNA motif inside a DNA sequence. ' +
      'Reports zero-based and one-based positions and supports overlapping matches (default true).',
    parameters: Type.Object(
      {
        sequence: Type.String({ minLength: 1, maxLength: 1000000, description: 'DNA sequence using IUPAC symbols.' }),
        motif: Type.String({ minLength: 1, maxLength: 1000000, description: 'Motif to find, using IUPAC symbols.' }),
        overlapping: Type.Optional(Type.Boolean({ description: 'Count overlapping matches. Default true.' })),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'bio_motif_search', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'bio_reverse_complement',
    label: 'DNA reverse complement',
    description:
      'Return the reverse complement of a DNA sequence (IUPAC symbols supported, case-insensitive).',
    parameters: Type.Object(
      {
        sequence: Type.String({ minLength: 1, maxLength: 1000000, description: 'DNA sequence using IUPAC symbols.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'bio_reverse_complement', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'bio_translate',
    label: 'DNA to protein translation',
    description:
      'Translate an unambiguous DNA sequence (A/C/G/T) into a protein using an NCBI genetic code table (default 1, standard code).',
    parameters: Type.Object(
      {
        sequence: Type.String({ minLength: 1, maxLength: 1000000, description: 'DNA sequence of A, C, G or T bases.' }),
        table: Type.Optional(Type.Integer({ minimum: 1, maximum: 33, description: 'NCBI genetic code table number. Default 1.' })),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'bio_translate', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'bio_protein_molecular_weight',
    label: 'Protein molecular weight',
    description:
      'Calculate the average molecular weight in daltons (Da) of a protein sequence made of the 20 standard amino acids.',
    parameters: Type.Object(
      {
        sequence: Type.String({ minLength: 1, maxLength: 1000000, description: 'Protein sequence using the 20 standard amino acid letters.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'bio_protein_molecular_weight', params as Record<string, unknown>, signal),
  });
}
