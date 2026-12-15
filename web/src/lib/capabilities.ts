import type { CatalogEntry } from '../api';

export type Shelf = 'expert' | 'skill' | 'connector' | 'tool';
export interface Capability extends CatalogEntry {
  key: string;
  shelf: Shelf;
  prompt: string;
  search: string;
}

// Role prompts based on installed research skills, not separately connected agents.
const expertPrompts: Record<string, string> = {
  'research-literature':
    '请以文献调研专家的身份，围绕以下问题梳理已有研究，比较关键证据，并列出可核对的来源：',
  'research-experiment':
    '请以实验执行专家的身份，根据以下研究目标核对实验条件，记录执行步骤、结果与局限：',
  'research-report':
    '请以报告撰写专家的身份，把以下材料整理为研究报告，区分证据支持的结论和仍待验证的问题：',
};

function entry(item: CatalogEntry, shelf: Shelf, prompt: string, name = item.name): Capability {
  return {
    ...item,
    name,
    shelf,
    prompt,
    key: `${shelf}:${item.id}`,
    search: [item.id, name, item.summary, item.category, ...item.tags].join(' ').toLowerCase(),
  };
}

export function capabilities(skills: CatalogEntry[], tools: CatalogEntry[]): Capability[] {
  return [
    ...skills
      .filter((s) => expertPrompts[s.id])
      .map((s) => entry(s, 'expert', expertPrompts[s.id], `${s.name}专家`)),
    ...skills.map((s) => entry(s, 'skill', `请按「${s.name}」技能开展研究：`)),
    ...tools
      .filter((t) => t.scope !== 'child' && t.category !== '研究流程')
      .map((t) =>
        entry(
          t,
          t.category === '文献检索' || t.category === '网页检索' ? 'connector' : 'tool',
          `请使用「${t.name}」(${t.id}) 完成：`,
        ),
      )
      .sort((a, b) => Number(b.available) - Number(a.available)),
  ];
}
