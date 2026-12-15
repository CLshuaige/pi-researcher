/**
 * `pptx_export`: turn a single-file HTML slide deck into an editable PowerPoint.
 *
 * Division of labour (see package/common-skills/slides/SKILL.md):
 * - the `slides` skill decides narrative, layout, theme and HTML structure;
 * - this tool only renders deterministically: no model calls, no network.
 *
 * Dependency env `ppt` (python-pptx + beautifulsoup4) is managed by the shared tool-env
 * manager: first call installs it, requirements changes update it incrementally.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { workspacePath } from '../researcher/store.ts';
import { ensureToolEnv, type ToolEnvManifest } from '../shared/tool-env.ts';

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const RUNNER = fileURLToPath(new URL('./runner.py', import.meta.url));

export const PPT_MANIFEST: ToolEnvManifest = {
  env: 'ppt',
  extension: 'ppt',
  requirements: fileURLToPath(new URL('./requirements.txt', import.meta.url)),
  modules: ['pptx', 'bs4', 'PIL'],
  python: '>=3.8',
};

export const PPT_THEMES = ['academic', 'report', 'pitch'] as const;
export type PptTheme = (typeof PPT_THEMES)[number];

export interface PptRunOptions {
  cwd: string;
  htmlPath: string;
  outputPath?: string;
  theme?: PptTheme;
  aspectRatio?: '16:9' | '4:3';
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam: full argv replacing [python, runner.py]. */
  command?: string[];
  root?: string;
}

export interface PptRunResult {
  status: 'completed' | 'failed';
  pptx?: string;
  slides?: number;
  theme?: string;
  aspect_ratio?: string;
  bytes?: number;
  layouts?: Record<string, number>;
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

/** Resolve workspace-confined html/output paths and the default output name. */
export function preparePptPaths(cwd: string, htmlPath: string, outputPath?: string) {
  const root = realpathSync(cwd);
  const html = workspacePath(root, htmlPath);
  let isFile = false;
  try {
    isFile = statSync(html).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) throw new Error(`幻灯片 HTML 不可用：${htmlPath}`);
  if (extname(html).toLowerCase() !== '.html') throw new Error('htmlPath 必须是 .html 文件');
  const output = outputPath
    ? workspacePath(root, outputPath)
    : join(dirname(html), `${basename(html, extname(html))}.pptx`);
  return { root, html, output };
}

/** Render one HTML deck. Input problems throw; renderer problems return `status: 'failed'`. */
export async function runPptExport(options: PptRunOptions): Promise<PptRunResult> {
  const started = Date.now();
  const { root, html, output } = preparePptPaths(options.cwd, options.htmlPath, options.outputPath);
  const theme = PPT_THEMES.includes(options.theme as PptTheme) ? (options.theme as PptTheme) : 'academic';
  const ratio = options.aspectRatio === '4:3' ? '4:3' : '16:9';
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS);

  let bin: string;
  let argv: string[];
  if (options.command?.length) {
    bin = options.command[0];
    argv = options.command.slice(1);
  } else {
    const projectRoot = options.root ?? PROJECT_ROOT;
    const env = await ensureToolEnv(projectRoot, PPT_MANIFEST);
    if (!env.available || !env.python) {
      const details = [env.reason, env.log ? `安装日志：${env.log}` : ''].filter(Boolean).join('\n');
      throw new Error(`PPT 导出环境不可用：${details || '未知原因'}`);
    }
    bin = env.python;
    argv = [RUNNER];
  }

  const request = {
    html_path: html,
    output_path: output,
    workspace_root: root,
    theme,
    aspect_ratio: ratio,
  };

  return new Promise<PptRunResult>((resolvePromise) => {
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

    const finish = (result: Omit<PptRunResult, 'durationMs'>) => {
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
        fail('PPT 导出输出过大');
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      if (stderr.length > 64) stderr.shift();
    });
    child.once('error', (error) => fail(`PPT 导出无法启动：${message(error)}`));
    child.stdin.once('error', () => {
      /* the child may exit before reading stdin; the close handler reports why */
    });
    child.once('close', (code, signal) => {
      if (timedOut) return fail(`PPT 导出超过 ${Math.round(timeoutMs / 1000)} 秒超时`);
      if (aborted) return fail('PPT 导出已取消');
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(stdout).toString('utf8'));
      } catch {
        const detail = Buffer.concat(stderr).toString('utf8').trim().slice(-400);
        return fail(
          code === 0
            ? 'PPT 导出返回了无法解析的结果'
            : `PPT 导出进程异常退出（exit ${code ?? signal ?? 'unknown'}）${detail ? `：${detail}` : ''}`,
        );
      }
      const payload = parsed as { status?: unknown; result?: Record<string, unknown>; error?: unknown };
      if (payload?.status === 'completed' && payload.result) {
        return finish({ status: 'completed', ...(payload.result as Omit<PptRunResult, 'status' | 'durationMs'>) });
      }
      fail(String(payload?.error ?? 'PPT 导出失败'));
    });
    try {
      child.stdin.end(JSON.stringify(request));
    } catch (error) {
      fail(`PPT 导出输入写入失败：${message(error)}`);
    }
  });
}

export default function pptExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: 'pptx_export',
    label: 'Export HTML slides to PPTX',
    description:
      'Render a single-file HTML slide deck inside the research workspace into an editable PowerPoint (.pptx). ' +
      'The deck must use <section class="slide" data-layout="..."> blocks; charts come from div[data-chart] JSON, tables from <table>, images from <img src> inside the workspace. ' +
      'Use the `slides` skill for narrative, layout and theme rules before calling this tool.',
    parameters: Type.Object(
      {
        htmlPath: Type.String({ minLength: 1, description: 'HTML deck path, relative to the research workspace root.' }),
        outputPath: Type.Optional(
          Type.String({ description: 'Output .pptx path inside the workspace; defaults to the HTML file name with .pptx.' }),
        ),
        theme: Type.Optional(
          Type.Union([Type.Literal('academic'), Type.Literal('report'), Type.Literal('pitch')], {
            description: 'Visual theme; keep it in sync with the deck data-theme. Default academic.',
          }),
        ),
        aspectRatio: Type.Optional(
          Type.Union([Type.Literal('16:9'), Type.Literal('4:3')], { description: 'Slide aspect ratio. Default 16:9.' }),
        ),
        timeoutSeconds: Type.Optional(
          Type.Integer({ minimum: 1, maximum: MAX_TIMEOUT_MS / 1000, description: 'Wall-clock limit. Default 120.' }),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal, _update, ctx) {
      try {
        const details = await runPptExport({
          cwd: ctx.cwd,
          htmlPath: params.htmlPath,
          outputPath: params.outputPath,
          theme: params.theme,
          aspectRatio: params.aspectRatio,
          timeoutMs:
            typeof params.timeoutSeconds === 'number' && params.timeoutSeconds > 0
              ? params.timeoutSeconds * 1000
              : undefined,
          signal,
        });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(details, null, 2) }],
          details,
          isError: details.status !== 'completed',
        };
      } catch (error) {
        const details: PptRunResult = { status: 'failed', error: message(error), durationMs: 0 };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(details, null, 2) }],
          details,
          isError: true,
        };
      }
    },
  });
}
