import { createPortal } from 'react-dom';
import { Button } from './ui/Button';
import { FileIcon } from './FileIcon';
import { api } from '../api';
import { upgradeSingleToolDraft, type Capability, type CapabilityCatalog } from '../lib/capabilities';
import { CapabilityIcon, CapabilityLibrary } from './CapabilityLibrary';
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
import type { Attachment, CapabilitySelection, MessageQuote, RunStatus } from '../../shared/types';

function CapabilityChips({
  entries,
  location,
  disabled,
  onRemove,
  containerRef,
}: {
  entries: Capability[];
  location: 'inline' | 'bottom';
  disabled: boolean;
  onRemove: (key: string) => void;
  containerRef?: React.Ref<HTMLDivElement>;
}) {
  if (!entries.length) return null;
  const label = location === 'inline' ? '正文开头' : '底部';
  return (
    <div
      ref={containerRef}
      className={`capability-chips ${location}-capabilities`}
      role="group"
      aria-label={`${label}已选工具`}
    >
      {entries.map((entry) => (
        <span className="composer-capability" key={entry.key} title={entry.name}>
          <button
            type="button"
            className="capability-remove"
            aria-label={`移除${label}标签：${entry.name}`}
            disabled={disabled}
            onClick={() => onRemove(entry.key)}
            title={`移除 ${entry.name}`}
          >
            <CapabilityIcon entry={entry} size={15} />
            <X className="capability-cross" size={15} aria-hidden="true" />
          </button>
          <span>{entry.name}</span>
        </span>
      ))}
    </div>
  );
}

const emptySelection: CapabilitySelection = { selected: [], removed: [] };

export function Composer({
  catalog,
  libraryTarget,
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
  catalog: CapabilityCatalog;
  libraryTarget: HTMLDivElement | null;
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
    selection?: CapabilitySelection,
  ) => Promise<void>;
  /** Sends a slash command (for example `/tools`) instead of a chat message. */
  onCommand?: (command: string) => Promise<void>;
  onStop: () => Promise<void>;
  onUpload: (files: File[]) => Promise<Attachment[]>;
  reportError: (message: string) => void;
  onPreviewFile?: (path: string, name: string) => void;
}) {
  // Keep the one draft locally while switching history or refreshing.
  const [savedDraft] = useState<{
    text: string;
    files: Attachment[];
    capabilityKey?: string; // Drafts saved by the single-selection composer.
    selection?: CapabilitySelection;
  }>(() => {
    if (draft) {
      try {
        const saved = JSON.parse(localStorage.getItem(`gewu-draft-${sessionId}`) || 'null');
        if (saved) return saved;
      } catch {}
    }
    return { text: '', files: initialFiles };
  });
  const [text, setText] = useState(() =>
    savedDraft.capabilityKey
      ? upgradeSingleToolDraft(savedDraft.text, savedDraft.capabilityKey)
      : savedDraft.text,
  );
  const [files, setFiles] = useState<Attachment[]>(savedDraft.files);
  const [commandIndex, setCommandIndex] = useState(0);
  const [commandDismissed, setCommandDismissed] = useState(false);
  const { entries, byKey } = catalog;
  const [selection, setSelection] = useState<CapabilitySelection>(
    savedDraft.selection ??
      (savedDraft.capabilityKey
        ? { selected: [savedDraft.capabilityKey], removed: [] }
        : emptySelection),
  );
  const selected = useMemo(
    () => selection.selected.flatMap((key) => byKey.get(key) ?? []),
    [selection, byKey],
  );
  useEffect(() => {
    if (!draft) {
      try {
        localStorage.removeItem(`gewu-draft-${sessionId}`);
      } catch {}
      return;
    }
    try {
      localStorage.setItem(`gewu-draft-${sessionId}`, JSON.stringify({ text, files, selection }));
    } catch {}
  }, [draft, sessionId, text, files, selection]);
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
  const inlineCard = useRef<HTMLDivElement>(null);
  const revealEditedEnd = useRef(false);
  const wasBrowsing = useRef(false);
  useLayoutEffect(() => {
    if (libraryTarget) libraryTarget.focus();
    else if (wasBrowsing.current) input.current?.focus({ preventScroll: true });
    wasBrowsing.current = !!libraryTarget;
  }, [libraryTarget]);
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
    const chips = inlineCard.current;
    const scroller = chips?.parentElement ?? field;
    const scrollTop = scroller.scrollTop;
    // A first-line indent can only make room for one row of chips.
    const fitsInline =
      chips &&
      chips.offsetWidth <= field.clientWidth * 0.7 &&
      chips.offsetHeight <= parseFloat(getComputedStyle(field).lineHeight);
    chips?.classList.toggle('fits-inline', Boolean(fitsInline));
    field.style.textIndent = fitsInline ? `${chips.offsetWidth + 7}px` : '';
    field.style.height = '0px';
    if (field.value) field.style.height = `${field.scrollHeight}px`;
    // New templates start at the top; typing or pasting at the end follows the caret.
    scroller.scrollTop =
      revealEditedEnd.current && inlineCard.current ? scroller.scrollHeight : scrollTop;
    revealEditedEnd.current = false;
  }, []);
  useLayoutEffect(resizeInput, [text, selected, libraryTarget, resizeInput]);
  useLayoutEffect(() => {
    if (selected.length && !libraryTarget) inlineCard.current?.parentElement?.scrollTo(0, 0);
  }, [selected, libraryTarget]);
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    const card = inlineCard.current;
    let width = field.clientWidth;
    let cardWidth = card?.offsetWidth;
    let cardHeight = card?.offsetHeight;
    const observer = new ResizeObserver(() => {
      if (
        width === field.clientWidth &&
        cardWidth === card?.offsetWidth &&
        cardHeight === card?.offsetHeight
      )
        return;
      cardWidth = card?.offsetWidth;
      cardHeight = card?.offsetHeight;
      width = field.clientWidth;
      resizeInput();
    });
    observer.observe(field);
    if (card) observer.observe(card);
    return () => observer.disconnect();
  }, [resizeInput, selected]);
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
  // A slash on a fresh line can add another tool without replacing the preceding draft.
  const slash = /(?:^|\n)\/([^\s/]*)$/.exec(text);
  const paletteQuery = slash ? slash[1].toLowerCase() : null;
  const paletteMatches =
    paletteQuery === null ? [] : entries.filter((entry) => entry.search.includes(paletteQuery));
  const paletteOpen = paletteQuery !== null && !commandDismissed && paletteMatches.length > 0;
  const activeEntry = Math.min(commandIndex, Math.max(0, paletteMatches.length - 1));

  function applyEntries(picks: Capability[], fromLibrary = false) {
    const unavailable = picks.find((entry) => !entry.available);
    if (unavailable) {
      reportError(`${unavailable.name} 当前不可用：${unavailable.reason ?? '未安装或缺少运行时'}`);
      return;
    }
    const additions = picks.filter((entry) => !selection.selected.includes(entry.key));
    const keys = additions.map((entry) => entry.key);
    const draft = !fromLibrary && slash ? text.slice(0, slash.index) : text;
    const prompts = (draft ? additions : picks)
      .filter(
        (entry) =>
          !draft || (!selection.removed.includes(entry.key) && !draft.includes(entry.prompt)),
      )
      .map((entry) => entry.prompt);
    // Reattaching a chip must not reinsert a template into an edited draft.
    setText(
      (selection.selected.length || selection.removed.length
        ? [draft, ...prompts]
        : [...prompts, draft]
      )
        .filter(Boolean)
        .join('\n\n'),
    );
    setSelection({
      selected: [...selection.selected, ...keys],
      removed: selection.removed.filter((key) => !keys.includes(key)),
    });
    if (fromLibrary) onLibraryChange(false);
    setCommandDismissed(true);
    setCommandIndex(0);
    if (!fromLibrary) input.current?.focus({ preventScroll: true });
  }

  function removeCapability(key: string) {
    setSelection((current) => ({
      selected: current.selected.filter((value) => value !== key),
      removed: [...current.removed, key],
    }));
    input.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (suggestion) {
      setSelection(emptySelection);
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
        (researchEnabled || /^\/tools(?:\s|$)/i.test(trimmed)) &&
        trimmed.startsWith('/') &&
        trimmed.length > 1 &&
        !files.length &&
        !hasQuote &&
        !hasQuotes;
      if (stopMode) await onStop();
      else if (isCommand && onCommand) {
        await onCommand(trimmed);
        setSelection(emptySelection);
        setText('');
        setCommandDismissed(false);
      } else if (hasInput) {
        await onSend(
          trimmed,
          files,
          quote,
          quotes,
          selection.selected.length || selection.removed.length ? selection : undefined,
        );
        setSelection(emptySelection);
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
      {/* Keep the draft and slash menu in this composer while the catalog fills the workspace. */}
      {libraryTarget &&
        createPortal(
          <CapabilityLibrary
            catalog={catalog}
            selected={selection.selected}
            onPick={(picks) => applyEntries(picks, true)}
            locked={busy || uploading || !connected}
          />,
          libraryTarget,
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
                  {(index === 0 || paletteMatches[index - 1].kind !== entry.kind) && (
                    <div className="composer-command-section">
                      {entry.kind === 'skill' ? '技能' : '工具'}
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
                      applyEntries([entry]);
                    }}
                  >
                    <span className="composer-command-usage">{entry.name}</span>
                    <span className="composer-command-hint">
                      {entry.kind === 'skill'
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
            <CapabilityChips
              location="inline"
              containerRef={inlineCard}
              entries={selected}
              disabled={busy || uploading}
              onRemove={removeCapability}
            />
            <textarea
              ref={input}
              className="composer-input"
              value={text}
              rows={1}
              onChange={(event) => {
                const next = event.target.value;
                revealEditedEnd.current =
                  selected.length > 0 && event.target.selectionStart === next.length;
                setText(next);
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
                    applyEntries([paletteMatches[activeEntry]]);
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
            <CapabilityChips
              location="bottom"
              entries={selected}
              disabled={busy || uploading}
              onRemove={removeCapability}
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
              title="按科研方向和工具类型浏览"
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
