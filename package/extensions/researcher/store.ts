import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { JobExit, JobRecord, ResearchConfig, TaskRecord } from "./types.ts";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const DEFAULT_CONFIG: ResearchConfig = {
  maxConcurrent: 2, timeoutMs: 0, maxTurns: 0,
  childExtensions: [], extraTools: [], reviewerTools: [], enableMcp: false,
};
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
};

/** Linux PID birth identity: never trust a recycled numeric PID. */
export function processIdentity(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[0] === 'Z' ? undefined : fields[19];
  } catch { return undefined; }
}

/** Reject traversal and symlink escapes, including a not-yet-created leaf. */
export function workspacePath(root: string, path: string): string {
  const base = realpathSync(root);
  const target = resolve(base, path);
  const inside = (p: string) => p === base || p.startsWith(base + sep);
  if (!inside(target)) throw new Error(`Path leaves the research workspace: ${path}`);
  let existing = target;
  while (!existsSync(existing)) existing = dirname(existing);
  const canonical = resolve(realpathSync(existing), relative(existing, target));
  if (!inside(canonical)) throw new Error(`Symlink leaves the research workspace: ${path}`);
  return canonical;
}

export function atomicWrite(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(temp, content, { mode: 0o600 }); renameSync(temp, path); }
  finally { rmSync(temp, { force: true }); }
}

/** Locks held by live objects in this process, keyed by canonical file. */
const heldLocks = new Map<string, string>();

/** A recorded owner is dead only when it cannot possibly be running: an unknown
 * pid, a recycled pid (birth identity changed), or this same process with no live
 * holder — the orphan left when a session is disposed while a job still counts as running. */
function ownerIsDead(previous: { pid?: unknown; identity?: unknown }, key: string): boolean {
  if (!Number.isInteger(previous.pid)) return true;
  const pid = previous.pid as number;
  if (pid === process.pid) return !heldLocks.has(key);
  if (!alive(pid)) return true;
  return typeof previous.identity === "string" && processIdentity(pid) !== previous.identity;
}

/** Atomic acquisition; a separate short recovery guard prevents two reclaimers
 * from removing a newly acquired live lock after observing the same dead owner. */
export function acquireOwnerLock(file: string): () => void {
  mkdirSync(dirname(file), { recursive: true });
  const key = resolve(file);
  const token = randomUUID();
  const claim = () => {
    writeFileSync(file, JSON.stringify({ pid: process.pid, identity: processIdentity(process.pid), token }), { flag: "wx", mode: 0o600 });
    heldLocks.set(key, token);
  };
  try { claim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const recovery = `${file}.recovery`;
    try { writeFileSync(recovery, "recovering", { flag: "wx" }); }
    catch { throw new Error(`Task is locked or its owner recovery is in progress: ${file}`); }
    try {
      if (existsSync(file)) {
        if (ownerIsDead(JSON.parse(readFileSync(file, "utf8")), key)) rmSync(file);
        else throw new Error(`Task is locked by a live or unknown owner: ${file}`);
      }
      claim();
    } finally { rmSync(recovery, { force: true }); }
  }
  return () => {
    if (heldLocks.get(key) === token) heldLocks.delete(key);
    if (existsSync(file) && JSON.parse(readFileSync(file, "utf8")).token === token) rmSync(file);
  };
}

export function readConfig(root: string, agentDir = getAgentDir()): ResearchConfig {
  const path = workspacePath(root, ".pi/research.json");
  const readLayer = (file: string, base: string) => {
    if (!existsSync(file)) return {};
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!raw || Array.isArray(raw) || typeof raw !== "object") throw new Error(`${file} must be an object`);
    for (const key of Object.keys(raw)) if (!Object.hasOwn(DEFAULT_CONFIG, key)) throw new Error(`Unknown research setting: ${key}`);
    if (Array.isArray(raw.childExtensions)) raw.childExtensions = raw.childExtensions.map((p: unknown) =>
      typeof p === "string" && p.trim() && !isAbsolute(p) ? workspacePath(base, p) : p);
    return raw;
  };
  // Project arrays replace global arrays, so [] explicitly disables inherited tools.
  const config = { ...DEFAULT_CONFIG, ...readLayer(join(agentDir, "research.json"), agentDir), ...readLayer(path, root) } as ResearchConfig;
  for (const [key, min, max] of [["maxConcurrent", 1, 8], ["timeoutMs", 0, 86_400_000], ["maxTurns", 0, 1000]] as const) {
    if (!Number.isInteger(config[key]) || config[key] < min || config[key] > max) throw new Error(`Invalid ${key}: expected ${min}..${max}`);
  }
  for (const key of ["childExtensions", "extraTools", "reviewerTools"] as const) {
    if (!Array.isArray(config[key]) || config[key].some((x) => typeof x !== "string" || !x.trim())) throw new Error(`Invalid ${key}`);
  }
  if (typeof config.enableMcp !== "boolean") throw new Error("enableMcp must be boolean");
  for (const name of [...config.extraTools, ...config.reviewerTools]) {
    if (!/^[a-zA-Z0-9_.:-]+$/.test(name) || /subagent|research_delegate|research_workspace|research_checklist|research_job|codemode|tool_search/i.test(name)) {
      throw new Error(`Use explicit non-delegating tool names: ${name}`);
    }
  }
  if (config.reviewerTools.some((x) => ["bash", "write", "edit"].includes(x))) throw new Error("reviewerTools must not include bash, write or edit");
  config.childExtensions = config.childExtensions.map((p) => {
    if (!isAbsolute(p)) p = workspacePath(root, p);
    if (!existsSync(p)) throw new Error(`Child extension not found: ${p}`);
    return realpathSync(p);
  });
  return config;
}

export interface ResearchEvent {
  id: string; type: 'job' | 'timer'; time: number; researchId: string; objectiveRevision: number;
  summary: string; jobId?: string; waitId?: string; delivered?: boolean;
}
export class ResearchStore {
  readonly root: string;
  constructor(root: string) { this.root = realpathSync(root); }
  path(path: string) { return workspacePath(this.root, path); }
  initialized() { return existsSync(this.path("research/BRIEF.md")); }
  initialize(goal: string): void {
    if (!goal.trim()) throw new Error("Provide a research objective");
    const brief = this.path("research/BRIEF.md");
    mkdirSync(dirname(brief), { recursive: true });
    try {
      writeFileSync(brief, `# 研究目标\n\n${goal.trim()}\n\n## 约束与已有资源\n\n待根据已有材料补充。\n\n## 完成条件\n\n待根据任务明确；无需默认完成全部七类工作。\n`, { flag: "wx" });
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const state = this.path("research/STATE.md");
    try { writeFileSync(state, "# 研究状态\n\n尚未开展。先检查已有资源，选择能解决关键未知问题的下一步。\n", { flag: "wx" }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    mkdirSync(this.path(".research/tasks"), { recursive: true });
    mkdirSync(this.path(".research/sessions"), { recursive: true });
  }
  briefDigest() { return digest(readFileSync(this.path("research/BRIEF.md"), "utf8")); }
  taskPath(id: string) {
    if (!/^T-[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid research task ID");
    return this.path(`.research/tasks/${id}`);
  }
  read(id: string): TaskRecord {
    const record = JSON.parse(readFileSync(join(this.taskPath(id), "task.json"), "utf8")) as TaskRecord;
    if (record.version !== 1 || record.id !== id || !Number.isInteger(record.attempt)) throw new Error(`Invalid task record: ${id}`);
    return record;
  }
  save(record: TaskRecord): void {
    const dir = this.taskPath(record.id);
    const data = JSON.stringify(record, null, 2) + "\n";
    atomicWrite(join(dir, `attempt-${record.attempt}.json`), data);
    atomicWrite(join(dir, "task.json"), data);
  }
  list(): TaskRecord[] {
    const dir = this.path(".research/tasks");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((id) => /^T-[a-f0-9-]{36}$/.test(id)).map((id) => {
      const record = this.read(id);
      // Observation only: never turn a timeout or a missing in-memory handle into success.
      if (record.status === "running" && !alive(record.ownerPid)) return { ...record, status: "interrupted" as const };
      return record;
    }).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
  lock(id: string): () => void {
    return acquireOwnerLock(join(this.taskPath(id), "owner.lock"));
  }
  jobPath(id: string) {
    if (!/^J-[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid job ID');
    return this.path(`.research/jobs/${id}`);
  }
  saveJob(job: JobRecord) { atomicWrite(join(this.jobPath(job.id), 'job.json'), JSON.stringify(job, null, 2) + '\n'); }
  readJob(id: string): JobRecord {
    const job = JSON.parse(readFileSync(join(this.jobPath(id), 'job.json'), 'utf8')) as JobRecord;
    if (job.version !== 1 || job.id !== id) throw new Error('Invalid job record');
    if (job.status !== 'running') return job;
    const exit = join(this.jobPath(id), 'exit.json');
    if (existsSync(exit)) return { ...job, ...JSON.parse(readFileSync(exit, 'utf8')) as JobExit };
    if (!job.workerPid || !job.workerIdentity || processIdentity(job.workerPid) !== job.workerIdentity) {
      return { ...job, status: 'interrupted', error: 'Worker no longer exists; inspect artifacts before starting a new job' };
    }
    return job;
  }
  jobs(): JobRecord[] {
    const dir = this.path('.research/jobs');
    return existsSync(dir) ? readdirSync(dir).filter(id => /^J-[a-f0-9-]{36}$/.test(id)).map(id => this.readJob(id)).sort((a, b) => b.startedAt - a.startedAt) : [];
  }
  events(): ResearchEvent[] {
    const path = this.path('.research/events.json');
    if (!existsSync(path)) return [];
    const events = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(events) || events.some(e => typeof e.id !== 'string' || !['job', 'timer'].includes(e.type) || typeof e.summary !== 'string')) throw new Error('Invalid research events');
    return events;
  }
  recordEvent(event: ResearchEvent) {
    const events = this.events();
    if (events.some(e => e.id === event.id)) return false;
    atomicWrite(this.path('.research/events.json'), JSON.stringify([...events, event], null, 2));
    return true;
  }
  acknowledgeEvents(ids: string[]) {
    if (!ids.length) return;
    atomicWrite(this.path('.research/events.json'), JSON.stringify(this.events().map(e => ids.includes(e.id) ? { ...e, delivered: true } : e), null, 2));
  }
  activeWork(moduleId?: string) {
    return [...this.list(), ...this.jobs()].filter(t => t.status === 'running' && (!moduleId || t.moduleId === moduleId));
  }
  jobStatus(id: string) {
    const job = this.readJob(id);
    let logTail = '';
    const path = this.path(job.logPath);
    if (existsSync(path)) {
      const size = statSync(path).size, buffer = Buffer.alloc(Math.min(size, 8192));
      const fd = openSync(path, 'r');
      try { const count = readSync(fd, buffer, 0, buffer.length, Math.max(0, size - buffer.length)); logTail = buffer.subarray(0, count).toString('utf8'); }
      finally { closeSync(fd); }
    }
    return { ...job, logTail };
  }
  validateInputs(paths: string[]): string[] {
    return paths.map((path) => {
      const absolute = this.path(path);
      if (!statSync(absolute).isFile()) throw new Error(`Input is not a file: ${path}`);
      return relative(this.root, absolute);
    });
  }
}
