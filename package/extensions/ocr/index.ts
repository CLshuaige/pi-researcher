/**
 * OCR tools for images and scanned PDFs (RapidOCR on onnxruntime, CPU, Chinese + English).
 * Dependency env `ocr` is managed by the shared tool-env manager.
 */
import { realpathSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { workspacePath } from '../researcher/store.ts';
import { runPythonTool } from '../shared/py-tool.ts';
import type { ToolEnvManifest } from '../shared/tool-env.ts';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const RUNNER = fileURLToPath(new URL('./runner.py', import.meta.url));
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.tif', '.tiff']);

export const OCR_MANIFEST: ToolEnvManifest = {
  env: 'ocr',
  extension: 'ocr',
  requirements: fileURLToPath(new URL('./requirements.txt', import.meta.url)),
  modules: ['rapidocr', 'onnxruntime', 'pypdfium2', 'PIL'],
  python: '>=3.10',
};

function requireFile(root: string, raw: unknown): string {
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
}

export default function ocrExtension(pi: ExtensionAPI) {
  async function call(
    ctxCwd: string,
    tool: string,
    params: Record<string, unknown>,
    rawPath: unknown,
    extra: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const started = Date.now();
    try {
      const root = realpathSync(ctxCwd);
      const resolved = requireFile(root, rawPath);
      if (tool === 'image_ocr' && !IMAGE_EXTENSIONS.has(extname(resolved).toLowerCase())) {
        throw new Error(`不支持的图片格式：${extname(resolved) || '无扩展名'}`);
      }
      if (tool === 'pdf_ocr_text' && extname(resolved).toLowerCase() !== '.pdf') {
        throw new Error('pdf_ocr_text 需要 .pdf 文件');
      }
      const result = await runPythonTool({
        tool,
        cwd: root,
        args: { path: resolved, ...extra },
        manifest: OCR_MANIFEST,
        runner: RUNNER,
        root: PROJECT_ROOT,
        timeoutMs:
          typeof params.timeoutSeconds === 'number' && params.timeoutSeconds > 0
            ? params.timeoutSeconds * 1000
            : undefined,
        signal,
      });
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        details: result,
        isError: result.status !== 'completed',
      };
    } catch (error) {
      const result = {
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - started,
      };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        details: result,
        isError: true,
      };
    }
  }

  pi.registerTool({
    name: 'image_ocr',
    label: 'Image OCR',
    description:
      'Recognize text in an image inside the research workspace (PNG/JPG/BMP/WEBP/TIFF, Chinese + English, CPU). ' +
      'Use for scanned pages, screenshots of tables or figures that have no text layer.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: 'Image path relative to the workspace root.' }),
        timeoutSeconds: Type.Optional(
          Type.Integer({ minimum: 1, maximum: 300, description: 'Wall-clock limit in seconds. Default 60.' }),
        ),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'image_ocr', params as Record<string, unknown>, params.path, {}, signal),
  });

  pi.registerTool({
    name: 'pdf_ocr_text',
    label: 'Scanned PDF OCR',
    description:
      'Render the first pages of a (scanned) PDF inside the research workspace and OCR them (RapidOCR, Chinese + English). ' +
      'Use when pdf_text_extract returns empty or garbled text. Returns per-page text and a combined view.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: 'PDF path relative to the workspace root.' }),
        startPage: Type.Optional(Type.Integer({ minimum: 1, maximum: 5000, description: 'First page (1-based). Default 1.' })),
        maxPages: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: 'Maximum pages to OCR. Default 3.' })),
        timeoutSeconds: Type.Optional(
          Type.Integer({ minimum: 1, maximum: 600, description: 'Wall-clock limit in seconds. Default 120.' }),
        ),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) => {
      const extra: Record<string, unknown> = {};
      if (params.startPage !== undefined) extra.start_page = params.startPage;
      if (params.maxPages !== undefined) extra.max_pages = params.maxPages;
      return call(ctx.cwd, 'pdf_ocr_text', params as Record<string, unknown>, params.path, extra, signal);
    },
  });
}
