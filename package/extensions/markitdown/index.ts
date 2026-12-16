/**
 * `doc_to_markdown`: one-call conversion of common documents (PDF, DOCX, PPTX, XLSX, HTML, CSV,
 * JSON, EPUB, ...) into Markdown via Microsoft MarkItDown (MIT).
 * Dependency env: `markitdown` managed by the shared tool-env manager.
 */
import { realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { workspacePath } from '../researcher/store.ts';
import { runPythonTool } from '../shared/py-tool.ts';
import type { ToolEnvManifest } from '../shared/tool-env.ts';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const RUNNER = fileURLToPath(new URL('./runner.py', import.meta.url));

export const MARKITDOWN_MANIFEST: ToolEnvManifest = {
  env: 'markitdown',
  extension: 'markitdown',
  requirements: fileURLToPath(new URL('./requirements.txt', import.meta.url)),
  modules: ['markitdown'],
  python: '>=3.10',
};

export default function markitdownExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: 'doc_to_markdown',
    label: 'Document to Markdown',
    description:
      'Convert a document inside the research workspace (PDF, DOCX, PPTX, XLSX, HTML, CSV, JSON, EPUB and more) into Markdown with MarkItDown. ' +
      'Best for structured, text-based files; scanned PDFs yield no text (use OCR tools) and complex PDF tables may flatten.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: 'Document path relative to the research workspace root.' }),
        timeoutSeconds: Type.Optional(
          Type.Integer({ minimum: 1, maximum: 600, description: 'Wall-clock limit in seconds. Default 60.' }),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal, _update, ctx) {
      const started = Date.now();
      try {
        const root = realpathSync(ctx.cwd);
        const resolved = workspacePath(root, params.path);
        let isFile = false;
        try {
          isFile = statSync(resolved).isFile();
        } catch {
          isFile = false;
        }
        if (!isFile) throw new Error(`文档输入不可用：${params.path}`);
        const result = await runPythonTool({
          tool: 'doc_to_markdown',
          cwd: root,
          args: { path: resolved },
          manifest: MARKITDOWN_MANIFEST,
          runner: RUNNER,
          root: PROJECT_ROOT,
          timeoutMs: typeof params.timeoutSeconds === 'number' ? params.timeoutSeconds * 1000 : undefined,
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
    },
  });
}
