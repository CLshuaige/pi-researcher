/**
 * `/tools` command: browse the tool catalog from inside a pi session.
 * Shares the same catalog, filters and availability checks as `GET /studioapi/tools`.
 */
import { fileURLToPath } from 'node:url';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { MAX_PAGE_SIZE, queryTools, readToolCatalog } from './core.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));

export default function catalogExtension(pi: ExtensionAPI) {
  pi.registerCommand('tools', {
    description: 'List catalogued tools: /tools [keyword]',
    async handler(args, ctx) {
      try {
        const catalog = await readToolCatalog(root);
        const page = queryTools(catalog.tools, {
          q: args.trim(),
          pageSize: MAX_PAGE_SIZE,
          root,
        });
        if (!page.items.length) {
          ctx.ui.notify(`没有匹配 “${args.trim()}” 的工具。`, 'info');
          return;
        }
        const lines = page.items.map(
          (tool) =>
            `${tool.available ? '✓' : '×'} ${tool.name} (${tool.id}) · ${tool.tags.join(' / ')}\n    ${tool.summary}${
              tool.reason ? `\n    不可用：${tool.reason}` : ''
            }`,
        );
        ctx.ui.notify(`共 ${page.total} 个工具\n\n${lines.join('\n')}`, 'info');
      } catch (error) {
        ctx.ui.notify(`读取工具目录失败：${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
  });
}
