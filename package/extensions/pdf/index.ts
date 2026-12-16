/**
 * `html_to_pdf`: export an HTML file inside the workspace to PDF with full CSS support
 * (headless Chromium via Playwright). Dependency env `pdf` (playwright + Chromium) is
 * managed by the shared tool-env manager; Chromium is downloaded by a post-install step.
 */
import { realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { workspacePath } from '../researcher/store.ts';
import { runPythonTool } from '../shared/py-tool.ts';
import type { ToolEnvManifest } from '../shared/tool-env.ts';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const RUNNER = fileURLToPath(new URL('./runner.py', import.meta.url));

export const PDF_ENV_MANIFEST: ToolEnvManifest = {
  env: 'pdf',
  extension: 'pdf',
  requirements: fileURLToPath(new URL('./requirements.txt', import.meta.url)),
  modules: ['playwright', 'mammoth'],
  python: '>=3.10',
  postInstall: [['-m', 'playwright', 'install', 'chromium']],
};

const PAGE_SIZES = ['A4', 'A3', 'A5', 'Letter', 'Legal', 'Tabloid'] as const;

export default function pdfExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: 'html_to_pdf',
    label: 'HTML to PDF',
    description:
      'Render an HTML file inside the research workspace to PDF with headless Chromium (full CSS: flex/grid, fonts, backgrounds, @page rules). ' +
      'Great for turning HTML reports or the HTML decks written by the slides skill into presentation-ready PDF files.',
    parameters: Type.Object(
      {
        htmlPath: Type.String({ minLength: 1, description: 'HTML path relative to the workspace root.' }),
        outputPath: Type.Optional(
          Type.String({ description: 'Output .pdf path inside the workspace; defaults to the HTML name with .pdf.' }),
        ),
        pageSize: Type.Optional(
          Type.Union(PAGE_SIZES.map((size) => Type.Literal(size)), { description: 'Paper size. Default A4.' }),
        ),
        landscape: Type.Optional(Type.Boolean({ description: 'Landscape orientation. Default false.' })),
        marginMm: Type.Optional(Type.Integer({ minimum: 0, maximum: 50, description: 'Page margin in mm. Default 12.' })),
        printBackground: Type.Optional(Type.Boolean({ description: 'Print background colors/images. Default true.' })),
        timeoutSeconds: Type.Optional(
          Type.Integer({ minimum: 1, maximum: 300, description: 'Wall-clock limit in seconds. Default 60.' }),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal, _update, ctx) {
      const started = Date.now();
      try {
        const root = realpathSync(ctx.cwd);
        const html = workspacePath(root, params.htmlPath);
        let isFile = false;
        try {
          isFile = statSync(html).isFile();
        } catch {
          isFile = false;
        }
        if (!isFile) throw new Error(`HTML 文件不可用：${params.htmlPath}`);
        if (extname(html).toLowerCase() !== '.html') throw new Error('htmlPath 必须是 .html 文件');
        const output = params.outputPath
          ? workspacePath(root, params.outputPath)
          : join(dirname(html), `${basename(html, extname(html))}.pdf`);
        if (extname(output).toLowerCase() !== '.pdf') throw new Error('输出文件扩展名必须是 .pdf');

        const result = await runPythonTool({
          tool: 'html_to_pdf',
          cwd: root,
          args: {
            html_path: html,
            output_path: output,
            workspace_root: root,
            page_size: params.pageSize ?? 'A4',
            landscape: params.landscape ?? false,
            margin_mm: params.marginMm ?? 12,
            print_background: params.printBackground ?? true,
          },
          manifest: PDF_ENV_MANIFEST,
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

  pi.registerTool({
    name: 'docx_to_pdf',
    label: 'Word to PDF',
    description:
      'Convert a Word (.docx) file inside the research workspace to PDF: mammoth turns headings, lists, tables and images into HTML, ' +
      'then headless Chromium prints it with a clean print stylesheet (no LibreOffice needed). Styles: report / academic / plain.',
    parameters: Type.Object(
      {
        path: Type.String({ minLength: 1, description: '.docx path relative to the workspace root.' }),
        outputPath: Type.Optional(
          Type.String({ description: 'Output .pdf path inside the workspace; defaults to the docx name with .pdf.' }),
        ),
        style: Type.Optional(
          Type.Union([Type.Literal('report'), Type.Literal('academic'), Type.Literal('plain')], {
            description: 'Print stylesheet. Default report.',
          }),
        ),
        pageSize: Type.Optional(
          Type.Union(PAGE_SIZES.map((size) => Type.Literal(size)), { description: 'Paper size. Default A4.' }),
        ),
        marginMm: Type.Optional(Type.Integer({ minimum: 0, maximum: 50, description: 'Page margin in mm. Default 16.' })),
        timeoutSeconds: Type.Optional(
          Type.Integer({ minimum: 1, maximum: 300, description: 'Wall-clock limit in seconds. Default 120.' }),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal, _update, ctx) {
      const started = Date.now();
      try {
        const root = realpathSync(ctx.cwd);
        const input = workspacePath(root, params.path);
        let isFile = false;
        try {
          isFile = statSync(input).isFile();
        } catch {
          isFile = false;
        }
        if (!isFile) throw new Error(`Word 文件不可用：${params.path}`);
        if (extname(input).toLowerCase() !== '.docx') throw new Error('docx_to_pdf 需要 .docx 文件');
        const output = params.outputPath
          ? workspacePath(root, params.outputPath)
          : join(dirname(input), `${basename(input, extname(input))}.pdf`);
        if (extname(output).toLowerCase() !== '.pdf') throw new Error('输出文件扩展名必须是 .pdf');
        const result = await runPythonTool({
          tool: 'docx_to_pdf',
          cwd: root,
          args: {
            path: input,
            output_path: output,
            workspace_root: root,
            style: params.style ?? 'report',
            page_size: params.pageSize ?? 'A4',
            margin_mm: params.marginMm ?? 16,
          },
          manifest: PDF_ENV_MANIFEST,
          runner: RUNNER,
          root: PROJECT_ROOT,
          timeoutMs: (params.timeoutSeconds ?? 120) * 1000,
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
