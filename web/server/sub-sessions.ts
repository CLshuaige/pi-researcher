import { open, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ChatMessage, StepStatus, SubSession } from '../shared/types.ts';
import type { StoredSession } from './store.ts';
import { researchAgentRole } from '../shared/research.ts';
import { thinkingText } from './thinking.ts';
import { flattenFiles } from './files.ts';
import { parseWorkflowResults, reconcileOrphanWorkflow } from '../../package/extensions/shared/subagent-results.ts';

/** Restarts end in-process workflow supervisors, so this process cannot own older runs. */
const processStartedAt = Date.now() - Math.round(process.uptime() * 1000);

function object(value: unknown): Record<string, any> {
  return value && typeof value === 'object' ? (value as Record<string, any>) : {};
}
function text(value: unknown): string {
  if (typeof value === 'string') return value;
  const blocks = Array.isArray(value) ? value : object(value).content;
  return Array.isArray(blocks)
    ? blocks
        .filter((b) => b?.type === 'text')
        .map((b) => b.text)
        .join('\n')
    : '';
}
export function childStatus(
  outcome: string | undefined,
  finished = false,
  error = false,
): StepStatus {
  if (error || ['failed', 'timed_out', 'blocked', 'error'].includes(outcome || '')) return 'failed';
  if (['cancelled', 'interrupted', 'aborted', 'paused', 'stopped'].includes(outcome || '')) return 'cancelled';
  if (['complete', 'completed', 'done', 'succeeded', 'success'].includes(outcome || '')) return 'completed';
  if (['pending', 'queued', 'partial'].includes(outcome || '')) return 'pending';
  return finished ? 'completed' : 'running';
}
export function childMessages(raw: unknown[], prefix: string): ChatMessage[] {
  const result: ChatMessage[] = [];
  for (const [index, entry] of raw.entries()) {
    const item = object(entry),
      message = object(item.message || item);
    const timestamp = Number(message.timestamp) || Date.parse(item.timestamp) || 0;
    const id = String(item.id || `${prefix}-${index}`);
    if (message.role === 'assistant') {
      const content = text(message);
      const thinking = thinkingText(message);
      const status =
        message.stopReason === 'error'
          ? 'failed'
          : message.stopReason === 'aborted'
            ? 'cancelled'
            : 'completed';
      if (content || thinking?.trim())
        result.push({
          id,
          role: 'assistant',
          text: content,
          timestamp,
          status,
          ...(thinking !== undefined ? { thinking, thinkingStatus: status } : {}),
        });
      if (Array.isArray(message.content))
        for (const block of message.content)
          if (block.type === 'toolCall')
            result.push({
              id: String(block.id),
              role: 'tool',
              name: block.name,
              text: '',
              args: block.arguments,
              timestamp,
              status: 'running',
            });
    } else if (message.role === 'toolResult' || message.role === 'tool') {
      const tool = result.find((m) => m.id === message.toolCallId);
      const update = {
        text: text(message),
        status: message.isError ? ('failed' as const) : ('completed' as const),
      };
      if (tool) Object.assign(tool, update);
      else
        result.push({
          id,
          role: 'tool',
          name: message.toolName || message.name,
          timestamp,
          ...update,
        });
    }
  }
  return result.slice(-160);
}
export function beginSubSessions(
  session: StoredSession,
  callId: string,
  name: string,
  args: Record<string, unknown>,
) {
  // Discovery/control calls do not launch child sessions.
  if (name === 'subagent' && args.action && !['resume', 'start'].includes(String(args.action)))
    return;
  const nestedArgs = object(args.args);
  const nestedTasks = Array.isArray(nestedArgs.tasks) ? nestedArgs.tasks : undefined;
  const tasks = nestedTasks
    ? [args]
    : Array.isArray(args.tasks)
    ? args.tasks
    : Array.isArray(args.chain)
      ? args.chain
      : [args];
  for (const [index, raw] of tasks.entries()) {
    const task = nestedTasks ? nestedArgs : object(raw),
      objective = nestedTasks
        ? `并行子任务（${nestedTasks.length} 项）`
        : String(task.objective || task.task || task.label || '研究子任务'),
      skill = Array.isArray(task.skills) ? task.skills.join('、') : task.agent;
    session.subSessions.push({
      id: tasks.length === 1 ? callId : `${callId}-${index}`,
      toolCallId: callId,
      kind: name === 'research_delegate' ? 'delegate' : 'subagent',
      label: researchAgentRole(skill)?.label || objective.slice(0, 40),
      objective,
      skill,
      status: index && Array.isArray(args.chain) ? 'pending' : 'running',
      messages: [],
      artifacts: [],
      ...(nestedTasks ? { requestedTasks: nestedTasks.map((item: unknown, taskIndex: number) => {
        const requested = object(item);
        const key = requested.key || requested.id || requested.taskKey || requested.workflowKey;
        return {
          index: taskIndex,
          ...(typeof key === 'string' ? { key } : {}),
          ...(typeof requested.agent === 'string' ? { agent: requested.agent } : {}),
          ...(typeof (requested.objective || requested.task || requested.label) === 'string'
            ? { objective: requested.objective || requested.task || requested.label }
            : {}),
        };
      }) } : {}),
      startedAt: Date.now(),
    });
  }
}
export function updateSubSessions(
  session: StoredSession,
  callId: string,
  result: unknown,
  finished = false,
  error = false,
) {
  const envelope = object(result),
    details = object(envelope.details);
  const group = session.subSessions.filter((s) => s.toolCallId === callId);
  const results = Array.isArray(details.results) ? details.results : [details];
  for (const [index, child] of group.entries()) {
    // An async launch receipt has no completed child results yet.
    if (!error && typeof details.asyncId === 'string' && typeof details.asyncDir === 'string') {
      child.asyncRunId = details.asyncId;
      child.asyncDir = details.asyncDir;
      child.status = 'running';
      child.outcome = 'running';
      child.progress = text(result);
      delete child.endedAt;
      continue;
    }
    if (Array.isArray(details.results) && !results[index]) {
      if (finished) {
        child.status = error ? 'cancelled' : 'pending';
        child.outcome = error ? 'cancelled' : 'not_started';
        child.endedAt = Date.now();
      }
      continue;
    }
    const record = object(results[index]),
      progress = object(record.progress),
      handoff = object(record.result);
    const outcome = record.status || progress.status;
    child.status = childStatus(
      outcome,
      finished,
      Number(record.exitCode || 0) !== 0 || (error && !outcome && record.exitCode === undefined),
    );
    child.outcome = outcome;
    const id = record.id || text(result).match(/\bT-[a-f0-9-]{36}\b/)?.[0];
    if (typeof id === 'string' && /^T-[a-f0-9-]{36}$/.test(id)) child.taskId = id;
    const latest = Array.isArray(progress.recentOutput)
      ? progress.recentOutput.join('\n')
      : text(result);
    if ((latest && group.length === 1) || progress.recentOutput?.length)
      child.progress = latest.slice(-1200).replaceAll(' · ', '，');
    if (Array.isArray(record.messages) && record.messages.length)
      child.messages = childMessages(record.messages, child.id);
    if (handoff.summary) child.summary = String(handoff.summary);
    else if (finished && latest && group.length === 1) child.summary = latest;
    if (Array.isArray(handoff.artifacts))
      child.artifacts = handoff.artifacts.filter((a: unknown) => typeof a === 'string');
    if (record.sessionFile) child.sessionFile = String(record.sessionFile);
    if (finished && child.status !== 'running') child.endedAt = Date.now();
  }
}
async function internalPath(workspace: string, path: string) {
  const base = await realpath(workspace),
    target = await realpath(resolve(base, path));
  const rel = relative(base, target);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))
    throw new Error('Child session leaves workspace');
  return target;
}
const transcriptCache = new Map<string, { modified: number; size: number; entries: unknown[] }>();
async function sessionEntries(workspace: string, path: string): Promise<unknown[]> {
  const canonical = await internalPath(workspace, path);
  const file = await open(canonical, 'r');
  try {
    const info = await file.stat();
    const cached = transcriptCache.get(canonical);
    if (cached?.modified === info.mtimeMs && cached.size === info.size) return cached.entries;
    const length = Math.min(info.size, 2 * 1024 * 1024),
      buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, info.size - length);
    const lines = buffer.toString('utf8').split('\n');
    if (info.size > length) lines.shift();
    const entries = lines.flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
    if (transcriptCache.size >= 16) transcriptCache.delete(transcriptCache.keys().next().value!);
    transcriptCache.set(canonical, { modified: info.mtimeMs, size: info.size, entries });
    return entries;
  } finally {
    await file.close();
  }
}
/** Read existing child records only; never start or prompt a Pi session. */
export async function refreshSubSessions(session: StoredSession, workspace: string) {
  // The host already scans visible workspace files on each refresh. Reuse that
  // snapshot rather than waiting for the child's final handoff artifact list.
  const files = flattenFiles(session.artifacts || []);
  session.subSessions = session.subSessions.filter((child) => {
    const parent = session.messages?.find((message) => message.id === child.toolCallId);
    return !(
      parent?.name === 'subagent' &&
      parent.args?.action &&
      !['resume', 'start'].includes(String(parent.args.action))
    );
  });
  for (const child of session.subSessions) {
    // A container rebuild wipes /tmp run records; an unsettled card would otherwise stay "running" forever.
    if (child.kind === 'subagent' && child.asyncDir && (child.status === 'running' || child.status === 'pending')) {
      const present = await internalPath(child.asyncDir, 'status.json').then(() => true, () => false);
      if (!present) {
        child.status = 'failed';
        child.outcome = 'failed';
        child.summary = '子任务运行记录已随服务重建清除，无法确认结果；产物以工作区文件为准。';
        child.endedAt = Date.now();
        child.workflowIncomplete = true;
        child.workflowChildren = (child.workflowChildren || []).map((item) =>
          item.status === 'running' || item.status === 'pending'
            ? { ...item, status: 'failed' as const, error: '运行记录已随服务重建清除。' }
            : item);
        for (const message of child.messages) if (message.status === 'running') message.status = 'failed';
      }
    }
    let outputDir: string | undefined;
    try {
      if (child.kind === 'subagent' && child.asyncRunId && child.asyncDir) {
        // Read only the directory supplied by this tool's launch receipt.
        const directory = await realpath(child.asyncDir);
        if (basename(directory) !== child.asyncRunId) throw new Error('Async run directory mismatch');
        const record = JSON.parse(await readFile(await internalPath(directory, 'status.json'), 'utf8'));
        if (record.runId !== child.asyncRunId) throw new Error('Async run identity mismatch');
        reconcileOrphanWorkflow(dirname(directory), record, processStartedAt);
        let workflowResult: unknown;
        if (record.mode === 'workflow' || record.workflowChildren || child.requestedTasks?.length) try {
          const resultPath = await internalPath(directory, 'workflow-result.json');
          const parsed = JSON.parse(await readFile(resultPath, 'utf8'));
          if (parsed.runId !== child.asyncRunId) throw new Error('Workflow result identity mismatch');
          workflowResult = parsed;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            child.status = 'partial';
            child.outcome = 'partial';
            child.workflowChildren = [];
            child.workflowIncomplete = true;
            child.summary = `无法读取工作流结果：${String(error)}`;
            child.endedAt = Date.now();
            continue;
          }
        }
        const visiblePaths = new Set(files.map((file) => file.path));
        const artifactExists = (path: string) => {
          const relativePath = relative(resolve(workspace), resolve(workspace, path)).split(sep).join('/');
          return !isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith('../') && visiblePaths.has(relativePath);
        };
        const parsedCompletion = parseWorkflowResults(workflowResult, child.requestedTasks, artifactExists);
        const parsedStatus = parseWorkflowResults(record, child.requestedTasks, artifactExists);
        const workflowResults = parsedCompletion && (
          parsedCompletion.children.length || parsedCompletion.status === 'failed' || parsedCompletion.error
        ) ? parsedCompletion : parsedStatus || parsedCompletion;
        const missingWorkflowResults = Boolean(child.requestedTasks?.length && !workflowResults && record.state !== 'running');
        child.status = workflowResults?.status || (missingWorkflowResults ? 'partial' : childStatus(record.state));
        child.outcome = workflowResults?.status || (missingWorkflowResults ? 'partial' : record.timedOut ? 'timed_out' : record.state);
        if (workflowResults) {
          child.workflowChildren = workflowResults.children;
          const relativeArtifacts = workflowResults.children.flatMap((result) => result.artifacts.map((path) =>
            relative(resolve(workspace), resolve(workspace, path)).split(sep).join('/'),
          ));
          child.artifacts = [...new Set([...(child.artifacts || []), ...relativeArtifacts])];
          child.workflowIncomplete = workflowResults.incomplete;
          const errors = workflowResults.children.flatMap((result) => result.error ? [`${result.id}: ${result.error}`] : []);
          if (errors.length) child.summary = errors.join('\n').slice(0, 2400);
          else if (workflowResults.error) child.summary = workflowResults.error.slice(0, 1200);
        } else if (missingWorkflowResults) {
          child.workflowChildren = [];
          child.workflowIncomplete = true;
        }
        const activeStep = record.steps?.find((step: { status?: string }) => step.status === 'running') || record.steps?.at(-1);
        child.skill ||= activeStep?.agent;
        child.lastActivityAt = Number(record.lastActivityAt || activeStep?.lastActivityAt) || undefined;
        child.currentTool = record.currentTool || activeStep?.currentTool || undefined;
        child.currentToolArgs = activeStep?.currentToolArgs || undefined;
        if (record.error) child.summary = String(record.error);
        const recent = record.steps?.flatMap((step: { recentOutput?: string[] }) => step.recentOutput || []);
        if (recent?.length) child.progress = recent.join('\n').slice(-1200);
        if (record.startedAt) child.startedAt = Number(record.startedAt) || child.startedAt;
        if (child.status !== 'running' && child.status !== 'pending') child.endedAt = Number(record.endedAt || record.finishedAt || record.lastUpdate) || Date.now();
        // Live runner transcripts are stored on steps; the top-level sessionFile
        // is not normally present on an asynchronous launch status record.
        const paths = [...new Set<string>([
          record.sessionFile,
          ...(record.steps || []).map((step: { sessionFile?: string }) => step.sessionFile),
        ].filter((path): path is string => typeof path === 'string'))];
        const messages: ChatMessage[] = [];
        for (const [index, path] of paths.entries()) {
          try {
            const transcriptRoot = session.sessionFile ? dirname(session.sessionFile) : directory;
            const entries = await sessionEntries(transcriptRoot, path);
            // Revival reuses the transcript. A finished card must not acquire
            // the later run's messages while its terminal status stays frozen.
            const snapshot = child.endedAt ? entries.filter(entry => {
              const item = object(entry);
              const time = Number(object(item.message).timestamp) || Date.parse(item.timestamp) || 0;
              return time <= child.endedAt!;
            }) : entries;
            messages.push(...childMessages(snapshot, `${child.id}-${index}`));
          } catch { /* Progress is still available from the verified status record. */ }
        }
        if (messages.length) child.messages = messages.slice(-160);
      }
      if (child.kind === 'delegate' && child.taskId && /^T-[a-f0-9-]{36}$/.test(child.taskId)) {
        const record = JSON.parse(
          await readFile(
            await internalPath(workspace, join('.research/tasks', child.taskId, 'task.json')),
            'utf8',
          ),
        );
        child.status = childStatus(record.status);
        child.outcome = record.status;
        child.summary = record.result?.summary || record.error;
        child.artifacts = record.result?.artifacts || child.artifacts || [];
        outputDir = record.outputDir;
        child.sessionFile = record.sessionFile;
        child.startedAt = Date.parse(record.startedAt) || child.startedAt;
        if (record.finishedAt) child.endedAt = Date.parse(record.finishedAt);
      }
      if (child.sessionFile && !child.asyncRunId) {
        const messages = childMessages(
          await sessionEntries(workspace, child.sessionFile),
          child.id,
        );
        if (messages.length) child.messages = messages;
      }
      if (child.status !== 'running' && child.status !== 'pending')
        for (const message of child.messages)
          if (message.status === 'running')
            message.status =
              child.status === 'cancelled'
                ? 'cancelled'
                : child.status === 'failed'
                  ? 'failed'
                  : 'completed';
    } catch {
      /* A live record or session may not have been written yet. */
    }
    const reportRoots = files.filter(file => ['report.json', 'build-status.json'].includes(basename(file.path)) &&
      file.updatedAt >= (child.startedAt || Infinity)).map(file => dirname(file.path));
    child.artifacts = liveArtifacts(child, workspace, files.map(file => file.path), outputDir, reportRoots);
  }
}

function liveArtifacts(child: SubSession, workspace: string, files: string[], outputDir?: string, reportRoots: string[] = []) {
  const relativePath = (path: string) => relative(resolve(workspace), resolve(workspace, path)).split(sep).join('/');
  const candidates = new Set((child.artifacts || []).map(relativePath));
  for (const message of child.messages) {
    if (message.role === 'tool' && message.status === 'completed' &&
        (message.name === 'write' || message.name === 'edit') && typeof message.args?.path === 'string')
      candidates.add(relativePath(message.args.path));
  }
  const roots: string[] = outputDir ? [relativePath(outputDir)] : [];
  const skills = child.skill?.split(/[、,]/) || [];
  if (skills.some(skill => /(?:^|[:/])research-literature$/.test(skill.trim())))
    roots.push('literature.md', 'literature-review.pdf', 'literature', 'research/literature.md', 'research/literature');
  if (skills.some(skill => /(?:^|[:/])research-experiment$/.test(skill.trim())))
    roots.push('experiment', 'result.md');
  if (skills.some(skill => /(?:^|[:/])research-report$/.test(skill.trim())))
    roots.push('report', ...reportRoots.filter(root =>
      !root.startsWith('literature/') && files.includes(`${root}/report.json`) && files.includes(`${root}/main.tex`)));
  // Only advertise existing, previewable files from the workspace scan. Reads,
  // internal logs, credentials and virtual environments are not deliverables.
  return files.filter(path => candidates.has(path) || roots.some(root => path === root || path.startsWith(root + '/')));
}
