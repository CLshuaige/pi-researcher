import { Button } from './ui/Button';
import { FileIcon } from './FileIcon';
import { api, type CatalogEntry } from '../api';
import { capabilities, type Capability } from '../lib/capabilities';
import { CapabilityLibrary } from './CapabilityLibrary';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  Fragment,
} from 'react';
import {
  LayoutGrid,
  Pause,
  Square,
  Plus,
  X,
  LoaderCircle,
  Quote,
  Shield,
  ShieldCheck,
} from 'lucide-react';
import type { Attachment, MessageQuote, RunStatus } from '../../shared/types';

export function Composer({
  libraryOpen,
  onLibraryChange,
  sessionId,
  researchEnabled,
  onResearchChange,
  draft = false,
  initialFiles = [],
  status,
  connected,
  focusRequest = 0,
  suggestion,
  quote,
  quotes,
  onRemoveQuote,
  onRemoveQuotes,
  onRemoveQuoteAt,
  onSend,
  onCommand,
  onStop,
  onUpload,
  reportError,
  onPreviewFile,
}: {
  libraryOpen: boolean;
  onLibraryChange: (open: boolean) => void;
  sessionId: string;
  researchEnabled: boolean;
  onResearchChange: (enabled: boolean) => Promise<void>;
  draft?: boolean;
  initialFiles?: Attachment[];
  status: RunStatus;
  connected: boolean;
  focusRequest?: number;
  suggestion?: { text: string; key: number };
  quote?: MessageQuote;
  quotes?: MessageQuote[];
  onRemoveQuote: () => void;
  onRemoveQuotes: () => void;
  onRemoveQuoteAt?: (index: number) => void;
  onSend: (
    text: string,
    files: Attachment[],
    quote?: MessageQuote,
    quotes?: MessageQuote[],
  ) => Promise<void>;
  /** Sends a slash command (for example `/tools`) instead of a chat message. */
  onCommand?: (command: string) => Promise<void>;
  onStop: () => Promise<void>;
  onUpload: (files: File[]) => Promise<Attachment[]>;
  reportError: (message: string) => void;
  onPreviewFile?: (path: string, name: string) => void;
}) {
  // Keep the one draft locally while switching history or refreshing.
  const [savedDraft] = useState<{ text: string; files: Attachment[] }>(() => {
    if (draft) {
      try {
        const saved = JSON.parse(localStorage.getItem(`gewu-draft-${sessionId}`) || 'null');
        if (saved) return saved;
      } catch {}
    }
    return { text: '', files: initialFiles };
  });
  const [text, setText] = useState(savedDraft.text);
  const [files, setFiles] = useState<Attachment[]>(savedDraft.files);
  const [commandIndex, setCommandIndex] = useState(0);
  const [commandDismissed, setCommandDismissed] = useState(false);
  const [catalog, setCatalog] = useState<{ skills: CatalogEntry[]; tools: CatalogEntry[] }>({
    skills: [],
    tools: [],
  });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let cancelled = false;
    async function loadTools() {
      const first = await api.tools({ pageSize: 100 });
      const tools = [...first.items];
      for (let page = 2; page <= first.pages; page++) {
        if (cancelled) break;
        tools.push(...(await api.tools({ page, pageSize: 100 })).items);
      }
      return tools;
    }
    setCatalogState('loading');
    void Promise.all([loadTools(), api.skills()])
      .then(([tools, skills]) => {
        if (!cancelled) {
          setCatalog({ tools, skills: skills.items });
          setCatalogState('ready');
        }
      })
      .catch(() => {
        if (!cancelled) setCatalogState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);
  // The slash menu is branch additions only; it does not depend on the full card library.
  const [palette, setPalette] = useState<Capability[]>([]);
  useEffect(() => {
    let cancelled = false;
    async function loadAdditions() {
      const first = await api.additions({ pageSize: 100 });
      const items = [...first.items];
      for (let page = 2; !cancelled && page <= first.pages; page++) {
        items.push(...(await api.additions({ page, pageSize: 100 })).items);
      }
      if (!cancelled)
        setPalette(
          capabilities(
            items.filter((item) => item.kind === 'skill'),
            items.filter((item) => item.kind === 'tool'),
          ).filter((entry) => entry.shelf !== 'expert'),
        );
    }
    void loadAdditions().catch(() => {
      /* Manual slash commands remain available. */
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!draft) {
      try {
        localStorage.removeItem(`gewu-draft-${sessionId}`);
      } catch {}
      return;
    }
    try {
      localStorage.setItem(`gewu-draft-${sessionId}`, JSON.stringify({ text, files }));
    } catch {}
  }, [draft, sessionId, text, files]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [autoMode, setAutoMode] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [modeSaving, setModeSaving] = useState(false);
  useEffect(() => {
    if (!researchEnabled) return;
    let cancelled = false;
    const load = () =>
      api
        .getConfig(sessionId, 'research-modules')
        .then(({ value }) => {
          if (!cancelled) setAutoMode((value.interactionMode ?? 'auto') === 'auto');
        })
        .catch((error) => {
          if (!cancelled) reportError(error.message);
        });
    void load();
    window.addEventListener('research-config-changed', load);
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.removeEventListener('research-config-changed', load);
      window.removeEventListener('focus', load);
    };
  }, [sessionId, researchEnabled, reportError]);
  async function toggleMode() {
    if (modeSaving) return;
    setModeSaving(true);
    try {
      const { value } = await api.getConfig(sessionId, 'research-modules');
      const saved = await api.patchConfig(sessionId, 'research-modules', {
        interactionMode: (value.interactionMode ?? 'auto') === 'auto' ? 'review' : 'auto',
      });
      setAutoMode(saved.value.interactionMode === 'auto');
      window.dispatchEvent(new Event('research-config-changed'));
    } catch (error) {
      reportError((error as Error).message);
    } finally {
      setModeSaving(false);
    }
  }
  const fileInput = useRef<HTMLInputElement>(null);
  const editorRoot = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const appliedFocus = useRef(0);
  useLayoutEffect(() => {
    if (focusRequest <= appliedFocus.current || busy || uploading || !connected) return;
    appliedFocus.current = focusRequest;
    if (
      document.activeElement === document.body ||
      editorRoot.current?.contains(document.activeElement)
    )
      input.current?.focus();
  }, [focusRequest, busy, uploading, connected]);
  const composing = useRef(false);
  const submitting = useRef(false);
  const resizeInput = useCallback(() => {
    const field = input.current;
    if (!field) return;
    const scrollTop = field.scrollTop;
    field.style.height = '0px';
    if (field.value) field.style.height = `${field.scrollHeight}px`;
    field.scrollTop = scrollTop;
  }, []);
  useLayoutEffect(resizeInput, [text, resizeInput]);
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === field.clientWidth) return;
      width = field.clientWidth;
      resizeInput();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [resizeInput]);
  useEffect(() => {
    if (quote || quotes?.length) input.current?.focus();
  }, [quote, quotes]);
  const running = status === 'running' || status === 'waiting' || status === 'stopping';
  const hasInput = !!text.trim() || !!files.length;
  const stopMode = running && !hasInput;
  const plainStop = !researchEnabled || sessionId === 'demo';
  const sendLabel = stopMode
    ? plainStop
      ? '停止生成'
      : '暂停研究'
    : running
      ? researchEnabled
        ? '发送纠偏消息'
        : '补充消息'
      : '发送消息';
  const hasAttachments = files.length > 0;
  const hasQuote = !!quote;
  const hasQuotes = (quotes?.length ?? 0) > 0;
  // The menu opens only while the first token is still being typed: "/" then letters,
  // no space yet. Once arguments follow, Enter sends as usual.
  const entries = useMemo(() => capabilities(catalog.skills, catalog.tools), [catalog]);
  const paletteQuery =
    text.startsWith('/') && !text.includes('\n') && !/\s/.test(text)
      ? text.slice(1).toLowerCase()
      : null;
  const paletteMatches =
    paletteQuery === null ? [] : palette.filter((entry) => entry.search.includes(paletteQuery));
  const paletteOpen = paletteQuery !== null && !commandDismissed && paletteMatches.length > 0;
  const activeEntry = Math.min(commandIndex, Math.max(0, paletteMatches.length - 1));

  function applyEntry(entry: Capability, fromLibrary = false) {
    if (!entry.available) {
      reportError(`${entry.name} 当前不可用：${entry.reason ?? '未安装或缺少运行时'}`);
      return;
    }
    setText((previous) =>
      fromLibrary && previous ? `${entry.prompt}\n${previous}` : entry.prompt,
    );
    if (fromLibrary) onLibraryChange(false);
    setCommandDismissed(true);
    setCommandIndex(0);
    input.current?.focus();
  }

  useEffect(() => {
    if (suggestion) {
      setText(suggestion.text);
    }
  }, [suggestion]);

  async function submit() {
    if (switching || submitting.current || uploading || !connected || status === 'stopping') return;
    submitting.current = true;
    setBusy(true);
    try {
      const trimmed = text.trim();
      const isCommand =
        trimmed.startsWith('/') && trimmed.length > 1 && !files.length && !hasQuote && !hasQuotes;
      if (stopMode) await onStop();
      else if (isCommand && onCommand) {
        await onCommand(trimmed);
        setText('');
        setCommandDismissed(false);
      } else if (hasInput) {
        await onSend(trimmed, files, quote, quotes);
        setText('');
        setFiles([]);
        onRemoveQuote();
        onRemoveQuotes();
      }
    } catch (error) {
      reportError((error as Error).message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function upload(selected: FileList | null) {
    if (!selected?.length) return;
    if (files.length + selected.length > 10) {
      reportError('每条消息最多添加 10 个附件');
      return;
    }
    setUploading(true);
    try {
      const added = await onUpload([...selected]);
      setFiles((old) => [...old, ...added]);
    } catch (error) {
      reportError((error as Error).message);
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function removeFile(file: Attachment) {
    setFiles((old) => old.filter((f) => f.id !== file.id));
    try {
      await api.deleteFile(sessionId, file.path);
    } catch {
      // 文件可能已随消息发送或不存在；仅从前端列表移除即可
    }
  }

  // Determine if textarea has multiple lines (for layout switch)
  const isMultiline = text.includes('\n') || text.length > 40;
  return (
    <div className="composer-area" ref={editorRoot}>
      {libraryOpen && (
        <CapabilityLibrary
          entries={entries}
          loading={catalogState === 'loading'}
          error={catalogState === 'error'}
          retry={() => setLoadAttempt((n) => n + 1)}
          onClose={() => onLibraryChange(false)}
          onPick={(entry) => applyEntry(entry, true)}
          input={input.current}
          researchEnabled={researchEnabled}
          locked={busy || uploading || !connected}
        />
      )}
      <form
        className="composer-row"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {/* Floating attachments and quote above the input */}
        {(hasAttachments || hasQuote || hasQuotes) && (
          <div className="composer-floating">
            {hasQuotes &&
              quotes!.map((q, i) => (
                <div className="floating-quote" key={q.messageId + i}>
                  <Quote size={12} />
                  <span className="floating-quote-text">{q.text.slice(0, 50)}</span>
                  <button
                    type="button"
                    className="floating-remove"
                    aria-label="移除引用"
                    onClick={() => {
                      // Remove individual quote from array
                      if (onRemoveQuoteAt) onRemoveQuoteAt(i);
                      else onRemoveQuotes();
                    }}
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
            {hasQuote && !hasQuotes && (
              <div className="floating-quote">
                <Quote size={12} />
                <span className="floating-quote-text">{quote.text.slice(0, 50)}</span>
                <button
                  type="button"
                  className="floating-remove"
                  aria-label="移除引用"
                  onClick={onRemoveQuote}
                >
                  <X size={11} />
                </button>
              </div>
            )}
            {hasAttachments && (
              <div className="floating-files">
                {files.map((file) => {
                  return (
                    <span key={file.id} className="floating-file-chip">
                      <button
                        type="button"
                        className="floating-file-name"
                        title={`预览 ${file.name}`}
                        onClick={() => onPreviewFile?.(file.path, file.name)}
                      >
                        <FileIcon name={file.name} size={18} />
                        <span>{file.name}</span>
                      </button>
                      <button
                        type="button"
                        className="floating-remove"
                        aria-label={`移除附件 ${file.name}`}
                        onClick={() => removeFile(file)}
                      >
                        <X size={13} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Main composer container */}
        <div className={`composer-container${isMultiline ? ' multiline' : ''}`}>
          {paletteOpen && (
            <div className="composer-command-menu" role="listbox" aria-label="技能与工具">
              {paletteMatches.map((entry, index) => (
                <Fragment key={entry.key}>
                  {(index === 0 ||
                    (paletteMatches[index - 1].shelf === 'skill') !==
                      (entry.shelf === 'skill')) && (
                    <div className="composer-command-section">
                      {entry.shelf === 'skill' ? '技能' : '工具'}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={index === activeEntry}
                    aria-disabled={!entry.available || undefined}
                    className={`composer-command-item${index === activeEntry ? ' active' : ''}${
                      !entry.available ? ' unavailable' : ''
                    }`}
                    onMouseEnter={() => setCommandIndex(index)}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      applyEntry(entry);
                    }}
                  >
                    <span className="composer-command-usage">{entry.name}</span>
                    <span className="composer-command-hint">
                      {entry.shelf === 'skill'
                        ? entry.summary
                        : [entry.id, ...entry.tags].join(' · ')}
                      {!entry.available && ` · ${entry.reason ?? '未安装'}`}
                    </span>
                    {!entry.available && (
                      <span className="composer-command-state" title={entry.reason}>
                        不可用
                      </span>
                    )}
                  </button>
                </Fragment>
              ))}
            </div>
          )}
          <div className="composer-editor-wrapper">
            <textarea
              ref={input}
              className="composer-input"
              value={text}
              rows={1}
              onChange={(event) => {
                setText(event.target.value);
                setCommandDismissed(false);
                setCommandIndex(0);
              }}
              placeholder={
                !researchEnabled
                  ? '输入消息'
                  : running
                    ? '补充信息，或修正当前的研究方向'
                    : '输入消息，或提出你的研究想法'
              }
              aria-label="研究消息"
              disabled={busy || uploading || !connected}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229)
                  return;
                if (paletteOpen) {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setCommandIndex((index) => (index + 1) % paletteMatches.length);
                    return;
                  }
                  if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setCommandIndex(
                      (index) => (index - 1 + paletteMatches.length) % paletteMatches.length,
                    );
                    return;
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setCommandDismissed(true);
                    return;
                  }
                  if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                    event.preventDefault();
                    applyEntry(paletteMatches[activeEntry]);
                    return;
                  }
                }
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  if (hasInput) void submit();
                }
              }}
            />
          </div>

          {/* Bottom row: attachment button + mode badge + send button */}
          <div className="composer-bottom-row">
            <button
              type="button"
              className="composer-attachment"
              aria-label="上传附件"
              title="添加文件，每个最多 32 MB"
              disabled={uploading || busy}
              onClick={() => fileInput.current?.click()}
            >
              {uploading ? <LoaderCircle size={18} className="spin" /> : <Plus size={20} />}
            </button>
            <input
              type="file"
              ref={fileInput}
              className="sr-only"
              multiple
              tabIndex={-1}
              aria-label="选择研究附件"
              onChange={(e) => void upload(e.target.files)}
            />
            <button
              type="button"
              role="switch"
              aria-label="科研流程"
              aria-checked={researchEnabled}
              className={`mode-toggle research-switch${researchEnabled ? ' active' : ''}`}
              disabled={switching || busy || modeSaving || !connected || status === 'stopping'}
              title={researchEnabled ? '关闭科研流程，改用普通对话' : '开启科研流程'}
              onClick={async () => {
                setSwitching(true);
                try {
                  await onResearchChange(!researchEnabled);
                } catch {
                  /* App reports the error; the confirmed mode stays selected. */
                } finally {
                  setSwitching(false);
                }
              }}
            >
              科研流程：{researchEnabled ? '开' : '关'}
            </button>
            {researchEnabled && (
              <button
                type="button"
                disabled={switching || modeSaving || !connected}
                aria-pressed={autoMode}
                className={`mode-toggle${autoMode ? ' active' : ''}`}
                aria-label={autoMode ? '当前为自动运行模式' : '当前为阶段审批模式'}
                title={autoMode ? '自动运行' : '阶段审批'}
                onClick={() => void toggleMode()}
              >
                {modeSaving ? (
                  <LoaderCircle size={18} className="spin" />
                ) : autoMode ? (
                  <ShieldCheck size={18} />
                ) : (
                  <Shield size={18} />
                )}
              </button>
            )}
            <button
              type="button"
              className="mode-toggle"
              aria-label="浏览能力卡片"
              title="浏览专家、技能与工具"
              disabled={busy || uploading || !connected}
              onClick={() => onLibraryChange(true)}
            >
              <LayoutGrid size={18} />
            </button>
            <div className="composer-spacer" />
            <Button
              type="submit"
              className="send-button"
              aria-label={sendLabel}
              title={sendLabel}
              disabled={
                switching ||
                busy ||
                uploading ||
                !connected ||
                status === 'stopping' ||
                (!hasInput && !stopMode)
              }
            >
              {busy || status === 'stopping' ? (
                <LoaderCircle size={17} className="spin" />
              ) : stopMode ? (
                plainStop ? (
                  <Square size={14} fill="currentColor" />
                ) : (
                  <Pause size={14} fill="currentColor" />
                )
              ) : (
                <svg width="20" height="22" viewBox="0 0 20 22" fill="none" aria-hidden="true">
                  <path
                    d="M10 20V4M10 4L4 10M10 4L16 10"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </Button>
          </div>
        </div>
      </form>
      {!connected && (
        <div className="composer-caption">
          <span className="connection-dot" data-connected={false} />
          正在恢复会话连接…
        </div>
      )}
    </div>
  );
}
