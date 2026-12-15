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
import { SettingsDialog } from './SettingsDialog';

const shelves = {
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
  onClose,
  input,
  researchEnabled,
  locked,
}: {
  entries: Capability[];
  loading: boolean;
  error: boolean;
  retry: () => void;
  onPick: (entry: Capability) => void;
  onClose: () => void;
  input: HTMLTextAreaElement | null;
  researchEnabled: boolean;
  locked: boolean;
}) {
  const [shelf, setShelf] = useState<Shelf>('expert');
  const [query, setQuery] = useState('');
  const { name, hint, icon: Icon } = shelves[shelf];
  const cards = entries.filter(
    (e) => e.shelf === shelf && e.search.includes(query.trim().toLowerCase()),
  );
  return (
    <SettingsDialog
      title="专家 · 技能 · 连接器"
      closeLabel="关闭能力中心"
      size="wide"
      onClose={onClose}
      returnFocusTarget={input}
    >
      <div className="cap-library" data-shelf={shelf}>
        <div className="cap-nav" role="group" aria-label="能力分类">
          {(Object.keys(shelves) as Shelf[]).map((key) => {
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
        <div className="cap-heading">
          <span>
            <Blocks size={14} /> 科研能力中心
          </span>
          <h3>{name}</h3>
          <p>
            {hint} 选中卡片只填入草稿，不会发送。
            {!researchEnabled && '当前为普通对话，研究扩展需开启科研流程。'}
          </p>
        </div>
        <label className="cap-search">
          <Search size={16} />
          <input
            aria-label={`搜索${name}`}
            placeholder={`搜索${name}名称、标签或关键词`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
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
            <p role="status">{query ? '没有匹配的卡片，试试其他关键词。' : '此分类暂无卡片。'}</p>
          ) : (
            <div className="cap-grid">
              {cards.map((card) => (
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
              ))}
            </div>
          )}
        </div>
      </div>
    </SettingsDialog>
  );
}
