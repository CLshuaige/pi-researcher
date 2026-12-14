import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ResearchSession, SessionSummary } from '../shared/types.ts';
import { defaultWorkflow } from './workflow.ts';

export interface StoredSession extends ResearchSession {
  /** 门户用户 ID（JWT 的 user_id）。缺省/空串表示升级前的遗留记录，见 legacyOwner。 */
  userId?: string;
  sessionFile?: string;
  /** Host restart recovery intent; explicit user pause clears it. */
  resumeOnRestart?: boolean;
  /** Workspace directory name (timestamp_projectName), relative to project root. */
  workspaceDir?: string;
}
export interface SessionOwner {
  userId: string;
  account?: string;
}

/** 遗留记录（无 userId）划给 GEWU_DEFAULT_OWNER 指定的门户用户，可填 user_id 或账号名；留空则对所有人隐藏。 */
export function legacyOwner(): string {
  return (process.env.GEWU_DEFAULT_OWNER || '').trim();
}

export function ownedBy(session: StoredSession, owner: SessionOwner): boolean {
  if (session.userId) return session.userId === owner.userId;
  const claimant = legacyOwner();
  return !!claimant && (owner.userId === claimant || owner.account === claimant);
}

export class SessionStore {
  readonly sessions = new Map<string, StoredSession>();
  /** Project root (parent of web/ and package/). */
  root = '';
  workspaceRoot = '';
  get workspacesRoot() {
    return this.workspaceRoot || join(this.root, 'workspace');
  }
  constructor(readonly dataDir: string) {
    mkdirSync(join(dataDir, 'sessions'), { recursive: true, mode: 0o700 });
    for (const name of readdirSync(join(dataDir, 'sessions'))) {
      if (!name.endsWith('.json')) continue;
      try {
        const session = JSON.parse(
          readFileSync(join(dataDir, 'sessions', name), 'utf8'),
        ) as StoredSession;
        if (!/^[a-zA-Z0-9-]+$/.test(session.id)) continue;
        session.researchEnabled ??= true; // Existing conversations retain the original workflow.
        if (!session.researchEnabled) delete session.resumeOnRestart;
        if (session.status === 'running' || session.status === 'waiting' || session.status === 'stopping') {
          if (session.researchEnabled && session.status !== 'stopping' &&
              !['paused', 'stopped', 'completed'].includes(session.workflow.control?.state || ''))
            session.resumeOnRestart = true;
          session.status = 'interrupted';
          session.notice = '上次运行已中断，可以发送消息继续。';
          for (const m of session.messages) {
            if (m.status === 'running') m.status = 'cancelled';
            if (m.thinkingStatus === 'running') m.thinkingStatus = 'cancelled';
          }
        }
        if (/^This operation was aborted$/i.test(session.error || '')) {
          delete session.error;
          session.notice = '研究已暂停，可发送消息继续。';
        }
        for (const m of session.messages) {
          if (m.retryStatus === 'running') {
            m.retryStatus = 'cancelled';
            m.retryError = '重试已中断，可再次重试。';
          }
        }
        for (const m of session.messages)
          if (m.thinkingStatus === 'running')
            m.thinkingStatus =
              m.status === 'failed'
                ? 'failed'
                : m.status === 'cancelled'
                  ? 'cancelled'
                  : 'completed';
        session.phase ??=
          session.mode === 'demo' || session.messages.some((m) => m.role === 'user')
            ? 'started'
            : 'draft';
        this.sessions.set(session.id, session);
      } catch {
        console.warn(`跳过损坏的会话文件：${name}`);
      }
    }
  }
  /**
   * One editable draft per owner; old records and files remain recoverable.
   * 草稿按归属精确匹配，不走遗留认领规则——否则启动时那个无归属草稿会被遗留认领人当成自己的新草稿。
   */
  draft(owner?: SessionOwner): StoredSession {
    const userId = owner?.userId ?? '';
    const drafts = [...this.sessions.values()]
      .filter((s) => s.mode === 'pi' && s.phase === 'draft' && (s.userId ?? '') === userId)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    const selected = drafts[0];
    for (const old of drafts.slice(1)) {
      old.phase = 'archived';
      this.save(old);
    }
    return selected || this.create('pi', undefined, owner);
  }
  /** 传 owner 即按门户用户过滤；内部调用方（展板、pi 桥接）不传，属宿主视角。 */
  get(id: string, owner?: SessionOwner) {
    const session = this.sessions.get(id);
    // 服务端自带的示例会话没有归属人，放开给所有登录用户预览（demo 模式不跑真实研究）。
    const isSample = session?.mode === 'demo' && !session.userId;
    if (!session || session.phase === 'archived' || (!isSample && owner && !ownedBy(session, owner)))
      throw Object.assign(new Error('会话不存在'), { status: 404 });
    return session;
  }
  create(mode: 'pi' | 'demo' = 'pi', id: string = randomUUID(), owner?: SessionOwner): StoredSession {
    const now = Date.now();
    const session: StoredSession = {
      id,
      userId: owner?.userId || '',
      researchEnabled: true,
      phase: mode === 'demo' ? 'started' : 'draft',
      title: '新研究',
      createdAt: now,
      updatedAt: now,
      mode,
      status: 'idle',
      messages: [],
      workflow: mode === 'demo' ? defaultWorkflow() : { source: 'checklist', nodes: [], edges: [] },
      artifacts: [],
      revision: 0,
      model: '',
      thinkingLevel: 'medium',
      subSessions: [],
    };
    this.sessions.set(id, session);
    this.save(session);
    return session;
  }
  save(session: StoredSession) {
    const dir = join(this.dataDir, 'sessions');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${session.id}.json`);
    // Unique temp name: two hosts (or a watch restart) otherwise delete each other's .tmp and rename throws ENOENT on Windows.
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(session), { mode: 0o600 });
    let last: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        renameSync(tmp, file);
        return;
      } catch (error) {
        last = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') break;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
      }
    }
    throw last;
  }
  list(owner?: SessionOwner): SessionSummary[] {
    return [...this.sessions.values()]
      .filter((s) => s.phase === 'started' && (!owner || ownedBy(s, owner)))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ id, title, updatedAt, mode, status }) => ({ id, title, updatedAt, mode, status }));
  }
  public(session: StoredSession): ResearchSession {
    const { sessionFile: _, resumeOnRestart: _restart, userId: _userId, ...result } = session;
    return { ...result, workspacePath: this.workspace(session.id) };
  }
  workspace(id: string) {
    const s = this.get(id);
    if (s.phase === 'draft' && !s.workspaceDir) return join(this.dataDir, 'drafts', id);
    // New-style workspace: <root>/workspace/<workspaceDir>
    if (s.workspaceDir && this.root) return join(this.workspacesRoot, s.workspaceDir);
    // Legacy fallback for sessions created before the migration
    return join(this.dataDir, 'workspaces', id);
  }
  /** Set workspace directory name and return the absolute path. */
  setWorkspaceDir(id: string, dirName: string): string {
    const s = this.get(id);
    s.workspaceDir = dirName;
    this.save(s);
    return join(this.workspacesRoot, dirName);
  }
}
