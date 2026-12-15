import { useEffect, useMemo, useState } from 'react';
import { api, type AdditionEntry } from '../api';
import {
  catalogMatcher,
  catalogSearchText,
  taxonomy as defaultTaxonomy,
  type Taxonomy,
} from '../../../package/extensions/catalog/taxonomy';

export interface Capability extends AdditionEntry {
  key: string;
  directions: string[];
  prompt: string;
  search: string;
}

function capabilityPrompt({ kind, id, summary }: AdditionEntry): string {
  if (kind === 'skill') return summary;
  switch (id) {
    case 'fds_simulate':
      return experimentPrompt;
    case 'pdf_text_extract':
      return `请提取我提供的 PDF 中可复制的文字。按我指定的页码读取，未指定时从第 1 页开始，先读最多 20 页。请保留原文，注明实际页码范围和是否截断；如果是没有文字层的扫描件，请提示需要 OCR。`;
    case 'docx_text_extract':
      return `请从我提供的 Word 文件（.docx）中提取正文段落和表格。请按原文顺序保留段落，按行列展示表格，并注明段落数、表格数和是否截断。`;
    case 'xlsx_to_csv':
      return `请将我提供的 Excel 文件（.xlsx）中的指定工作表转换为 CSV。未指定时选第一个工作表，默认最多导出 200 行。请保留表头和列顺序，返回 CSV 内容，注明工作表名称、实际导出行数和是否截断。`;
    case 'markdown_to_html':
      return `请将我提供的 Markdown 原文转换为 HTML 片段。请保留标题层级、列表、链接、表格和代码块，返回可直接复制的 HTML 源码，不要改写原文。`;
    case 'html_to_text':
      return `请从我提供的 HTML 源码中提取标题和可读正文。请去除脚本、样式和 HTML 标签，保留段落结构，并单独列出提取到的链接。`;
    default:
      return summary;
  }
}

const experimentPrompt = `请完成一个可复现的火灾模拟实验（不要只做单步演示）。

实验目标：请先明确研究问题、假设和成功判据；再设计并执行端到端流程：准备输入数据/参数 → 执行模拟 → 校验结果 → 分析关键发现 → 生成可视化图表 → 输出一份结构化实验报告。

请把以下参数集中列为“实验参数”，并在执行前说明默认值、单位、可选范围和修改影响；允许我直接修改后重新运行：
- 数据/场景：使用内置示例或最小可运行测试场景
- 核心参数：采用默认值，核心输入规模设为小型测试规模
- 时间范围或模拟时长：2024-01-01 至 2024-01-07；模拟类任务运行 10 秒
- 空间分辨率、网格或采样设置：中等分辨率、三维任务使用 20×20×20 网格
- 阈值、迭代次数或收敛条件：相对误差 1%，最多迭代 100 次

执行要求：记录实际使用的参数和环境；关键步骤失败时给出原因和可操作的修复建议；对重要结果做基本合理性检查。最终请产出：1）至少一张能支撑结论的图（标注标题、坐标、单位和图例）；2）原始或整理后的结果文件；3）包含方法、参数、结果、局限性和结论的 Markdown/PDF 报告。若不能直接生成 PDF，请先生成 Markdown/HTML 报告并说明如何导出 PDF。`;

// Only migrate the generated wrapper of a draft saved by the single-tag UI. Never
// run this on new input, on removal, or on an unrelated mention inside the draft.
export function upgradeSingleToolDraft(text: string, key: string) {
  const prefix = /^请使用工具「[^」\n]+」\(([^)\n]+)\)/.exec(text);
  if (prefix && key === `tool:${prefix[1]}`) return `请${text.slice(prefix[0].length)}`;
  if (key !== 'tool:fds_simulate') return text;
  const oldStart = '请以「火灾仿真」为核心完成一个可复现的完整实验';
  const oldEnd = '请直接调用对应工具「火灾仿真」(fds_simulate)，不要用 bash 替代。';
  if (!text.startsWith(oldStart) || !text.includes(oldEnd)) return text;
  return text
    .replace(oldStart, '请完成一个可复现的火灾模拟实验')
    .replace('运行「火灾仿真」→', '执行模拟 →')
    .replace('使用工具内置示例', '使用内置示例')
    .replace('采用工具默认值', '采用默认值')
    .replace('若当前工具不能直接生成 PDF', '若不能直接生成 PDF')
    .replace(oldEnd, '');
}

// One returned addition produces at most one card. Never synthesize entries from the legacy catalogs.
export function capabilities(items: AdditionEntry[], taxonomy = defaultTaxonomy): Capability[] {
  return items
    .filter(
      (item) => item.scope !== 'child' && !(item.kind === 'tool' && item.category === '研究流程'),
    )
    .map((item): Capability => {
      const { kind, id, classification } = item;
      return {
        ...item,
        key: `${kind}:${id}`,
        directions:
          classification?.domain === 'research'
            ? [classification.primaryDiscipline, ...(classification.relatedDisciplines ?? [])]
            : [classification?.domain ?? 'other'],
        prompt: capabilityPrompt(item),
        search: catalogSearchText(item, taxonomy),
      };
    })
    .sort(
      (a, b) =>
        Number(b.kind === 'skill') - Number(a.kind === 'skill') ||
        Number(b.available) - Number(a.available),
    );
}

export interface CapabilityFacet {
  id: string;
  label: string;
  count: number;
}

/** Each facet counts search hits with only the opposite row applied. */
export function filterCapabilities(
  entries: Capability[],
  taxonomy: Taxonomy,
  query: string,
  direction: string,
  toolType: string,
) {
  const matches = catalogMatcher(query);
  const directions = new Map<string, number>([
    ['all', 0],
    ['office', 0],
  ]);
  const types = new Map<string, number>([['all', 0]]);
  for (const id of Object.keys(taxonomy.toolTypes)) types.set(id, 0);
  const groups = new Map<string, Capability[]>();
  const increment = (counts: Map<string, number>, id: string) =>
    counts.set(id, (counts.get(id) ?? 0) + 1);
  let total = 0;
  for (const card of entries) {
    for (const id of card.directions) if (!directions.has(id)) directions.set(id, 0);
    if (!matches(card.search)) continue;
    const type = card.classification?.toolType;
    const inDirection = direction === 'all' || card.directions.includes(direction);
    const inType = toolType === 'all' || type === toolType;
    if (inDirection) {
      increment(types, 'all');
      if (type) increment(types, type);
    }
    if (inType) {
      increment(directions, 'all');
      for (const id of card.directions) increment(directions, id);
    }
    if (!inDirection || !inType) continue;
    // A related discipline is a second way to find a card, never a second listing.
    const group = direction === 'all' ? card.directions[0] : direction;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(card);
    total++;
  }
  const facets = (counts: Map<string, number>, labels: Record<string, string>): CapabilityFacet[] =>
    Array.from(counts, ([id, count]) => ({ id, label: labels[id] ?? id, count }));
  const directionFacets = facets(directions, {
    all: '全部',
    office: '办公',
    other: '其他',
    ...taxonomy.disciplines,
  });
  return {
    directions: directionFacets,
    types: facets(types, { all: '全部', ...taxonomy.toolTypes }),
    groups: directionFacets
      .filter(({ id }) => groups.has(id))
      .map(({ id, label }) => ({ id, label, cards: groups.get(id)! })),
    total,
  };
}

// Load once per conversation, not once per historical message.
export function useCapabilityCatalog() {
  const [catalog, setCatalog] = useState<{ entries: Capability[]; taxonomy: Taxonomy }>({
    entries: [],
    taxonomy: defaultTaxonomy,
  });
  const { entries, taxonomy } = catalog;
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let cancelled = false;
    async function loadAdditions() {
      const first = await api.additions({ pageSize: 100 });
      const items = [...first.items];
      for (let page = 2; !cancelled && page <= first.pages; page++) {
        items.push(...(await api.additions({ page, pageSize: 100 })).items);
      }
      if (!cancelled) {
        const dictionary = first.taxonomy ?? defaultTaxonomy;
        setCatalog({ entries: capabilities(items, dictionary), taxonomy: dictionary });
        setCatalogState('ready');
      }
    }
    setCatalogState('loading');
    void loadAdditions().catch(() => {
      if (!cancelled) setCatalogState('error');
    });
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);
  const byKey = useMemo(() => new Map(entries.map((entry) => [entry.key, entry])), [entries]);
  return { entries, taxonomy, byKey, catalogState, retry: () => setLoadAttempt((n) => n + 1) };
}

export type CapabilityCatalog = ReturnType<typeof useCapabilityCatalog>;
