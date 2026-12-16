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
import { basename, extname, join } from 'node:path';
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
  'pptx_details_extract',
  'pdf_tables_extract',
  'pdf_render_pages',
  'pdf_merge',
  'pdf_extract_pages',
  'docx_to_html',
  'docx_from_markdown',
  'xlsx_sheets',
  'csv_to_xlsx',
  'pdf_inspect',
] as const;

export const DOCS_MANIFEST: ToolEnvManifest = {
  env: 'docs',
  extension: 'docs',
  requirements: fileURLToPath(new URL('./requirements.txt', import.meta.url)),
  modules: ['pypdf', 'docx', 'openpyxl', 'pptx', 'markdown', 'bs4', 'pdfplumber', 'pypdfium2', 'mammoth'],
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
  if (!(DOC_TOOL_IDS as readonly string[]).includes(tool)) throw new Error(`未知的文档工具：${tool}`);
  const requireFile = (raw: unknown): string => {
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('缺少工作区内的文件路径 path');
    const resolved = workspacePath(root, raw);
    let isFile = false;
    try {
      isFile = statSync(resolved).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) throw new Error(`文档输入不可用：${raw}`);
    return resolved;
  };
  const requireOutput = (raw: unknown, extension: string): string => {
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('缺少输出路径 outputPath');
    const resolved = workspacePath(root, raw);
    if (extname(resolved).toLowerCase() !== extension) throw new Error(`输出文件扩展名必须是 ${extension}`);
    return resolved;
  };
  const { timeoutSeconds: _timeout, ...rest } = args;

  switch (tool) {
    case 'pdf_text_extract':
    case 'docx_text_extract':
    case 'xlsx_to_csv': {
      const path = requireFile(args.path);
      const { path: _raw, startPage, maxPages, includeTables, sheet, maxRows, ...tail } = rest;
      return {
        ...tail,
        path,
        ...(startPage !== undefined ? { start_page: startPage } : {}),
        ...(maxPages !== undefined ? { max_pages: maxPages } : {}),
        ...(includeTables !== undefined ? { include_tables: includeTables } : {}),
        ...(sheet !== undefined ? { sheet } : {}),
        ...(maxRows !== undefined ? { max_rows: maxRows } : {}),
      };
    }
    case 'pptx_text_extract':
    case 'pptx_details_extract':
    case 'xlsx_sheets':
    case 'pdf_inspect': {
      const { path: _raw, ...tail } = rest;
      return { ...tail, path: requireFile(args.path) };
    }
    case 'docx_to_html': {
      const { path: _raw, outputPath, style, ...tail } = rest;
      return {
        ...tail,
        path: requireFile(args.path),
        ...(outputPath !== undefined
          ? { output_path: requireOutput(outputPath, '.html'), workspace_root: root }
          : {}),
        ...(style !== undefined ? { style } : {}),
      };
    }
    case 'pdf_tables_extract': {
      const { path: _raw, startPage, maxPages, maxTables, ...tail } = rest;
      return {
        ...tail,
        path: requireFile(args.path),
        ...(startPage !== undefined ? { start_page: startPage } : {}),
        ...(maxPages !== undefined ? { max_pages: maxPages } : {}),
        ...(maxTables !== undefined ? { max_tables: maxTables } : {}),
      };
    }
    case 'pdf_render_pages': {
      const path = requireFile(args.path);
      const { path: _raw, startPage, maxPages, dpi, outputDir, ...tail } = rest;
      const targetDir =
        typeof outputDir === 'string' && outputDir.trim()
          ? workspacePath(root, outputDir)
          : workspacePath(root, `renders/${basename(path, extname(path))}`);
      return {
        ...tail,
        path,
        output_dir: targetDir,
        workspace_root: root,
        ...(startPage !== undefined ? { start_page: startPage } : {}),
        ...(maxPages !== undefined ? { max_pages: maxPages } : {}),
        ...(dpi !== undefined ? { dpi } : {}),
      };
    }
    case 'pdf_merge': {
      if (!Array.isArray(args.inputs) || !args.inputs.length) throw new Error('inputs 必须是非空数组');
      const inputs = args.inputs.map((item) => {
        if (typeof item === 'string') return { path: requireFile(item) };
        if (!item || typeof item !== 'object') throw new Error('inputs 的每一项需要 path');
        const entry = item as { path?: unknown; pages?: unknown };
        return {
          path: requireFile(entry.path),
          ...(entry.pages !== undefined ? { pages: String(entry.pages) } : {}),
        };
      });
      return {
        inputs,
        output_path: requireOutput(args.outputPath, '.pdf'),
        workspace_root: root,
      };
    }
    case 'pdf_extract_pages': {
      const { path: _raw, pages, outputPath, ...tail } = rest;
      if (pages === undefined || pages === null || !String(pages).trim()) throw new Error('缺少要提取的页码 pages（如 "1-3,5"）');
      return {
        ...tail,
        path: requireFile(args.path),
        pages: String(pages),
        output_path: requireOutput(outputPath, '.pdf'),
        workspace_root: root,
      };
    }
    case 'docx_from_markdown': {
      const { markdown, outputPath, ...tail } = rest;
      return {
        ...tail,
        markdown,
        output_path: requireOutput(outputPath, '.docx'),
        workspace_root: root,
      };
    }
    case 'csv_to_xlsx': {
      const { csvPath, outputPath, sheetName, delimiter, ...tail } = rest;
      return {
        ...tail,
        csv_path: requireFile(csvPath),
        output_path: requireOutput(outputPath, '.xlsx'),
        workspace_root: root,
        ...(sheetName !== undefined ? { sheet_name: sheetName } : {}),
        ...(delimiter !== undefined ? { delimiter } : {}),
      };
    }
    default:
      return rest;
  }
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

  pi.registerTool({
    name: 'pptx_details_extract',
    label: 'PowerPoint tables and notes extraction',
    description:
      'Extract per-slide tables (cell text) and speaker notes from a .pptx presentation inside the research workspace. ' +
      'Use together with pptx_text_extract when a deck contains data tables or presenter notes.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: '.pptx path, relative to the research workspace root.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'pptx_details_extract', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'pdf_tables_extract',
    label: 'PDF table extraction',
    description:
      'Extract tables from a PDF inside the research workspace as rows of text (pdfplumber). ' +
      'Returns page number, rows, row/column counts for each detected table; pages without ruling lines may yield no tables.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: 'PDF path, relative to the research workspace root.' }),
        startPage: Type.Optional(Type.Integer({ minimum: 1, maximum: 5000, description: 'First page (1-based). Default 1.' })),
        maxPages: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, description: 'Maximum pages to scan. Default 20.' })),
        maxTables: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, description: 'Maximum tables to return. Default 50.' })),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'pdf_tables_extract', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'pdf_render_pages',
    label: 'Render PDF pages to PNG',
    description:
      'Render selected pages of a PDF inside the research workspace to PNG images (pypdfium2). ' +
      'Useful to inspect figures, scanned pages or visual layout. Returns the written PNG paths relative to the workspace.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: 'PDF path, relative to the research workspace root.' }),
        startPage: Type.Optional(Type.Integer({ minimum: 1, maximum: 5000, description: 'First page (1-based). Default 1.' })),
        maxPages: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'Maximum pages to render. Default 5.' })),
        dpi: Type.Optional(Type.Integer({ minimum: 72, maximum: 300, description: 'Resolution in DPI. Default 150.' })),
        outputDir: Type.Optional(
          Type.String({ description: 'Output folder inside the workspace; defaults to renders/<PDF name>.' }),
        ),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'pdf_render_pages', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'pdf_merge',
    label: 'Merge PDFs',
    description:
      'Merge several PDFs inside the research workspace into one new PDF (pypdf). ' +
      'Each input may select pages (for example "1-3,5"); the output path must stay inside the workspace.',
    parameters: Type.Object(
      {
        inputs: Type.Array(
          Type.Union([
            Type.String({ minLength: 1, description: 'PDF path relative to the workspace root.' }),
            Type.Object(
              {
                path: Type.String({ minLength: 1 }),
                pages: Type.Optional(Type.String({ minLength: 1, description: 'Pages to take, e.g. "1-3,5". Default all.' })),
              },
              { additionalProperties: false },
            ),
          ]),
          { minItems: 1, maxItems: 50 },
        ),
        outputPath: Type.String({ minLength: 1, description: 'Output .pdf path inside the workspace.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'pdf_merge', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'pdf_extract_pages',
    label: 'Extract pages from PDF',
    description:
      'Copy selected pages of a PDF inside the research workspace into a new PDF (pypdf). ' +
      'Pages use 1-based numbers or ranges, for example "1-3,5,8-10".',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: 'Source PDF path relative to the workspace root.' }),
        pages: Type.String({ minLength: 1, description: 'Pages to extract, e.g. "1-3,5".' }),
        outputPath: Type.String({ minLength: 1, description: 'Output .pdf path inside the workspace.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'pdf_extract_pages', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'docx_to_html',
    label: 'Word to HTML',
    description:
      'Convert a .docx file inside the research workspace to HTML while keeping headings, lists, tables and images (mammoth). ' +
      'Returns the semantic fragment plus a print-ready standalone document (report / academic / plain stylesheet); ' +
      'pass outputPath to save that styled document as an .html file, then html_to_pdf can print it to PDF.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: '.docx path relative to the workspace root.' }),
        outputPath: Type.Optional(
          Type.String({ description: 'Optional .html path inside the workspace for the styled standalone document.' }),
        ),
        style: Type.Optional(
          Type.Union([Type.Literal('report'), Type.Literal('academic'), Type.Literal('plain')], {
            description: 'Print stylesheet for the standalone document. Default report.',
          }),
        ),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'docx_to_html', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'docx_from_markdown',
    label: 'Write Word from Markdown',
    description:
      'Create a .docx file inside the research workspace from Markdown text (headings, paragraphs, bullet/numbered lists, tables, fenced code, quotes, bold/italic/code). ' +
      'Use for Word deliverables; the output path must stay inside the workspace.',
    parameters: Type.Object(
      {
        markdown: Type.String({ minLength: 1, maxLength: 200000, description: 'Markdown source text.' }),
        outputPath: Type.String({ minLength: 1, description: 'Output .docx path inside the workspace.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'docx_from_markdown', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'xlsx_sheets',
    label: 'List Excel worksheets',
    description:
      'Describe an .xlsx workbook inside the research workspace: worksheet names, row/column counts and a small preview of each sheet. ' +
      'Use before xlsx_to_csv when the sheet name is unknown.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: '.xlsx path relative to the workspace root.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'xlsx_sheets', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'csv_to_xlsx',
    label: 'Write Excel from CSV',
    description:
      'Create an .xlsx workbook inside the research workspace from a CSV file (UTF-8 or GB18030; numbers converted to numeric cells). ' +
      'The output path must stay inside the workspace.',
    parameters: Type.Object(
      {
        csvPath: Type.String({ minLength: 1, description: 'Source .csv path relative to the workspace root.' }),
        outputPath: Type.String({ minLength: 1, description: 'Output .xlsx path inside the workspace.' }),
        sheetName: Type.Optional(Type.String({ minLength: 1, maxLength: 31, description: 'Worksheet name. Default Sheet1.' })),
        delimiter: Type.Optional(Type.String({ minLength: 1, maxLength: 1, description: 'CSV delimiter. Default comma.' })),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'csv_to_xlsx', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'pdf_inspect',
    label: 'Inspect PDF metadata and outline',
    description:
      'Inspect a PDF inside the research workspace: page count, encryption flag, document metadata (title/author/dates), ' +
      'bookmark outline with target pages and the page sizes of the first pages. Use before merging, splitting or rendering.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: 'PDF path relative to the workspace root.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 60.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'pdf_inspect', params as Record<string, unknown>, signal),
  });
}
