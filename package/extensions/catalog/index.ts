/**
 * `/tools` command: browse the tool catalog from inside a pi session.
 * Shares the same catalog, filters and availability checks as `GET /studioapi/tools`.
 *
 * Sub-commands:
 *   /tools [keyword]         filter the catalog
 *   /tools env               list Python tool environments and their status
 *   /tools install <env>     (re)install a tool environment now
 */
import { fileURLToPath } from 'node:url';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { MAX_PAGE_SIZE, queryTools, readToolCatalog } from './core.ts';
import { ensureToolEnv, findManifestsSync, toolEnvStatus } from '../shared/tool-env.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));

export default function catalogExtension(pi: ExtensionAPI) {
  pi.registerCommand('tools', {
    description: 'List catalogued tools: /tools [keyword] | /tools env | /tools install <env>',
    async handler(args, ctx) {
      const input = args.trim();
      try {
        if (/^env$/i.test(input)) {
          const manifests = findManifestsSync(root);
          if (!manifests.length) {
            ctx.ui.notify('当前没有声明 Python 工具环境的扩展。', 'info');
            return;
          }
          const lines = manifests.map((manifest) => {
            const status = toolEnvStatus(root, manifest);
            const detail = status.available
              ? `✓ ${manifest.env} · Python ${status.pythonVersion ?? '?'} · 已安装 ${status.installedAt ?? ''}${status.aliasOf ? `（复用 ${status.aliasOf}）` : ''}`
              : `× ${manifest.env} · ${status.reason ?? '未安装'}`;
            return `${detail}\n    扩展：${manifest.extension} · 依赖：${status.requirements ?? '?'}`;
          });
          ctx.ui.notify(`工具环境（${manifests.length} 个）\n\n${lines.join('\n')}`, 'info');
          return;
        }
        const install = /^install\s+(\S+)$/i.exec(input);
        if (install) {
          const manifest = findManifestsSync(root).find((item) => item.env === install[1]);
          if (!manifest) {
            ctx.ui.notify(`未知的工具环境：${install[1]}`, 'error');
            return;
          }
          const result = await ensureToolEnv(root, manifest, { force: true });
          ctx.ui.notify(
            result.available
              ? `工具环境 ${result.env} 已就绪（Python ${result.pythonVersion}）\n${result.python}`
              : `工具环境 ${result.env} 安装失败：${result.reason}`,
            result.available ? 'info' : 'error',
          );
          return;
        }

        const catalog = await readToolCatalog(root);
        const page = queryTools(catalog.tools, {
          q: input,
          pageSize: MAX_PAGE_SIZE,
          root,
        });
        if (!page.items.length) {
          ctx.ui.notify(`没有匹配 “${input}” 的工具。`, 'info');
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
