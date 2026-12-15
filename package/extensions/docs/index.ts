/**
 * Document-processing tools for the research workspace (PDF, Word, Excel, Markdown, HTML).
 *
 * Python implementation, managed by the host-level tool-env manager:
 * - Declares its dependency env in manifest.json ("docs") and requirements.txt.
 * - The first call (or a call after requirements change) auto-installs that env into
 *   `.pi/tool-envs/docs/venv` via `ensureToolEnv`; identical requirements under another env
 *   name reuse the same install (content-hash alias), and pip downloads share one cache.
 * - Works identically whether the research workflow is on or off.
 * - Input paths go through `workspacePath` (workspace-confined); missing runtime or broken
 *   installs come back as structured `{ status: 'failed', error }` results.
 */
import { execFileSync, spawn } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { workspacePath } from '../researcher/store.ts';
import { ensureToolEnv, type ToolEnvManifest } from '../shared/tool-env.ts';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const RUNNER = fileURLToPath(new URL('./runner.py', import.meta.url));

export const DOC_TOOL_IDS = [
  'pdf_text_extract',
  'docx_text_extract',
  'xlsx_to_csv',
  'markdown_to_html',
  'html_to_text',
  'pptx_text_extract',
] as const;

const FILE_TOOLS = new Set<string>(['pdf_text_extract', 'docx_text_extract', 'xlsx_to_csv', 'pptx_text_extract']);

export const DOCS_MANIFEST: ToolEnvManifest = {
  env: 'docs',
  extension: 'docs',
  requirements: fileURLToPath(new URL('./requirements.txt', import.meta.url)),
  modules: ['pypdf', 'docx', 'openpyxl', 'markdown', 'bs4'],
  python: '>=3.8',
};

export interface DocRunOptions {
  /** Workspace root; every file read is confined to it. */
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

export interface DocRunResult {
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

/** Validate the request and turn workspace paths into the runner's argument shape. */
function prepareArguments(root: string, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (FILE_TOOLS.has(tool)) {
    const raw = args.path;
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('缺少工作区内的文件路径 path');
    const resolved = workspacePath(root, raw);
    let isFile = false;
    try {
      isFile = statSync(resolved).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) throw new Error(`文档输入不可用：${raw}`);
    const { path: _raw, startPage, maxPages, includeTables, sheet, maxRows, timeoutSeconds: _timeout, ...rest } = args;
    return {
      ...rest,
      path: resolved,
      ...(startPage !== undefined ? { start_page: startPage } : {}),
      ...(maxPages !== undefined ? { max_pages: maxPages } : {}),
      ...(includeTables !== undefined ? { include_tables: includeTables } : {}),
      ...(sheet !== undefined ? { sheet } : {}),
      ...(maxRows !== undefined ? { max_rows: maxRows } : {}),
    };
  }
  const { timeoutSeconds: _timeout, ...rest } = args;
  return rest;
}

/**
 * Run one document tool. Input problems throw; runtime failures come back as
 * `status: 'failed'` with the error text so the model can report them precisely.
 */
export async function runDocTool(options: DocRunOptions): Promise<DocRunResult> {
  const started = Date.now();
  if (!(DOC_TOOL_IDS as readonly string[]).includes(options.tool)) {
    throw new Error(`未知的文档工具：${options.tool}`);
  }
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS);
  const root = realpathSync(options.cwd);
  const args = prepareArguments(root, options.tool, options.args ?? {});

  let bin: string;
  let argv: string[];
  if (options.command?.length) {
    bin = options.command[0];
    argv = options.command.slice(1);
  } else {
    const projectRoot = options.root ?? PROJECT_ROOT;
    const env = await ensureToolEnv(projectRoot, DOCS_MANIFEST);
    if (!env.available || !env.python) {
      const details = [env.reason, env.log ? `安装日志：${env.log}` : ''].filter(Boolean).join('\n');
      throw new Error(`文档工具 Python 运行时不可用：${details || '未知原因'}`);
    }
    bin = env.python;
    argv = [RUNNER];
  }

  return new Promise<DocRunResult>((resolvePromise) => {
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

    const finish = (result: Omit<DocRunResult, 'durationMs'>) => {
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
        fail(`文档工具输出超过 ${MAX_STDOUT_BYTES / (1024 * 1024)} MB 上限`);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      if (stderr.length > 64) stderr.shift();
    });
    child.once('error', (error) => {
      fail(`文档工具无法启动：${message(error)}`);
    });
    child.stdin.once('error', () => {
      /* the child may exit before reading stdin; the close handler reports why */
    });
    child.once('close', (code, signal) => {
      if (timedOut) return fail(`文档工具超过 ${Math.round(timeoutMs / 1000)} 秒超时`);
      if (aborted) return fail('文档工具运行已取消');
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(stdout).toString('utf8'));
      } catch {
        const detail = Buffer.concat(stderr).toString('utf8').trim().slice(-400);
        return fail(
          code === 0
            ? '文档工具返回了无法解析的结果'
            : `文档工具进程异常退出（exit ${code ?? signal ?? 'unknown'}）${detail ? `：${detail}` : ''}`,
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
      if (payload?.status === 'failed') return fail(String(payload.error ?? '文档工具执行失败'));
      fail('文档工具返回了未知结果');
    });
    try {
      child.stdin.end(JSON.stringify({ tool: options.tool, arguments: args }));
    } catch (error) {
      fail(`文档工具输入写入失败：${message(error)}`);
    }
  });
}

export default function docsExtension(pi: ExtensionAPI) {
  const timer = (description: string) =>
    Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_TIMEOUT_MS / 1000, description }));

  async function call(ctxCwd: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const { timeoutSeconds, ...rest } = args;
    try {
      const details = await runDocTool({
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
      const details: DocRunResult = { status: 'failed', tool, error: message(error), durationMs: 0 };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(details, null, 2) }],
        details,
        isError: true,
      };
    }
  }

  pi.registerTool({
    name: 'pdf_text_extract',
    label: 'PDF text extraction',
    description:
      'Extract selectable text from a PDF inside the research workspace. ' +
      'Returns page count, extracted page range, text (truncated at 200k characters) and a truncated flag. ' +
      'Scanned PDFs without a text layer return empty text; this tool does no OCR.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: 'PDF path, relative to the research workspace root.' }),
        startPage: Type.Optional(Type.Integer({ minimum: 1, maximum: 5000, description: 'First page (1-based). Default 1.' })),
        maxPages: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, description: 'Maximum pages to extract. Default 20.' })),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'pdf_text_extract', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'docx_text_extract',
    label: 'Word text extraction',
    description:
      'Extract paragraphs and tables from a .docx file inside the research workspace. ' +
      'Returns plain text, paragraph/table counts and the parsed tables.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: '.docx path, relative to the research workspace root.' }),
        includeTables: Type.Optional(Type.Boolean({ description: 'Include tables in the extracted text. Default true.' })),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'docx_text_extract', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'xlsx_to_csv',
    label: 'Excel to CSV',
    description:
      'Convert one worksheet of an .xlsx file inside the research workspace to CSV text. ' +
      'Returns the sheet name, CSV text, exported row count and a truncated flag.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: '.xlsx path, relative to the research workspace root.' }),
        sheet: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: 'Worksheet name; defaults to the first sheet.' })),
        maxRows: Type.Optional(Type.Integer({ minimum: 1, maximum: 2000, description: 'Maximum rows to export. Default 200.' })),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'xlsx_to_csv', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'markdown_to_html',
    label: 'Markdown to HTML',
    description:
      'Render Markdown text to HTML (tables and fenced code blocks supported). ' +
      'Returns the HTML fragment and its length.',
    parameters: Type.Object(
      {
        markdown: Type.String({ minLength: 1, maxLength: 200000, description: 'Markdown source text.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'markdown_to_html', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'html_to_text',
    label: 'HTML text extraction',
    description:
      'Strip scripts and styles from HTML and return readable text, the document title and the first links. ' +
      'Useful for turning fetched pages or saved HTML into plain text.',
    parameters: Type.Object(
      {
        html: Type.String({ minLength: 1, maxLength: 200000, description: 'HTML source text.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'html_to_text', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'pptx_text_extract',
    label: 'PowerPoint text extraction',
    description:
      'Extract slide-by-slide text from a .pptx presentation inside the research workspace. ' +
      'Returns slide count, per-slide text lists and a combined text view (truncated at 200k characters).',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: '.pptx path, relative to the research workspace root.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'pptx_text_extract', params as Record<string, unknown>, signal),
  });
}
