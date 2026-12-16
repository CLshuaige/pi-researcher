import { Notification } from './components/ui/Notification';
import { readableError } from '../shared/errors';
import { applyTheme } from './lib/theme';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  FileBox,
  GitBranch,
  PanelLeftOpen,
  Pencil,
  Settings2,
  Check,
  X,
  LoaderCircle,
} from 'lucide-react';
import { API_BASE, api } from './api';
import { Sidebar } from './components/Sidebar';
import { Conversation } from './components/Conversation';
import { Workflow } from './components/Workflow';
import { flatten } from './components/FileTree';
import { Artifacts } from './components/Artifacts';
import { SettingsPanel } from './components/SettingsPanel';
import { PreviewPanel, type PreviewTab } from './components/PreviewPanel';
import { ResearchControls } from './components/ResearchControls';
import { GlobalSettingsPanel } from './components/GlobalSettingsPanel';
import { Logo } from './components/Logo';
import type {
  PresentationState,
  ResearchSession,
  SessionSummary,
  ModelOption,
  Workflow as WorkflowState,
  WorkflowVersion,
} from '../shared/types';
import { isResearchRunning } from '../shared/research';

function fileVersion(workflow: WorkflowState, path: string) {
  for (const node of workflow.nodes) {
    const version = node.versions?.find((version) => version.evidence.includes(path));
    if (version) return { node, version };
  }
}
function versionFile(version: WorkflowVersion, path: string) {
  if (version.evidence.includes(path)) return path;
  const stem = (file: string) => (file.split('/').pop() || file).replace(/_v\d+(?=\.)/i, '');
  const matches = version.evidence.filter((file) => stem(file) === stem(path));
  return matches.length === 1 ? matches[0] : undefined;
}

function workspaceFileReference(
  path: string,
  { workspacePath, workspaceDir }: Pick<ResearchSession, 'workspacePath' | 'workspaceDir'>,
) {
  if (workspacePath && path.startsWith(workspacePath + '/'))
    path = path.slice(workspacePath.length + 1);
  if (path.startsWith('/') && workspaceDir) {
    const marker = `/workspace/${workspaceDir}/`;
    const index = path.indexOf(marker);
    if (index >= 0) path = path.slice(index + marker.length);
  }
  return path.replace(/^(?:\.\/)+/, '');
}

function previewFileTarget(
  workflow: WorkflowState,
  path: string,
  followLatest: boolean,
  hasFile: (path: string) => boolean,
) {
  const binding = fileVersion(workflow, path);
  let version = binding?.version;
  const current = binding?.node.versions?.find(
    (item) => item.id === (binding.node.currentVersionId || binding.node.id),
  );
  if (followLatest && current && current.id !== version?.id) {
    const latestPath = versionFile(current, path);
    if (latestPath && (hasFile(latestPath) || !hasFile(path))) {
      path = latestPath;
      version = current;
    } else followLatest = false;
  }
  return {
    path,
    moduleId: binding?.node.id,
    versionId: version?.id,
    followLatest: !!binding && followLatest,
  };
}

async function previewContent(sessionId: string, path: string, updatedAt?: number) {
  const resolved = await api.resolveFile(sessionId, path);
  return {
    path: resolved.path,
    title: resolved.name,
    updatedAt,
    loading: false,
    ...(/\.(png|jpe?g|gif|webp|pdf)$/i.test(resolved.name)
      ? {
          url: `${API_BASE}/sessions/${sessionId}/files/preview?path=${encodeURIComponent(resolved.path)}&v=${updatedAt ?? 0}`,
          content: undefined,
        }
      : { content: (await api.preview(sessionId, resolved.path)).text, url: undefined }),
  };
}

export default function App() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const viewer = useRef(crypto.randomUUID());
  const [presentation, setPresentation] = useState<PresentationState>();
  const [session, setSession] = useState<ResearchSession>();
  const files = useMemo(
    () => new Map(flatten(session?.artifacts ?? []).map((file) => [file.path, file])),
    [session?.artifacts],
  );
  const hasFile = (path: string) => files.has(path);
  const [loggedOut, setLoggedOut] = useState(false);
  const [error, setError] = useState('');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryTarget, setLibraryTarget] = useState<HTMLDivElement | null>(null);
  const [sidebar, setSidebar] = useState(() => window.innerWidth > 860);
  const [flowOpen, setShowFlow] = useState(false);
  const [showArtifacts, setShowArtifacts] = useState(false);
  const [showGlobalSettings, setShowGlobalSettings] = useState(false);
  const [globalSettingsTab, setGlobalSettingsTab] = useState<'profile' | 'general' | 'apikey'>(
    'profile',
  );
  const [profile, setProfile] = useState({ name: '研究者', avatar: '' });
  const [flowRatio, setFlowRatio] = useState(0.52);
  const [showSettings, setShowSettings] = useState(false);
  const [inspectorView, setInspectorView] = useState<'research' | 'preview'>('research');
  const [previewTabs, setPreviewTabs] = useState<PreviewTab[]>([]);
  const [activePreviewId, setActivePreviewId] = useState<string>();
  const [connected, setConnected] = useState(false);
  const [activeId, setActiveId] = useState<string>();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [messageJump, setMessageJump] = useState<{
    sessionId: string;
    messageId: string;
    sequence: number;
  }>();
  const [models, setModels] = useState<ModelOption[]>([]);
  useEffect(() => {
    api
      .userSettings()
      .then((settings) => {
        setProfile(settings.profile);
        applyTheme(settings.general.theme);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const change = () => {
      if (document.documentElement.dataset.themePreference === 'system') applyTheme('system');
    };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const active = useRef(activeId);
  active.current = activeId;
  const version = useRef(-1);
  // Auto-collapse inspector when session is empty (blank page), expand when it has content
  const researchEnabled = session?.id === activeId && !!session?.researchEnabled;
  const showFlow = researchEnabled && flowOpen;
  const isEmptySession = session?.messages.length === 0;
  const hasPreviewTabs = previewTabs.length > 0 && inspectorView === 'preview';
  const inspectorVisible = !libraryOpen && (showFlow || showArtifacts || hasPreviewTabs);
  const hasArtifacts = (session?.artifacts?.length ?? 0) > 0;
  useEffect(() => {
    if (!researchEnabled) {
      setShowFlow(false);
    } else if (isEmptySession && !hasPreviewTabs && !hasArtifacts) {
      setShowFlow(false);
      setShowArtifacts(false);
    } else if (window.innerWidth > 700) {
      setShowFlow(true);
      setShowArtifacts(false);
    }
  }, [activeId, isEmptySession, researchEnabled]);
  // Resizable panel widths
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const [sidebarW, setSidebarW] = useState(256);
  const [inspectorW, setInspectorW] = useState(() =>
    window.innerWidth > 1200
      ? Math.min(760, Math.round(window.innerWidth * 0.45))
      : Math.min(420, Math.max(330, Math.round(window.innerWidth * 0.36))),
  );
  const visibleInspectorW = Math.min(
    inspectorW,
    Math.max(300, Math.min(viewportWidth * 0.65, viewportWidth - (sidebar ? sidebarW : 0) - 400)),
  );
  const dragState = useRef<{
    panel: 'sidebar' | 'inspector' | 'flow';
    startX: number;
    startW: number;
  } | null>(null);
  const onDragStart = (panel: 'sidebar' | 'inspector' | 'flow') => (e: React.PointerEvent) => {
    dragState.current = {
      panel,
      startX: panel === 'flow' ? e.clientY : e.clientX,
      startW: panel === 'flow' ? flowRatio : panel === 'sidebar' ? sidebarW : visibleInspectorW,
    };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDragMove = (e: React.PointerEvent) => {
    const d = dragState.current;
    if (!d) return;
    const delta = (d.panel === 'flow' ? e.clientY : e.clientX) - d.startX;
    if (d.panel === 'flow') {
      const height = document.querySelector('.inspector')?.getBoundingClientRect().height || 600;
      setFlowRatio(Math.min(0.8, Math.max(0.2, d.startW + delta / height)));
      return;
    }
    if (d.panel === 'sidebar') setSidebarW(Math.min(480, Math.max(200, d.startW + delta)));
    else setInspectorW(Math.min(window.innerWidth * 0.65, Math.max(300, d.startW - delta)));
  };
  const onDragEnd = () => {
    dragState.current = null;
  };
  const reportError = useCallback((text: string) => {
    setError(readableError(text));
    // Auto-dismiss after 4 seconds
    setTimeout(() => setError(''), 4000);
  }, []);
  const resolvingTabs = useRef(new Set<string>());
  useEffect(() => {
    if (!session) return;
    for (const tab of previewTabs) {
      if (!tab.path || resolvingTabs.current.has(tab.id)) continue;
      const node = session.workflow.nodes.find((node) => node.id === tab.moduleId);
      const current = node?.versions?.find(
        (version) => version.id === (node.currentVersionId || node.id),
      );
      const changedVersion = !!(tab.followLatest && current && current.id !== tab.versionId);
      const file = files.get(tab.path);
      if (!changedVersion && file && file.updatedAt === tab.updatedAt) continue;
      const path = changedVersion ? versionFile(current!, tab.path) : tab.path;
      if (!path) {
        setPreviewTabs((old) =>
          old.map((item) =>
            item.id === tab.id ? { ...item, followLatest: false, loading: false } : item,
          ),
        );
        reportError('新版本没有该文件的唯一对应产物，已保留原版本预览。');
        continue;
      }
      const sessionId = session.id;
      setPreviewTabs((old) =>
        old.map((item) => (item.id === tab.id ? { ...item, loading: true } : item)),
      );
      resolvingTabs.current.add(tab.id);
      void previewContent(sessionId, path, files.get(path)?.updatedAt)
        .then((content) => {
          if (active.current !== sessionId) return;
          setPreviewTabs((old) =>
            old.map((item) =>
              item.id === tab.id
                ? { ...item, ...content, ...(changedVersion ? { versionId: current!.id } : {}) }
                : item,
            ),
          );
        })
        .catch((error) => {
          if (active.current !== sessionId) return;
          setPreviewTabs((old) =>
            !file && !changedVersion
              ? old.filter((item) => item.id !== tab.id)
              : old.map((item) =>
                  item.id === tab.id ? { ...item, followLatest: false, loading: false } : item,
                ),
          );
          reportError(error.message);
        })
        .finally(() => resolvingTabs.current.delete(tab.id));
    }
  }, [session?.id, session?.artifacts, session?.workflow, reportError]);
  const accept = useCallback((s: ResearchSession) => {
    if (s.id !== active.current || s.revision < version.current) return;
    version.current = s.revision;
    setSession(s);
    setSessions((old) => {
      if (s.phase !== 'started' && s.mode !== 'demo') return old.filter((x) => x.id !== s.id);
      const summary: SessionSummary = {
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        mode: s.mode,
        status: s.status,
      };
      return [summary, ...old.filter((x) => x.id !== s.id)].sort(
        (a, b) => b.updatedAt - a.updatedAt,
      );
    });
  }, []);
  function changeLibrary(open: boolean) {
    setLibraryOpen(open);
    if (window.innerWidth <= 860) setSidebar(false);
  }
  function select(id: string) {
    changeLibrary(false);
    if (active.current === id) return;
    setMessageJump(undefined);
    setPreviewTabs([]);
    setActivePreviewId(undefined);
    setShowSettings(false);
    setError('');
    setRenaming(false);
    version.current = -1;
    active.current = id;
    setActiveId(id);
    setConnected(false);
    try {
      localStorage.setItem('gewu-active-session', id);
      window.history.replaceState(null, '', `/c/${id}`);
    } catch {}
  }
  // Restore session from URL path on initial load
  useEffect(() => {
    const match = window.location.pathname.match(/^\/c\/(.+)$/);
    if (match?.[1] && !active.current) {
      try {
        localStorage.setItem('gewu-active-session', match[1]);
      } catch {}
      select(match[1]);
    }
  }, []);
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.sessions(), api.create()])
      .then(([list, draft]) => {
        if (cancelled) return;
        setSessions(list);
        let stored: string | null = null;
        try {
          stored = localStorage.getItem('gewu-active-session');
        } catch {}
        const id = stored && list.some((s) => s.id === stored) ? stored : draft.id;
        select(id);
      })
      .catch((error) => !cancelled && reportError(error.message))
      .finally(() => !cancelled && setLoading(false));
    // Load available models
    api
      .health()
      .then((health) => {
        if (!cancelled && health.models) setModels(health.models);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reportError]);
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    version.current = -1;
    setSession(undefined);
    setPresentation(undefined);
    api
      .presentation(activeId)
      .then((state) => {
        if (!cancelled) setPresentation(state);
      })
      .catch(() => {});
    api
      .session(activeId)
      .then((s) => {
        if (!cancelled) accept(s);
      })
      .catch((error) => {
        if (!cancelled) reportError(error.message);
      });
    const source = new EventSource(`${API_BASE}/sessions/${activeId}/events?viewer=${viewer.current}`);
    source.addEventListener('snapshot', (event) => {
      if (!cancelled) {
        try {
          accept(JSON.parse((event as MessageEvent).data));
          setConnected(true);
        } catch {
          reportError('会话数据暂时不可用');
        }
      }
    });
    source.addEventListener('presentation', (event) => {
      if (!cancelled) {
        try {
          setPresentation(JSON.parse((event as MessageEvent).data));
        } catch {}
      }
    });
    source.onopen = () => !cancelled && setConnected(true);
    source.onerror = () => !cancelled && setConnected(false);
    return () => {
      cancelled = true;
      source.close();
    };
  }, [activeId, accept, reportError]);
  useEffect(() => {
    if (!activeId) return;
    const update = () => {
      void api
        .presentationVisible(
          activeId,
          connected &&
            showFlow &&
            !libraryOpen &&
            !hasPreviewTabs &&
            document.visibilityState === 'visible',
          viewer.current,
        )
        .catch(() => {});
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      void api.presentationVisible(activeId, false, viewer.current).catch(() => {});
    };
  }, [activeId, showFlow, libraryOpen, hasPreviewTabs, connected]);
  function resolveToolFile(reference: string) {
    if (!session) return;
    let path = workspaceFileReference(reference, session);
    if (!path || path.split('/').some((part) => !part || part.startsWith('.'))) return;
    let target = previewFileTarget(session.workflow, path, true, hasFile);
    if (!target.moduleId && !files.has(path)) {
      const matches = [...files.keys()].filter((file) => file.endsWith('/' + path));
      if (matches.length !== 1) return;
      path = matches[0];
      target = previewFileTarget(session.workflow, path, true, hasFile);
    }
    const file = files.get(target.path);
    if (file) return { path, name: file.name, targetPath: file.path };
  }
  async function openPreviewFile(path: string, name: string, followLatest = true) {
    if (!session) return;
    const sessionId = session.id;
    let openedTabId: string | undefined;
    path = workspaceFileReference(path, session);
    try {
      let target = previewFileTarget(session.workflow, path, followLatest, hasFile);
      if (!target.moduleId) {
        path = (await api.resolveFile(sessionId, path)).path;
        target = previewFileTarget(session.workflow, path, followLatest, hasFile);
      }
      const { path: previewPath, ...metadata } = target;
      path = previewPath;
      if (active.current !== sessionId) return;
      setInspectorView('preview');
      const existing = previewTabs.find((tab) => tab.path === path);
      const id = existing?.id || `file-${path}`;
      if (existing) {
        setPreviewTabs((old) => old.map((tab) => (tab.id === id ? { ...tab, ...metadata } : tab)));
        setActivePreviewId(id);
        return;
      }
      openedTabId = id;
      setPreviewTabs((old) => [
        ...old,
        {
          id,
          type: 'file',
          title: path.split('/').pop() || name,
          path,
          loading: true,
          ...metadata,
        },
      ]);
      setActivePreviewId(id);
      const stamp = files.get(path)?.updatedAt;
      const content = await previewContent(sessionId, path, stamp);
      if (active.current === sessionId)
        setPreviewTabs((old) => old.map((tab) => (tab.id === id ? { ...tab, ...content } : tab)));
    } catch (error) {
      if (openedTabId && active.current === sessionId)
        setPreviewTabs((old) => old.filter((tab) => tab.id !== openedTabId));
      reportError((error as Error).message);
    }
  }
  async function selectPreviewVersion(tabId: string, versionId: string) {
    if (!session) return;
    const tab = previewTabs.find((tab) => tab.id === tabId);
    const node = session.workflow.nodes.find((node) => node.id === tab?.moduleId);
    const version = node?.versions?.find(
      (version) => version.id === (versionId || node.currentVersionId || node.id),
    );
    if (!tab?.path || !version) return;
    const path = versionFile(version, tab.path);
    if (!path) {
      reportError('该版本没有此文件的唯一对应产物。');
      return;
    }
    const sessionId = session.id;
    const metadata = { followLatest: !versionId, versionId: version.id };
    if (path === tab.path) {
      setPreviewTabs((old) =>
        old.map((item) => (item.id === tabId ? { ...item, ...metadata } : item)),
      );
      return;
    }
    setPreviewTabs((old) =>
      old.map((item) => (item.id === tabId ? { ...item, loading: true } : item)),
    );
    try {
      const content = await previewContent(
        sessionId,
        path,
        flatten(session.artifacts).find((file) => file.path === path)?.updatedAt,
      );
      if (active.current === sessionId)
        setPreviewTabs((old) =>
          old.map((item) => (item.id === tabId ? { ...item, ...metadata, ...content } : item)),
        );
    } catch (error) {
      setPreviewTabs((old) =>
        old.map((item) => (item.id === tabId ? { ...item, loading: false } : item)),
      );
      reportError((error as Error).message);
    }
  }
  async function newResearch() {
    if (creating) return;
    changeLibrary(false);
    setCreating(true);
    setShowSettings(false);
    try {
      const s = await api.create();
      const pending = localStorage.getItem('gewu-pending-research-modules');
      if (pending) {
        await api.putConfig(s.id, 'research-modules', JSON.parse(pending));
        localStorage.removeItem('gewu-pending-research-modules');
      }
      if (active.current !== s.id) select(s.id);
      else accept(s);
    } catch (error) {
      reportError((error as Error).message);
    } finally {
      setCreating(false);
    }
  }
  async function handleDelete(id: string) {
    try {
      await api.delete(id);
      setSessions((old) => old.filter((s) => s.id !== id));
      if (activeId === id) {
        const remaining = sessions.filter((s) => s.id !== id && s.mode === 'pi');
        if (remaining.length) select(remaining[0].id);
        else void newResearch();
      }
    } catch (error) {
      reportError((error as Error).message);
    }
  }
  async function act(action: () => Promise<ResearchSession>) {
    try {
      const s = await action();
      accept(s);
    } catch (error) {
      reportError((error as Error).message);
      throw error;
    }
  }
  if (loggedOut)
    return (
      <div className="logout-screen">
        <Logo />
        <p>已退出工作空间</p>
        <button className="settings-btn primary" onClick={() => window.location.reload()}>
          重新进入
        </button>
      </div>
    );
  return (
    <div
      className="app-shell"
      data-view={libraryOpen ? 'library' : 'conversation'}
      data-sidebar={sidebar ? 'open' : 'closed'}
      data-inspector={inspectorVisible ? 'open' : 'closed'}
      onKeyDown={(event) => {
        if (
          libraryOpen &&
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          event.target instanceof Element &&
          event.target.closest('.library-page')
        ) changeLibrary(false);
      }}
      style={
        {
          gridTemplateColumns: `${sidebar ? sidebarW : 0}px minmax(0, 1fr) ${inspectorVisible ? visibleInspectorW : 0}px`,
        } as React.CSSProperties
      }
    >
      {sidebar && (
        <button className="sidebar-scrim" aria-label="收起侧栏" onClick={() => setSidebar(false)} />
      )}
      <Sidebar
        sessions={sessions}
        activeId={activeId}
        onSelect={select}
        onNew={() => void newResearch()}
        creating={creating}
        libraryDisabled={!session || creating || !connected}
        libraryOpen={libraryOpen}
        onOpenLibrary={() => changeLibrary(true)}
        onCollapse={() => setSidebar(false)}
        onRename={(id, title) => void act(() => api.rename(id, title))}
        onDelete={(id) => void handleDelete(id)}
        profile={profile}
        onOpenSettings={() => {
          setGlobalSettingsTab('profile');
          setShowGlobalSettings(true);
        }}
        onLogout={() => {
          localStorage.removeItem('gewu-active-session');
          setActiveId(undefined);
          setSession(undefined);
          setLoggedOut(true);
        }}
      />
      {sidebar && (
        <div
          className="panel-resizer"
          style={{ left: sidebarW - 4 }}
          onPointerDown={onDragStart('sidebar')}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          role="separator"
          aria-label="调整侧边栏宽度"
          aria-orientation="vertical"
        />
      )}
      {libraryOpen && (
        <main className="library-page" aria-label="SciToolWorld">
          <header className="topbar">
            <div className="topbar-title">
              {!sidebar && (
                <button
                  className="icon-button sidebar-reopen"
                  aria-label="展开会话边栏"
                  onClick={() => setSidebar(true)}
                >
                  <PanelLeftOpen size={20} />
                </button>
              )}
              <h1>SciToolWorld</h1>
            </div>
            <button className="toolbar-button" onClick={() => changeLibrary(false)}>
              <ArrowLeft size={16} /> 返回对话
            </button>
          </header>
          <div className="library-content" ref={setLibraryTarget} tabIndex={-1} />
        </main>
      )}
      <header className="topbar">
        <div className="topbar-title">
          {!sidebar && (
            <button
              className="icon-button sidebar-reopen"
              aria-label="展开会话边栏"
              title="展开会话边栏"
              onClick={() => setSidebar(true)}
            >
              <PanelLeftOpen size={20} />
            </button>
          )}
          {renaming ? (
            <form
              className="title-edit"
              onSubmit={async (e) => {
                e.preventDefault();
                if (session && title.trim()) {
                  try {
                    await act(() => api.rename(session.id, title.trim()));
                    setRenaming(false);
                  } catch {}
                }
              }}
            >
              <input
                aria-label="研究标题"
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setRenaming(false)}
              />
              <button className="icon-button" aria-label="保存标题">
                <Check size={15} />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="取消修改标题"
                onClick={() => setRenaming(false)}
              >
                <X size={15} />
              </button>
            </form>
          ) : (
            <>
              <h1>{session?.title || '格悟科研工作空间'}</h1>
              {session && session.messages.length > 0 && session.title !== '新研究' && (
                <button
                  className="icon-button title-pencil"
                  aria-label="修改研究标题"
                  onClick={() => {
                    setTitle(session.title);
                    setRenaming(true);
                  }}
                >
                  <Pencil size={14} />
                </button>
              )}
            </>
          )}
          {session?.mode === 'demo' && <span className="mode-badge">交互演示</span>}
        </div>
        <div className="topbar-actions">
          {session && (session.messages.length > 0 || hasArtifacts || hasPreviewTabs) && (
            <>
              {researchEnabled && <button
                className={`toolbar-button${showFlow ? ' active' : ''}`}
                aria-pressed={showFlow}
                onClick={() => {
                  setInspectorView('research');
                  setShowFlow(hasPreviewTabs ? true : !showFlow);
                }}
              >
                <GitBranch size={16} />
                <span>研究节点</span>
              </button>}
              <button
                className={`toolbar-button${showArtifacts ? ' active' : ''}`}
                aria-pressed={showArtifacts}
                onClick={() => {
                  setInspectorView('research');
                  setShowArtifacts(hasPreviewTabs ? true : !showArtifacts);
                }}
              >
                <FileBox size={16} />
                <span>研究产物</span>
              </button>
              {researchEnabled && session.mode === 'pi' && <ResearchControls session={session} />}
            </>
          )}
          <button
            className={`toolbar-button${showSettings ? ' active' : ''}`}
            aria-pressed={showSettings}
            disabled={creating}
            onClick={() => setShowSettings(!showSettings)}
          >
            <Settings2 size={16} />
            <span>参数配置</span>
          </button>
          {/* Placeholder: the overflow menu has no features yet, so it stays hidden. */}
        </div>
      </header>
      {session && !creating ? (
        <Conversation
          key={session.id}
          session={session}
          libraryTarget={libraryTarget}
          onLibraryChange={changeLibrary}
          messageJump={messageJump?.sessionId === session.id ? messageJump : undefined}
          connected={connected && !creating}
          onResearchChange={(enabled) => act(() => api.setResearchEnabled(session.id, enabled))}
          onSend={(text, files, quote, quotes, selection) =>
            act(() => api.send(session.id, text, files, quote, quotes, session.researchEnabled, selection))
          }
          onCommand={(command) => act(() => api.slash(session.id, command))}
          onStop={() => act(() => api.stop(session.id))}
          onUpload={(files) => api.upload(session.id, files)}
          onEdit={(id, text) => act(() => api.edit(session.id, id, text, session.researchEnabled))}
          onRetry={(id) => act(() => api.retry(session.id, id, session.researchEnabled)).catch(() => {})}
          onAnswer={(id, value) => api.answer(session.id, id, value).then(() => {})}
          onPreviewFile={openPreviewFile}
          resolveToolFile={resolveToolFile}
          reportError={reportError}
        />
      ) : (
        <main className="conversation loading-screen">
          <Logo />
          {loading || activeId ? (
            <>
              <LoaderCircle size={18} className="spin" />
              <p>正在打开研究工作空间…</p>
            </>
          ) : (
            <>
              <p>暂时无法连接格悟服务</p>
              <button onClick={() => location.reload()}>重新连接</button>
            </>
          )}
        </main>
      )}
      <aside
        className="inspector"
        data-only-flow={showFlow && !showArtifacts && !hasPreviewTabs}
        data-only-artifacts={showArtifacts && !showFlow && !hasPreviewTabs}
        data-panel-layout={
          hasPreviewTabs ? 'preview' : showFlow && showArtifacts ? 'split' : 'single'
        }
        style={
          {
            '--flow-fraction': `${flowRatio}fr`,
            '--artifact-fraction': `${1 - flowRatio}fr`,
          } as React.CSSProperties
        }
        aria-label="研究信息"
      >
        {(showFlow || showArtifacts || hasPreviewTabs) && (
          <div
            className="panel-resizer right"
            onPointerDown={onDragStart('inspector')}
            onPointerMove={onDragMove}
            onPointerUp={onDragEnd}
            role="separator"
            aria-label="调整信息面板宽度"
            aria-orientation="vertical"
          />
        )}
        {hasPreviewTabs ? (
          <PreviewPanel
            workflow={session?.workflow}
            onVersionChange={selectPreviewVersion}
            sessionId={session?.id}
            reportError={reportError}
            onSaved={(path, text) =>
              setPreviewTabs((old) =>
                old.map((tab) => (tab.path === path ? { ...tab, content: text } : tab)),
              )
            }
            tabs={previewTabs}
            activeTabId={activePreviewId}
            onTabChange={(id) => setActivePreviewId(id)}
            onClose={(id) => {
              const updated = previewTabs.filter((t) => t.id !== id);
              setPreviewTabs(updated);
              if (activePreviewId === id) {
                setActivePreviewId(updated[updated.length - 1]?.id);
              }
            }}
            onCloseAll={() => {
              setPreviewTabs([]);
              setActivePreviewId(undefined);
            }}
          />
        ) : (
          session && (
            <>
              {showFlow && (
                <Workflow
                  key={`workflow-${session.id}`}
                  sessionId={session.id}
                  presentation={presentation}
                  onPresentationRetry={(stage) =>
                    api
                      .presentationRetry(session.id, stage)
                      .then(setPresentation)
                      .catch((e) => reportError(e.message))
                  }
                  running={isResearchRunning(session)}
                  artifacts={session.artifacts}
                  onPreviewFile={openPreviewFile}
                  workflow={session.workflow}
                  messages={session.messages}
                  onNavigateToMessage={(messageId) =>
                    setMessageJump((previous) => ({
                      sessionId: session.id,
                      messageId,
                      sequence: (previous?.sequence ?? 0) + 1,
                    }))
                  }
                  onClose={() => setShowFlow(false)}
                />
              )}
              {showFlow && showArtifacts && (
                <div
                  className="panel-resizer horizontal"
                  role="separator"
                  aria-label="调整研究节点与产物高度"
                  aria-orientation="horizontal"
                  onPointerDown={onDragStart('flow')}
                  onPointerMove={onDragMove}
                  onPointerUp={onDragEnd}
                />
              )}
              {showArtifacts && (
                <Artifacts
                  key={session.id}
                  sessionId={session.id}
                  workspaceDir={session.workspaceDir}
                  artifacts={session.artifacts}
                  onPreviewFile={openPreviewFile}
                  onClose={() => setShowArtifacts(false)}
                />
              )}
            </>
          )
        )}
      </aside>
      {showGlobalSettings && (
        <GlobalSettingsPanel
          initialTab={globalSettingsTab}
          onClose={() => setShowGlobalSettings(false)}
          reportError={reportError}
          onProfileChange={setProfile}
        />
      )}
      {showSettings && (
        <SettingsPanel
          key={session?.id || 'new'}
          sessionId={session?.id}
          templates={session?.artifacts.find((artifact) => artifact.path === 'templates')?.children}
          onClose={() => setShowSettings(false)}
          reportError={reportError}
          models={models}
          currentModel={session?.model}
          thinkingLevel={session?.thinkingLevel}
          onModelChange={async (model) => {
            if (session) accept(await api.setModel(session.id, model));
          }}
          onThinkingLevelChange={async (level) => {
            if (session) accept(await api.setThinkingLevel(session.id, level));
          }}
        />
      )}
      <Notification message={error} onClose={() => setError('')} />
    </div>
  );
}
