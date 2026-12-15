/**
 * Document-processing tools for the research workspace (PDF, Word, Excel, Markdown, HTML).
 *
 * Zero-dependency contract (same discipline as the FDS tool):
 * - Pure Node built-ins only: no Python, no pip, no per-tool virtualenv, no network.
 * - File tools read only paths inside the workspace (`workspacePath`), capped at 50 MB.
 * - Outputs are capped at 200k characters and report `truncated` honestly.
 * - Failures are structured `{ status: 'failed', error }` results, never thrown to the model.
 * - Tool names, parameters and result fields match the original docs-tools contract so existing
 *   catalog entries, prompts and UI keep working unchanged.
 */
import { readFileSync, statSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { workspacePath } from '../researcher/store.ts';
import { htmlToText, markdownToHtml } from './markdown.ts';
import { extractDocx, xlsxToCsv } from './ooxml.ts';
import { extractPdfText } from './pdf.ts';

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_CHARS = 200_000;
const MAX_TIMEOUT_SECONDS = 600;

export const DOC_TOOL_IDS = [
  'pdf_text_extract',
  'docx_text_extract',
  'xlsx_to_csv',
  'markdown_to_html',
  'html_to_text',
] as const;

export interface DocRunResult {
  status: 'completed' | 'failed';
  tool: string;
  result?: Record<string, unknown>;
  error?: string;
  durationMs: number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function readWorkspaceFile(root: string, raw: unknown): Buffer {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('缺少工作区内的文件路径 path');
  const resolved = workspacePath(root, raw);
  let size = 0;
  try {
    const stats = statSync(resolved);
    if (!stats.isFile()) throw new Error('not a file');
    size = stats.size;
  } catch {
    throw new Error(`文档输入不可用：${raw}`);
  }
  if (size > MAX_FILE_BYTES) {
    throw new Error(`文件超过 ${MAX_FILE_BYTES / (1024 * 1024)} MB 上限`);
  }
  return readFileSync(resolved);
}

function intArg(args: Record<string, unknown>, name: string, fallback: number, low: number, high: number): number {
  const value = args[name] ?? fallback;
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error(`字段 ${name} 必须是整数`);
  if (value < low || value > high) throw new Error(`字段 ${name} 必须在 ${low}..${high} 之间`);
  return value;
}

function stringArg(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} 必须是非空字符串`);
  if (value.length > MAX_TEXT_CHARS) throw new Error(`${name} 超过 ${MAX_TEXT_CHARS} 字符`);
  return value;
}

function executeDocumentTool(
  tool: string,
  cwd: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Record<string, unknown> {
  const root = realpathSync(cwd);
  switch (tool) {
    case 'pdf_text_extract': {
      const data = readWorkspaceFile(root, args.path);
      const startPage = intArg(args, 'startPage', 1, 1, 5000);
      const maxPages = intArg(args, 'maxPages', 20, 1, 500);
      return { ...extractPdfText(data, { startPage, maxPages, limit: MAX_TEXT_CHARS, signal }) };
    }
    case 'docx_text_extract': {
      const data = readWorkspaceFile(root, args.path);
      const includeTables = args.includeTables ?? true;
      if (typeof includeTables !== 'boolean') throw new Error('字段 includeTables 必须是布尔值');
      return { ...extractDocx(data, includeTables, MAX_TEXT_CHARS) };
    }
    case 'xlsx_to_csv': {
      const data = readWorkspaceFile(root, args.path);
      const maxRows = intArg(args, 'maxRows', 200, 1, 2000);
      if (args.sheet !== undefined && typeof args.sheet !== 'string') throw new Error('字段 sheet 必须是字符串');
      const sheet = typeof args.sheet === 'string' && args.sheet.trim() ? args.sheet : undefined;
      return { ...xlsxToCsv(data, { sheet, maxRows }, MAX_TEXT_CHARS) };
    }
    case 'markdown_to_html': {
      const markdown = stringArg(args, 'markdown');
      const html = markdownToHtml(markdown);
      const truncated = html.length > MAX_TEXT_CHARS;
      return {
        html: truncated ? html.slice(0, MAX_TEXT_CHARS) : html,
        truncated,
        length: html.length,
      };
    }
    case 'html_to_text': {
      const html = stringArg(args, 'html');
      return { ...htmlToText(html, MAX_TEXT_CHARS) };
    }
    default:
      throw new Error(`未知的文档工具：${tool}`);
  }
}

/** Run one document tool. Validation and parse problems come back as `status: 'failed'`. */
export function runDocumentTool(
  tool: string,
  cwd: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): DocRunResult {
  const started = Date.now();
  if (!(DOC_TOOL_IDS as readonly string[]).includes(tool)) {
    return { status: 'failed', tool, error: `未知的文档工具：${tool}`, durationMs: 0 };
  }
  try {
    const result = executeDocumentTool(tool, cwd, args, signal);
    return { status: 'completed', tool, result, durationMs: Date.now() - started };
  } catch (error) {
    return { status: 'failed', tool, error: message(error), durationMs: Date.now() - started };
  }
}

export default function docsExtension(pi: ExtensionAPI) {
  const timer = (description: string) =>
    Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_TIMEOUT_SECONDS, description }));

  async function call(
    ctxCwd: string,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const { timeoutSeconds: _timeout, ...rest } = args;
    const details = runDocumentTool(tool, ctxCwd, rest, signal);
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(details, null, 2) }],
      details,
      isError: details.status !== 'completed',
    };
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
        timeoutSeconds: timer('Accepted for compatibility; extraction runs in-process.'),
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
        timeoutSeconds: timer('Accepted for compatibility; extraction runs in-process.'),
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
        timeoutSeconds: timer('Accepted for compatibility; extraction runs in-process.'),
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
        markdown: Type.String({ minLength: 1, maxLength: MAX_TEXT_CHARS, description: 'Markdown source text.' }),
        timeoutSeconds: timer('Accepted for compatibility; rendering runs in-process.'),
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
        html: Type.String({ minLength: 1, maxLength: MAX_TEXT_CHARS, description: 'HTML source text.' }),
        timeoutSeconds: timer('Accepted for compatibility; extraction runs in-process.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'html_to_text', params as Record<string, unknown>, signal),
  });
}
