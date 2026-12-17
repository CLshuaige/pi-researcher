import { ToolResultCard, ToolCode } from './ToolResultCard';
import { Reveal, Disclosure } from './ui/animated';
import { FileIcon } from './FileIcon';
import { Markdown } from './Markdown';
import { ThinkingBlock } from './ThinkingBlock';
import { Fragment, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Globe2,
  LoaderCircle,
  RotateCcw,
} from 'lucide-react';
import type { ChatMessage, SourceLink } from '../../shared/types';

export function groupAdjacentCommands(messages: ChatMessage[]): ChatMessage[][] {
  const groups: ChatMessage[][] = [];
  for (const [index, message] of messages.entries()) {
    const previous = groups.at(-1);
    const command = message.role === 'tool' && message.name === 'bash';
    const next = messages[index + 1];
    const progressBetweenCommands = message.role === 'assistant' && next?.role === 'tool' && next.name === 'bash';
    if ((command || progressBetweenCommands) && previous?.[0].role === 'tool' && previous[0].name === 'bash') {
      previous.push(message);
    } else groups.push([message]);
  }
  return groups;
}

export function CommandGroup({ messages, renderMessage }: {
  messages: ChatMessage[];
  renderMessage: (message: ChatMessage) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const history = messages.slice(0, -1);
  const latest = messages[messages.length - 1];
  const commandCount = messages.filter(message => message.role === 'tool').length;
  return (
    <section className="command-group" aria-label={`执行命令，共 ${commandCount} 条`}>
      {expanded && <div className="command-history">
        {history.map(message => <Fragment key={message.id}>
          {message.role === 'assistant' ? <div className="command-history-note">
            <ThinkingBlock text={message.thinking} status={message.thinkingStatus} />
            {message.text && <Markdown>{message.text}</Markdown>}
          </div> : renderMessage(message)}
        </Fragment>)}
      </div>}
      <button
        className="command-history-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        {expanded ? '收起' : '展开'}之前的 {commandCount - 1} 条命令与进展记录
      </button>
      <Fragment key={latest.id}>{renderMessage(latest)}</Fragment>
    </section>
  );
}

export function toolTitle(m: Pick<ChatMessage, 'name' | 'args'>) {
  const checklistActions: Record<string, string> = {
    help: '查看清单说明',
    read: '读取研究状态',
    init: '初始化研究清单',
    plan: '规划研究阶段',
    start: '启动研究阶段',
    update: '更新阶段记录',
    accept: '验收研究阶段',
    resolve: '处理待办指令',
    repair: '恢复清单快照',
  };
  const names: Record<string, string> = {
    'research-task': '任务解析',
    academic_search: '文献检索',
    web_search: '网页搜索',
    fetch_arxiv: '读取 arXiv 论文',
    fetch_content: '读取网页',
    get_search_content: '读取检索内容',
    research_checklist: '更新研究清单',
    research_plan: '创建研究清单',
    research_accept: '验收研究阶段',
    research_job: '管理实验任务',
    download_pdf: '下载论文',
    subagent: '研究子任务',
    find: '查找文件',
    grep: '搜索内容',
    ls: '查看目录',
    paper_lookup: '核对论文',
    paper_citations: '检索引用',
    research_delegate: '研究子任务',
    research_workspace: '研究工作空间',
    engine_start: '实验执行',
    fds_simulate: '火灾仿真',
    list_simulation_solvers: '列出可用求解器',
    prepare_solver_simulation: '准备求解输入',
    start_solver_simulation: '启动求解器任务',
    get_solver_simulation_status: '查询求解任务状态',
    get_solver_simulation_result: '获取求解任务结果',
    list_solver_artifacts: '列出求解产物',
    read_solver_artifact: '读取求解产物',
    stop_solver_simulation: '停止求解任务',
    repair_solver_simulation: '修复并重试求解任务',
    read: '读取文件',
    write: '写入文件',
    edit: '编辑文件',
    bash: '执行命令',
    ask_user: '等待你的决定',
  };
  const agentActions: Record<string, string> = {
    list: '查看可用代理',
    get: '查看代理配置',
    models: '查看代理模型',
    guide: '查看代理说明',
    status: '查看子任务状态',
    steer: '补充子任务指令',
    interrupt: '暂停子任务',
    stop: '停止子任务',
  };
  if (m.name === 'subagent' && typeof m.args?.action === 'string' && agentActions[m.args.action])
    return agentActions[m.args.action];
  const title = typeof m.args?.title === 'string' ? m.args.title.replace(/\s+/g, ' ').trim() : '';
  const checklistLabel =
    ['research_checklist', 'research_plan', 'research_accept'].includes(m.name || '')
      ? (title && Array.from(title).slice(0, 12).join('')) ||
        checklistActions[typeof m.args?.action === 'string' ? m.args.action : '']
      : undefined;
  return checklistLabel || names[m.name || ''] || m.name || '工具调用';
}

export type ResolveToolFile = (path: string) =>
  { path: string; name: string; targetPath: string } | undefined;

function extractFileRefs(m: ChatMessage, resolve: ResolveToolFile) {
  const refs = new Map<string, NonNullable<ReturnType<ResolveToolFile>>>();
  const args = m.args || {};
  const collect = (value: unknown) => {
    if (typeof value !== 'string' || !/\.[a-z0-9]+$/i.test(value)) return;
    const ref = resolve(value);
    if (ref && !refs.has(ref.targetPath)) refs.set(ref.targetPath, ref);
  };
  for (const key of ['path', 'file', 'output', 'outputPath', 'resultPath']) collect(args[key]);
  if (Array.isArray(args.files)) args.files.forEach(collect);
  if (Array.isArray(args.outputs)) args.outputs.forEach(collect);
  if (m.text && m.name !== 'read') {
    for (const line of m.text.split('\n')) {
      const match = line.match(
        /(?:^|\s)([\w\-./]+\.(?:md|txt|json|jsonl|csv|py|ts|js|html|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|bib|tex|yaml|yml|toml|xml|sh|rs|go|java|c|cpp|h|hpp|cs|rb|php|sql|ipynb))(?:\s|$)/i,
      );
      if (match) collect(match[1]);
    }
  }
  return [...refs.values()].slice(0, 5);
}

function SourceGroup({ host, links }: { host: string; links: SourceLink[] }) {
  const [open, setOpen] = useState(true);
  const label = host.includes('arxiv')
    ? 'arXiv'
    : host.includes('semanticscholar')
      ? 'Semantic Scholar'
      : host.includes('openalex')
        ? 'OpenAlex'
        : host;
  return (
    <div>
      <button className="source-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="source-symbol">
          <Globe2 size={13} />
        </span>
        <span className="source-label">在 {label} 中搜索</span>
        <span className="source-count">{links.length} 处资源</span>
        {open ? <ChevronDown className="icon" /> : <ChevronRight className="icon" />}
      </button>
      <Reveal open={open}>
        <div className="source-links">
          {links.map((link) => (
            <a key={link.url} href={link.url} title={link.url} target="_blank" rel="noreferrer">
              {link.title}
            </a>
          ))}
        </div>
      </Reveal>
    </div>
  );
}

export function ToolStep({
  message: m,
  toolName,
  onRetry,
  onPreviewFile,
  resolveToolFile,
}: {
  message: ChatMessage;
  toolName?: string;
  onRetry: () => void;
  onPreviewFile?: (path: string, name: string) => void;
  resolveToolFile: ResolveToolFile;
}) {
  const title = toolName ?? toolTitle(m);
  const [open, setOpen] = useState(!['research_checklist', 'research_plan', 'research_accept'].includes(m.name || ''));
  const [retrying, setRetrying] = useState(false);
  const running = m.status === 'running';
  const completed = m.status === 'completed';
  const groups = new Map<string, SourceLink[]>();
  for (const link of m.links || []) {
    try {
      const url = new URL(link.url);
      if (!['http:', 'https:'].includes(url.protocol)) continue;
      const host = url.hostname;
      groups.set(host, [...(groups.get(host) || []), link]);
    } catch {
      /* malformed tool link */
    }
  }
  const fileRefs =
    (completed || !m.status) && onPreviewFile ? extractFileRefs(m, resolveToolFile) : [];
  const detail =
    (m.retryStatus === 'running' ? (m.retryProgress || `正在重试这一步（第 ${m.retryAttempts} 次）`) : '') ||
    m.description ||
    (typeof m.args?.query === 'string'
      ? m.args.query
      : typeof m.args?.path === 'string'
        ? m.args.path
        : typeof m.args?.objective === 'string'
          ? m.args.objective
          : running
            ? '正在处理，结果会持续更新'
            : completed
              ? '点击展开查看这一步的执行结果'
              : '可以展开查看详情，或重试这一步');
  return (
    <section className="tool-step" aria-label={title}>
      <div className="tool-step-header">
        <span
          className={`step-status ${m.status || 'pending'}`}
          role="img"
          aria-label={
            running
              ? '正在运行'
              : completed
                ? '已完成'
                : m.status === 'failed'
                  ? '需要关注'
                  : m.status === 'cancelled'
                    ? '已停止'
                    : '等待中'
          }
          title={
            running
              ? '正在运行'
              : completed
                ? '已完成'
                : m.status === 'failed'
                  ? '需要关注，可展开查看详情'
                  : m.status === 'cancelled'
                    ? '已停止'
                    : '等待中'
          }
        >
          {running ? <LoaderCircle size={17} className="spin" /> : <span className="step-light" />}
        </span>
        <button className="step-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
          <strong className={running ? 'running-title' : ''}>
            {title}
            {running && '…'}
          </strong>
          <span className="step-description">{detail}</span>
        </button>
        <time className="step-time">
          {new Date(m.timestamp).toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
          })}
        </time>
        <div className="step-controls">
          <button
            className="icon-button step-retry-btn"
            aria-label={`重试${m.name}`}
            title="重试这一步"
            disabled={retrying || m.retryStatus === 'running'}
            onClick={async () => {
              setRetrying(true);
              try {
                await onRetry();
              } finally {
                setRetrying(false);
              }
            }}
          >
            {retrying ? <LoaderCircle size={13} className="spin" /> : <RotateCcw size={13} />}
          </button>
          <button
            className="icon-button"
            aria-label={open ? '收起步骤详情' : '展开步骤详情'}
            title={open ? '收起详情' : '展开详情'}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </div>
      </div>
      {m.retryAttempts ? (
        <p className="tool-retry-note">
          {m.retryError || (m.retryStatus === 'running' ? `第 ${m.retryAttempts} 次重试` : `已重试 ${m.retryAttempts} 次`)}
        </p>
      ) : null}
      {/* File references below the step header */}
      {fileRefs.length > 0 && (
        <div className="tool-file-refs">
          {fileRefs.map((ref) => (
            <button
              key={ref.targetPath}
              className="tool-file-card"
              onClick={() => onPreviewFile?.(ref.path, ref.name)}
              title={ref.targetPath}
            >
              <span className="file-card-icon">
                <FileIcon name={ref.name} size={28} />
              </span>
              <span className="file-card-label">
                <strong>{ref.name}</strong>
                <small>{/\.(md|markdown)$/i.test(ref.name) ? 'Markdown 文档' : '研究文件'}</small>
              </span>
              <span className="file-card-open">
                预览 <ChevronRight size={14} />
              </span>
            </button>
          ))}
        </div>
      )}
      <Reveal open={open}>
        <ToolResultCard message={m} label={title}>
          {groups.size > 0 ? (
            <>
              {[...groups].map(([host, links]) => (
                <SourceGroup key={host} host={host} links={links} />
              ))}
              <Disclosure className="raw-tool-output" title="执行详情">
                <div className="tool-output">
                  <ToolCode>{m.text}</ToolCode>
                </div>
              </Disclosure>
            </>
          ) : (
            <div className="tool-output">
              {!m.text && running ? (
                <span className="tool-summary">
                  <LoaderCircle size={13} className="spin" /> 等待工具返回结果…
                </span>
              ) : (
                <ToolCode>{m.text || '工具已结束，未返回文本。'}</ToolCode>
              )}
            </div>
          )}
        </ToolResultCard>
      </Reveal>
    </section>
  );
}
