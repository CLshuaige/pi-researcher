/**
 * Generic spawn bridge for small Python-backed tools managed by tool-env:
 * stdin JSON {"tool", "arguments"} -> stdout JSON {"status", "result" | "error"}.
 * Same cross-platform discipline as the docs/ppt tools (no shell, tree kill, structured errors).
 */
import { execFileSync, spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ensureToolEnv, toolEnvRoot, type ToolEnvManifest } from './tool-env.ts';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;

export interface PyToolResult {
  status: 'completed' | 'failed';
  result?: Record<string, unknown>;
  error?: string;
  durationMs: number;
}

export interface PyToolOptions {
  tool: string;
  /** Session workspace (cwd); files passed to the runner are resolved by the caller. */
  cwd: string;
  args: Record<string, unknown>;
  manifest: ToolEnvManifest;
  runner: string;
  /** Project root containing package/ and .pi/tool-envs. */
  root: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam replacing [python, runner]. */
  command?: string[];
  env?: Record<string, string>;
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

export async function runPythonTool(options: PyToolOptions): Promise<PyToolResult> {
  const started = Date.now();
  const cwd = realpathSync(options.cwd);
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS);

  let bin: string;
  let argv: string[];
  if (options.command?.length) {
    bin = options.command[0];
    argv = options.command.slice(1);
  } else {
    const env = await ensureToolEnv(options.root, options.manifest);
    if (!env.available || !env.python) {
      const details = [env.reason, env.log ? `安装日志：${env.log}` : ''].filter(Boolean).join('\n');
      throw new Error(`${options.manifest.env} 工具环境不可用：${details || '未知原因'}`);
    }
    bin = env.python;
    argv = [options.runner];
  }

  const browserCache = join(toolEnvRoot(options.root), '.cache', 'ms-playwright');

  return new Promise<PyToolResult>((resolvePromise) => {
    const child = spawn(bin, argv, {
      cwd,
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browserCache, ...(options.env ?? {}) },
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

    const finish = (result: Omit<PyToolResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolvePromise({ ...result, durationMs: Date.now() - started });
    };
    const fail = (error: string) => finish({ status: 'failed', error });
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
        fail(`工具输出超过 ${MAX_STDOUT_BYTES / (1024 * 1024)} MB 上限`);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      if (stderr.length > 64) stderr.shift();
    });
    child.once('error', (error) => fail(`工具进程无法启动：${message(error)}`));
    child.stdin.once('error', () => {
      /* child may exit before reading stdin */
    });
    child.once('close', (code, signal) => {
      if (timedOut) return fail(`工具运行超过 ${Math.round(timeoutMs / 1000)} 秒超时`);
      if (aborted) return fail('工具运行已取消');
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(stdout).toString('utf8'));
      } catch {
        const detail = Buffer.concat(stderr).toString('utf8').trim().slice(-400);
        return fail(
          code === 0
            ? '工具返回了无法解析的结果'
            : `工具进程异常退出（exit ${code ?? signal ?? 'unknown'}）${detail ? `：${detail}` : ''}`,
        );
      }
      const payload = parsed as { status?: unknown; result?: unknown; error?: unknown };
      if (payload?.status === 'completed' && payload.result && typeof payload.result === 'object') {
        return finish({ status: 'completed', result: payload.result as Record<string, unknown> });
      }
      if (payload?.status === 'failed') return fail(String(payload?.error ?? '工具执行失败'));
      fail('工具返回了未知结果');
    });
    try {
      child.stdin.end(JSON.stringify({ tool: options.tool, arguments: options.args }));
    } catch (error) {
      fail(`工具输入写入失败：${message(error)}`);
    }
  });
}
