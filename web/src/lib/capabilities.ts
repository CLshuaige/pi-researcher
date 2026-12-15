import type { AdditionEntry } from '../api';

export type Shelf = 'expert' | 'skill' | 'connector' | 'tool';
export interface Capability extends AdditionEntry {
  key: string;
  shelf: Shelf;
  prompt: string;
  search: string;
}

// One returned addition produces at most one card. Never synthesize entries from the legacy catalogs.
export function capabilities(items: AdditionEntry[]): Capability[] {
  return items
    .filter(
      (item) => item.scope !== 'child' && !(item.kind === 'tool' && item.category === '研究流程'),
    )
    .map((item): Capability => {
      const { kind, id, name, category, summary, tags } = item;
      const shelf =
        category === '专家'
          ? 'expert'
          : kind === 'skill'
            ? 'skill'
            : ['连接器', '文献检索', '网页检索'].includes(category ?? '')
              ? 'connector'
              : 'tool';
      return {
        ...item,
        key: `${kind}:${id}`,
        shelf,
        prompt: `请以「${name}」为核心完成一个可复现的完整实验（不要只做单步演示）。

实验目标：请先明确研究问题、假设和成功判据；再设计并执行端到端流程：准备输入数据/参数 → 运行「${name}」→ 校验结果 → 分析关键发现 → 生成可视化图表 → 输出一份结构化实验报告。

请把以下参数集中列为“实验参数”，并在执行前说明默认值、单位、可选范围和修改影响；允许我直接修改后重新运行：
- 数据/场景：使用工具内置示例或最小可运行测试场景
- 核心参数：采用工具默认值，核心输入规模设为小型测试规模
- 时间范围或模拟时长：2024-01-01 至 2024-01-07；模拟类任务运行 10 秒
- 空间分辨率、网格或采样设置：中等分辨率、三维任务使用 20×20×20 网格
- 阈值、迭代次数或收敛条件：相对误差 1%，最多迭代 100 次

执行要求：记录实际使用的参数和环境；关键步骤失败时给出原因和可操作的修复建议；对重要结果做基本合理性检查。最终请产出：1）至少一张能支撑结论的图（标注标题、坐标、单位和图例）；2）原始或整理后的结果文件；3）包含方法、参数、结果、局限性和结论的 Markdown/PDF 报告。若当前工具不能直接生成 PDF，请先生成 Markdown/HTML 报告并说明如何导出 PDF。请直接调用对应工具「${name}」(${id})，不要用 bash 替代。`,
        search: [id, name, summary, category, ...tags].join(' ').toLowerCase(),
      };
    })
    .sort(
      (a, b) =>
        Number(b.kind === 'skill') - Number(a.kind === 'skill') ||
        Number(b.available) - Number(a.available),
    );
}
