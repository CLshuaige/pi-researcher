import type { CatalogMetadata, Taxonomy } from '../../package/extensions/catalog/taxonomy';

export interface UserSettings {
  profile: { name: string; avatar: string };
  general: { theme: 'light' | 'dark' | 'system' };
  providers: { id: string; name: string; configured: boolean }[];
}
/** Tool or skill entry from the catalog endpoints. */
export interface CatalogEntry extends CatalogMetadata {
  scope?: string;
  available: boolean;
  reason?: string;
}
export interface CatalogPage {
  items: CatalogEntry[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  tags: { name: string; count: number }[];
  categories: { name: string; count: number }[];
}
/** Entry returned by GET /studioapi/additions: only skills/tools added on this branch. */
export interface AdditionEntry extends CatalogEntry {
  kind: 'tool' | 'skill';
}
export interface AdditionPage {
  taxonomy: Taxonomy;
  items: AdditionEntry[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  tags: { name: string; count: number }[];
  categories: { name: string; count: number }[];
  kinds: { name: string; count: number }[];
}
import type {
  PresentationState,
  ResearchExamples,
  PresentationSource,
  Attachment,
  CapabilitySelection,
  ConfigKey,
  ConfigResponse,
  Health,
  MessageQuote,
  ModelOption,
  ResearchSession,
  SessionSummary,
  SingleConfigResponse,
  ThinkingLevel,
} from '../shared/types';
/** 接口前缀，与服务端 web/server/portal-auth.ts 的 API_PREFIX 一致。 */
export const API_BASE = '/studioapi';
export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(API_BASE + path, {
    ...options,
    headers: {
      ...(options?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...options?.headers,
    },
  });
  const data = await response.json().catch(() => {
    if (response.ok) throw new Error('接口没有返回有效的 JSON 响应');
    return null;
  });
  if (!response.ok)
    throw Object.assign(new Error(data?.error || `请求失败（${response.status}）`), {
      status: response.status,
    });
  return data as T;
}
const post = <T>(path: string, body = {}) =>
  request<T>(path, { method: 'POST', body: JSON.stringify(body) });
async function requestUserSettings(options?: RequestInit): Promise<UserSettings> {
  const settings = await request<UserSettings | null>('/settings/user', options);
  const theme = settings?.general?.theme;
  if (
    typeof settings?.profile?.name !== 'string' ||
    typeof settings.profile.avatar !== 'string' ||
    (theme !== 'light' && theme !== 'dark' && theme !== 'system') ||
    !Array.isArray(settings.providers)
  ) {
    throw new Error('用户设置响应格式无效');
  }
  return settings;
}

type CatalogQuery = { q?: string; tags?: string[]; category?: string; page?: number; pageSize?: number };
function catalogQuery(params: CatalogQuery): string {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.category) search.set('category', params.category);
  if (params.page) search.set('page', String(params.page));
  if (params.pageSize) search.set('pageSize', String(params.pageSize));
  for (const tag of params.tags ?? []) search.append('tag', tag);
  return search.toString();
}
export const api = {
  researchExamples: () => request<ResearchExamples>('/research-examples'),
  presentation: (id: string) => request<PresentationState>(`/sessions/${id}/presentation`),
  presentationVisible: (id: string, visible: boolean, viewer: string) =>
    post<PresentationState>(`/sessions/${id}/presentation/visible`, { visible, viewer }),
  presentationRetry: (id: string, stageId?: string) =>
    post<PresentationState>(`/sessions/${id}/presentation/retry`, { stageId }),
  presentationDocument: (id: string, stage: string, version?: string, preview = false) =>
    request<{ html: string; token: string; digest: string; sources: PresentationSource[] }>(
      `/sessions/${id}/presentation/${stage}?${new URLSearchParams({ ...(version ? { version } : {}), ...(preview ? { preview: '1' } : {}) })}`,
    ),
  userSettings: () => requestUserSettings(),
  saveUserSettings: (settings: {
    profile: UserSettings['profile'];
    general: UserSettings['general'];
    apiKeys: Record<string, string>;
  }) => requestUserSettings({ method: 'PUT', body: JSON.stringify(settings) }),
  health: () => request<Health>('/health'),
  sessions: () => request<SessionSummary[]>('/sessions'),
  session: (id: string) => request<ResearchSession>(`/sessions/${id}`),
  create: () => post<ResearchSession>('/sessions'),
  setResearchEnabled: (id: string, enabled: boolean) =>
    post<ResearchSession>(`/sessions/${id}/research-mode`, { enabled }),
  send: async (
    id: string,
    text: string,
    attachments: Attachment[],
    quote?: MessageQuote,
    quotes?: MessageQuote[],
    researchEnabled?: boolean,
    capabilities?: CapabilitySelection,
  ) => {
    const message = { text, attachments, quote, quotes, researchEnabled, capabilities };
    const payload = JSON.stringify(message);
    const key = `gewu-pending-message-${id}`;
    let pending: { payload: string; requestId: string } | undefined;
    try {
      pending = JSON.parse(sessionStorage.getItem(key) || 'null');
    } catch {}
    const requestId = pending?.payload === payload ? pending.requestId : crypto.randomUUID();
    try {
      sessionStorage.setItem(key, JSON.stringify({ payload, requestId }));
    } catch {}
    const result = await post<ResearchSession>(`/sessions/${id}/messages`, {
      ...message,
      requestId,
    });
    try {
      sessionStorage.removeItem(key);
    } catch {}
    return result;
  },
  command: (id: string, command: string) =>
    post<ResearchSession>(`/sessions/${id}/commands`, { command }),
  slash: (id: string, command: string) =>
    post<ResearchSession>(`/sessions/${id}/slash`, { command }),
  tools: (params: CatalogQuery = {}) => {
    const query = catalogQuery(params);
    return request<CatalogPage>(`/tools${query ? `?${query}` : ''}`);
  },
  skills: () => request<{ items: CatalogEntry[]; total: number }>('/skills'),
  /** New capabilities added on this branch (skills + tools); the full lists stay on /tools and /skills. */
  additions: (params: CatalogQuery & { kind?: 'tool' | 'skill' } = {}) => {
    const search = catalogQuery(params);
    const query = params.kind ? `${search ? `${search}&` : ''}kind=${params.kind}` : search;
    return request<AdditionPage>(`/additions${query ? `?${query}` : ''}`);
  },
  stop: (id: string) => post<ResearchSession>(`/sessions/${id}/stop`),
  edit: (id: string, messageId: string, text: string, researchEnabled?: boolean) =>
    post<ResearchSession>(`/sessions/${id}/messages/${messageId}/edit`, { text, researchEnabled }),
  retry: (id: string, toolId: string, researchEnabled?: boolean) =>
    post<ResearchSession>(`/sessions/${id}/tools/${toolId}/retry`, { researchEnabled }),
  answer: (id: string, questionId: string, value: string) =>
    post(`/sessions/${id}/questions/${questionId}`, { value }),
  rename: (id: string, title: string) =>
    request<ResearchSession>(`/sessions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  delete: (id: string) => request<{ ok: boolean }>(`/sessions/${id}`, { method: 'DELETE' }),
  upload: async (id: string, files: File[], kind?: 'templates') => {
    const form = new FormData();
    for (const file of files) form.append('files', file);
    return request<Attachment[]>(`/sessions/${id}/uploads${kind ? '?kind=templates' : ''}`, {
      method: 'POST',
      body: form,
    });
  },
  resolveFile: (id: string, path: string) =>
    request<{ path: string; name: string }>(
      `/sessions/${id}/files/resolve?path=${encodeURIComponent(path)}`,
    ),
  preview: (id: string, path: string) =>
    request<{ text: string }>(`/sessions/${id}/files/preview?path=${encodeURIComponent(path)}`),
  deleteFile: (id: string, path: string) =>
    post<{ ok: boolean }>(`/sessions/${id}/files/delete`, { path }),
  download: (id: string, path = '') =>
    `${API_BASE}/sessions/${id}/files/download?path=${encodeURIComponent(path)}`,
  // Config APIs
  getConfigs: (id: string) => request<ConfigResponse>(`/sessions/${id}/config`),
  getConfig: (id: string, key: ConfigKey) =>
    request<SingleConfigResponse>(`/sessions/${id}/config/${key}`),
  putConfig: (id: string, key: ConfigKey, value: Record<string, unknown>) =>
    request<SingleConfigResponse>(`/sessions/${id}/config/${key}`, {
      method: 'PUT',
      body: JSON.stringify(value),
    }),
  patchConfig: (id: string, key: ConfigKey, value: Record<string, unknown>) =>
    request<SingleConfigResponse>(`/sessions/${id}/config/${key}`, {
      method: 'PATCH',
      body: JSON.stringify(value),
    }),
  deleteConfig: (id: string, key: ConfigKey) =>
    request<SingleConfigResponse>(`/sessions/${id}/config/${key}`, { method: 'DELETE' }),
  // Model and thinking level APIs
  getModels: () => request<{ models: ModelOption[] }>('/models'),
  setModel: (id: string, model: string) =>
    post<ResearchSession>(`/sessions/${id}/model`, { model }),
  setThinkingLevel: (id: string, level: ThinkingLevel) =>
    post<ResearchSession>(`/sessions/${id}/thinking-level`, { level }),
};
