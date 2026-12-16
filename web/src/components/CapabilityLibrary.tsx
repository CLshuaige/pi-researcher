import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BriefcaseBusiness,
  Check,
  FileCode2,
  FileSearch,
  FileText,
  Flame,
  FlaskConical,
  LibraryBig,
  ListChecks,
  RotateCcw,
  Search,
  Sheet,
  Square,
  TextQuote,
  Wrench,
} from 'lucide-react';
import {
  filterCapabilities,
  type Capability,
  type CapabilityCatalog,
  type CapabilityFacet,
} from '../lib/capabilities';

const toolIcons = new Map([
  ['fds_simulate', Flame],
  ['pdf_text_extract', FileSearch],
  ['docx_text_extract', FileText],
  ['xlsx_to_csv', Sheet],
  ['markdown_to_html', FileCode2],
  ['html_to_text', TextQuote],
]);

export function CapabilityIcon({ entry, size }: { entry: Capability; size: number }) {
  const Icon = entry.kind === 'skill' ? LibraryBig : (toolIcons.get(entry.id) ?? Wrench);
  return <Icon size={size} aria-hidden="true" />;
}

function FilterRow({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: CapabilityFacet[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="cap-filter" role="group" aria-label={label}>
      <strong>{label}</strong>
      <div className="cap-nav">
        {options.map(({ id, label, count }) => (
          <button
            key={id}
            type="button"
            aria-pressed={value === id}
            disabled={id !== 'all' && !count}
            onClick={() => onChange(id)}
          >
            {label} <span>{count} 个</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function CapabilityLibrary({
  catalog,
  selected,
  onPick,
  locked,
}: {
  catalog: CapabilityCatalog;
  selected: string[];
  onPick: (entries: Capability[]) => void;
  locked: boolean;
}) {
  const { entries, byKey, taxonomy, catalogState, retry } = catalog;
  const [direction, setDirection] = useState('all');
  const [toolType, setToolType] = useState('all');
  const [query, setQuery] = useState('');
  const [batch, setBatch] = useState<string[] | null>(null);
  const filtered = !!query || direction !== 'all' || toolType !== 'all';
  const { directions, types, groups, total } = useMemo(
    () => filterCapabilities(entries, taxonomy, query, direction, toolType),
    [entries, taxonomy, query, direction, toolType],
  );

  function pick(card: Capability) {
    if (!batch) return onPick([card]);
    setBatch(
      batch.includes(card.key) ? batch.filter((key) => key !== card.key) : [...batch, card.key],
    );
  }

  function resetFilters() {
    setQuery('');
    setDirection('all');
    setToolType('all');
  }

  return (
    <div className="cap-library">
      <div className="cap-heading">
        <div>
          <h2>探索科研工具</h2>
          <p>点击卡片填入草稿，支持跨分类多选。</p>
        </div>
        <label className="cap-search">
          <Search size={17} aria-hidden="true" />
          <input
            aria-label="搜索工具、标签、关键词"
            placeholder="搜索工具、标签、关键词"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      {catalogState === 'ready' && (
        <>
          <div className="cap-filters">
            <FilterRow
              label="科研方向"
              options={directions}
              value={direction}
              onChange={setDirection}
            />
            <FilterRow label="工具类型" options={types} value={toolType} onChange={setToolType} />
          </div>
          <div className="cap-toolbar">
            <h3 aria-live="polite">
              {filtered ? '筛选结果' : '全部工具'} <span>· {total} 个</span>
            </h3>
            <button className="cap-reset" type="button" disabled={!filtered} onClick={resetFilters}>
              <RotateCcw size={14} aria-hidden="true" />
              重置筛选
            </button>
            <div className="cap-batch">
              <button
                type="button"
                aria-pressed={!!batch}
                onClick={() => setBatch(batch ? null : [])}
              >
                <ListChecks size={16} aria-hidden="true" />
                {batch ? '取消多选' : '多选'}
              </button>
              {batch && (
                <button
                  type="button"
                  disabled={!batch.length || locked}
                  onClick={() => onPick(batch.flatMap((key) => byKey.get(key) ?? []))}
                >
                  添加到对话（{batch.length}）
                </button>
              )}
            </div>
          </div>
        </>
      )}
      <div className="cap-results" aria-busy={catalogState === 'loading'}>
        {catalogState === 'loading' ? (
          <p role="status">正在读取能力目录…</p>
        ) : catalogState === 'error' ? (
          <p role="alert">
            能力目录加载失败。
            <button type="button" onClick={retry}>
              重新加载
            </button>
          </p>
        ) : !total ? (
          <p role="status">
            {filtered ? '没有匹配的工具，请调整筛选条件或关键词。' : '暂无新增能力。'}
          </p>
        ) : (
          groups.map(({ id, label, cards }) => {
            const GroupIcon =
              id === 'office' ? BriefcaseBusiness : id === 'other' ? Wrench : FlaskConical;
            return (
              <section key={id} className="cap-group" aria-label={label}>
                <h4>
                  <GroupIcon size={17} aria-hidden="true" />
                  {label} <span>{cards.length} 个</span>
                </h4>
                <div className="cap-grid">
                  {cards.map((card) => {
                    const added = selected.includes(card.key);
                    const checked = added || !!batch?.includes(card.key);
                    const ActionIcon = checked ? Check : batch ? Square : ArrowUpRight;
                    return (
                      <button
                        key={card.key}
                        type="button"
                        className="cap-card"
                        aria-pressed={checked}
                        disabled={!card.available || locked || (!!batch && added)}
                        onClick={() => pick(card)}
                      >
                        <span className="cap-card-top">
                          <span className="cap-icon">
                            <CapabilityIcon entry={card} size={20} />
                          </span>
                          <strong>{card.name}</strong>
                          {(checked || card.available) && (
                            <ActionIcon size={17} aria-hidden="true" />
                          )}
                        </span>
                        <span className="cap-summary">{card.summary}</span>
                        <span className="cap-tags">
                          {card.classification && (
                            <span className="cap-type">
                              {taxonomy.toolTypes[card.classification.toolType]}
                            </span>
                          )}
                          {card.tags.map((tag) => (
                            <span key={tag}>{tag}</span>
                          ))}
                        </span>
                        {!card.available && (
                          <small>不可用：{card.reason || '未安装或缺少运行时'}</small>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
