import { useState } from 'react';
import {
  ArrowUpRight,
  Blocks,
  GraduationCap,
  LibraryBig,
  Plug,
  Search,
  Wrench,
} from 'lucide-react';
import type { Capability, Shelf } from '../lib/capabilities';

type Filter = Shelf | 'all';
const shelves = {
  all: { name: '全部', icon: Blocks, hint: '选择一项能力，将实验要求填入对话草稿，不会自动发送。' },
  expert: { name: '专家', icon: GraduationCap, hint: '从研究角色出发，用专家提示词描述任务。' },
  skill: { name: '技能', icon: LibraryBig, hint: '按研究阶段选择技能，为当前问题补上方法。' },
  connector: { name: '连接器', icon: Plug, hint: '通过已有的文献与网页工具，查找外部资料。' },
  tool: { name: '工具', icon: Wrench, hint: '选择具体工具，再补充输入、文件或预期结果。' },
} as const;

export function CapabilityLibrary({
  entries,
  loading,
  error,
  retry,
  onPick,
  researchEnabled,
  locked,
}: {
  entries: Capability[];
  loading: boolean;
  error: boolean;
  retry: () => void;
  onPick: (entry: Capability) => void;
  researchEnabled: boolean;
  locked: boolean;
}) {
  const [shelf, setShelf] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const { name, hint } = shelves[shelf];
  const cards = entries.filter(
    (e) => (shelf === 'all' || e.shelf === shelf) && e.search.includes(query.trim().toLowerCase()),
  );
  return (
    <div className="cap-library" data-shelf={shelf}>
      <div className="cap-heading">
        <h2>探索科研能力</h2>
        <p>
          {hint}
          {shelf !== 'all' && ' 选择后只填入草稿，不会自动发送。'}
          {!researchEnabled && ' 普通对话也可使用独立工具。'}
        </p>
      </div>
      <div className="cap-filters">
        <div className="cap-nav" role="group" aria-label="能力分类">
          {(Object.keys(shelves) as Filter[])
            .filter((key) => key === 'all' || entries.some((entry) => entry.shelf === key))
            .map((key) => {
              const { name, icon: TabIcon } = shelves[key];
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={key === shelf}
                  onClick={() => {
                    setShelf(key);
                    setQuery('');
                  }}
                >
                  <TabIcon size={16} />
                  {name}
                </button>
              );
            })}
        </div>
        <label className="cap-search">
          <Search size={16} />
          <input
            aria-label={`搜索${name}`}
            placeholder="搜索名称、标签或关键词"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className="cap-results" aria-busy={loading}>
        {loading ? (
          <p role="status">正在读取能力目录…</p>
        ) : error ? (
          <p role="alert">
            能力目录加载失败。
            <button type="button" onClick={retry}>
              重新加载
            </button>
          </p>
        ) : !cards.length ? (
          <p role="status">{query ? '没有匹配的卡片，试试其他关键词。' : '暂无新增能力。'}</p>
        ) : (
          <div className="cap-grid">
            {cards.map((card) => {
              const Icon = shelves[card.shelf].icon;
              return (
                <button
                  key={card.key}
                  type="button"
                  className="cap-card"
                  disabled={!card.available || locked}
                  onClick={() => onPick(card)}
                >
                  <span className="cap-card-top">
                    <span className="cap-icon">
                      <Icon size={21} />
                    </span>
                    {card.available && <ArrowUpRight size={16} aria-hidden="true" />}
                  </span>
                  <strong>{card.name}</strong>
                  <span className="cap-summary">{card.summary}</span>
                  <span className="cap-tags">
                    {card.tags.map((tag) => (
                      <span key={tag}>{tag}</span>
                    ))}
                  </span>
                  {!card.available && <small>不可用：{card.reason || '未安装或缺少运行时'}</small>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
