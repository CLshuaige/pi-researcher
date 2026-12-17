import { expect, type APIRequestContext } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ResearchSession } from '../shared/types';
import { test, lastUser, content, type Call } from './research-mode.fixture';

async function post<T = ResearchSession>(api: APIRequestContext, path: string, data: object = {}) {
  const r = await api.post(path, { data });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()) as T;
}
async function snapshot(api: APIRequestContext, path: string): Promise<ResearchSession> {
  const r = await api.get(path);
  expect(r.ok()).toBeTruthy();
  return r.json();
}
async function idle(api: APIRequestContext, path: string) {
  await expect
    .poll(async () => {
      const s = await snapshot(api, path);
      return s.error || s.status;
    })
    .toBe('idle');
  return snapshot(api, path);
}
function plain(call: Call) {
  expect(call.stream).toBe(true);
  const system = call.messages
    .filter((m) => ['system', 'developer'].includes(m.role))
    .map(content)
    .join('\n');
  expect(system).toContain('Research workflow is off');
  expect(system).not.toContain('For research requests use the registered /research command');
  expect(system).not.toContain('You are the research manager responsible');
  // This isolated Pi agent has its built-in and standalone tools, but no workflow tools in plain chat.
  expect((call.tools || []).map((t) => t.function.name).sort()).toEqual([
    'bash',
    'bio_gff3_stats',
    'bio_gff3_to_tsv',
    'bio_motif_search',
    'bio_peptide_decoy_sequence',
    'bio_peptide_gravy',
    'bio_peptide_mass_to_mz',
    'bio_peptide_monoisotopic_mass',
    'bio_peptide_mz_to_neutral_mass',
    'bio_protein_molecular_weight',
    'bio_reverse_complement',
    'bio_sequence_stats',
    'bio_translate',
    'csv_to_xlsx',
    'doc_to_markdown',
    'docx_from_markdown',
    'docx_text_extract',
    'docx_to_html',
    'docx_to_pdf',
    'edit',
    'get_solver_simulation_result',
    'get_solver_simulation_status',
    'html_to_pdf',
    'html_to_text',
    'image_ocr',
    'list_simulation_solvers',
    'list_solver_artifacts',
    'markdown_to_html',
    'molecule_render',
    'pdf_extract_pages',
    'pdf_inspect',
    'pdf_merge',
    'pdf_ocr_text',
    'pdf_render_pages',
    'pdf_tables_extract',
    'pdf_text_extract',
    'pptx_details_extract',
    'pptx_export',
    'pptx_text_extract',
    'prepare_solver_simulation',
    'rdkit_descriptors',
    'rdkit_reaction_apply',
    'rdkit_similarity',
    'rdkit_smiles_validate',
    'rdkit_substructure_match',
    'read',
    'read_solver_artifact',
    'repair_solver_simulation',
    'start_solver_simulation',
    'stop_solver_simulation',
    'write',
    'xlsx_sheets',
    'xlsx_to_csv',
  ]);
}
function noResearchFiles(s: ResearchSession) {
  expect(s.workflow.nodes).toEqual([]);
  expect(s.subSessions).toEqual([]);
  for (const relative of [
    '.research',
    'checklist.json',
    '.pi/environment.json',
    '.pi/research-modules.json',
    '.pi/naming.json',
    '.pi/presentation/stages',
  ])
    expect(existsSync(join(s.workspacePath!, relative)), relative).toBe(false);
}

test('plain Pi chat: first send, literal slash commands, restored history and per-chat UI', async ({
  page,
  request,
  h,
}) => {
  await page.goto(h.url);
  const toggle = page.getByRole('switch', { name: '科研流程' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  const url = page.url(),
    api = `${h.url}/studioapi/sessions/${url.split('/').at(-1)}`;
  // Record intermediate inspector states too, not just the final screenshot.
  await page.evaluate(() => {
    new MutationObserver((records) => {
      for (const r of records)
        if (r.oldValue === 'open' || (r.target as HTMLElement).dataset.inspector === 'open')
          document.documentElement.dataset.unexpectedInspector = 'yes';
    }).observe(document.querySelector('.app-shell')!, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['data-inspector'],
    });
  });
  for (const text of [
    '这是一条普通消息\n请原样测试',
    '/researcher resume',
    '/research -- 这一行是文本',
  ]) {
    const before = h.calls.length;
    await page.getByPlaceholder('输入消息', { exact: true }).fill(text);
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(page.getByLabel('智能体回答').last()).toContainText(`本地回执 ${before + 1}`);
    expect(h.calls).toHaveLength(before + 1);
    expect(lastUser(h.calls[before])).toBe(text);
    plain(h.calls[before]);
    noResearchFiles(await idle(request, api));
    await expect(page.locator('.app-shell')).toHaveAttribute('data-inspector', 'closed');
  }
  await expect(page.locator('html')).not.toHaveAttribute('data-unexpected-inspector', 'yes');
  const users = (await snapshot(request, api)).messages
    .filter((m) => m.role === 'user')
    .map((m) => m.text);
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await page.goto(`${h.url}/c/demo`);
  await expect(toggle).toBeChecked();
  await page.goto(url);
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole('button', { name: '研究节点', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '当前为自动运行模式' })).toHaveCount(0);
  expect(
    (await snapshot(request, api)).messages.filter((m) => m.role === 'user').map((m) => m.text),
  ).toEqual(users);
  // Old tabs cannot implicitly re-enable research through send, edit or retry.
  const saved = await snapshot(request, api);
  for (const path of [
    '/messages',
    `/messages/${saved.messages[0].id}/edit`,
    `/tools/${saved.messages.at(-1)!.id}/retry`,
  ]) {
    expect(
      (
        await request.post(api + path, { data: { text: '旧窗口', researchEnabled: true } })
      ).status(),
    ).toBe(409);
  }
  for (const command of ['resume', 'init 不应创建', 'status'])
    expect((await request.post(api + '/commands', { data: { command } })).status()).toBe(409);
  // A stale viewer or explicit board retry must not start a second model run.
  await post(request, api + '/presentation/visible', { visible: true, viewer: 'stale-panel' });
  expect((await request.post(api + '/presentation/retry', { data: {} })).status()).toBe(409);
  noResearchFiles(await snapshot(request, api));
  expect(h.calls).toHaveLength(3);
});

test('plain chat exposes the remote solver tools without the local FDS runner', async ({ request, h }) => {
  const draft = await post(request, `${h.url}/studioapi/sessions`);
  const api = `${h.url}/studioapi/sessions/${draft.id}`;
  await post(request, api + '/research-mode', { enabled: false });
  h.answer('收到');
  await post(request, api + '/messages', { text: '你好', researchEnabled: false });
  const s = await idle(request, api);
  const names = (h.calls[0].tools || []).map((tool) => tool.function.name);
  expect(names).toContain('list_simulation_solvers');
  expect(names).toContain('prepare_solver_simulation');
  expect(names).toContain('start_solver_simulation');
  expect(names).not.toContain('fds_simulate');
  h.calls.forEach(plain);
  noResearchFiles(s);
});

test('ordinary mode preserves attachments and quotes through editing, regeneration and tool retry', async ({
  request,
  h,
}) => {
  const draft = await post(request, `${h.url}/studioapi/sessions`),
    api = `${h.url}/studioapi/sessions/${draft.id}`;
  await post(request, api + '/research-mode', { enabled: false });
  const uploaded = await request.post(api + '/uploads', {
    multipart: {
      files: {
        name: 'note.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('only-in-test-fixture'),
      },
    },
  });
  expect(uploaded.status()).toBe(201);
  const attachments = await uploaded.json();
  const data = {
    text: '附件首条普通消息',
    attachments,
    researchEnabled: false,
    requestId: 'one-turn-123',
  };
  await post(request, api + '/messages', data);
  const first = await idle(request, api);
  await post(request, api + '/messages', data);
  expect(h.calls).toHaveLength(1);
  expect(lastUser(h.calls[0])).toContain(attachments[0].path);
  const quote = { messageId: first.messages.at(-1)!.id, text: first.messages.at(-1)!.text };
  await post(request, api + '/messages', {
    text: '结合引用',
    quote,
    attachments,
    researchEnabled: false,
  });
  let s = await idle(request, api);
  const id = s.messages.filter((m) => m.role === 'user').at(-1)!.id;
  await post(request, `${api}/messages/${id}/edit`, {
    text: '修改后的问题',
    researchEnabled: false,
  });
  s = await idle(request, api);
  await post(request, `${api}/tools/${s.messages.at(-1)!.id}/retry`, { researchEnabled: false });
  s = await idle(request, api);
  expect(h.calls).toHaveLength(4);
  for (const c of h.calls.slice(2)) {
    const text = lastUser(c);
    expect(text).toContain(quote.text);
    expect(text).toContain('修改后的问题');
    expect(text).toContain(attachments[0].path);
    expect(c.messages.some((m) => content(m).includes('结合引用'))).toBe(false);
  }
  expect(s.messages.filter((m) => m.role === 'user')).toHaveLength(2);
  h.tool('read', { path: attachments[0].path });
  await post(request, api + '/messages', { text: '请读取测试附件', researchEnabled: false });
  s = await idle(request, api);
  const tool = s.messages.find((m) => m.role === 'tool' && m.name === 'read');
  expect(tool?.text).toContain('only-in-test-fixture');
  h.tool('read', { path: attachments[0].path });
  await post(request, `${api}/tools/${tool!.id}/retry`, { researchEnabled: false });
  s = await idle(request, api);
  expect(s.messages.find((m) => m.id === tool!.id)?.retryStatus).toBe('completed');
  expect(lastUser(h.calls.at(-2)!)).toContain('请重试 read');
  expect(lastUser(h.calls.at(-2)!)).not.toMatch(/^\/research/);
  for (const c of h.calls) plain(c);
  noResearchFiles(s);
});

test('turning off an active research stream actually aborts it and detaches the manager', async ({
  page,
  request,
  h,
}) => {
  await page.goto(h.url);
  const toggle = page.getByRole('switch', { name: '科研流程' });
  await expect(toggle).toBeChecked();
  const api = `${h.url}/studioapi/sessions/${page.url().split('/').at(-1)}`;
  h.hold();
  await post(request, api + '/messages', { text: '实际启动研究以测试关闭', researchEnabled: true });
  await expect.poll(() => h.calls.filter((c) => c.stream).length).toBe(1);
  const active = h.calls.find((c) => c.stream)!;
  const workspace = (await snapshot(request, api)).workspacePath!;
  const brief = join(workspace, 'research/BRIEF.md');
  const original = await readFile(brief, 'utf8');
  expect(original).toContain('实际启动研究以测试关闭');
  expect((active.tools || []).map((t) => t.function.name)).toContain('research_checklist');
  await expect(page.getByRole('button', { name: '研究节点', exact: true })).toBeVisible();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => h.dropped).toBe(1);
  const stopped = await idle(request, api);
  expect(stopped.researchEnabled).toBe(false);
  expect(stopped.question).toBeUndefined();
  expect(existsSync(join(workspace, '.research/controller.lock'))).toBe(false);
  const count = h.calls.length;
  await post(request, api + '/messages', { text: '不要续接上个研究', researchEnabled: false });
  const plainSession = await idle(request, api);
  expect(h.calls).toHaveLength(count + 1);
  plain(h.calls.at(-1)!);
  expect(lastUser(h.calls.at(-1)!)).toBe('不要续接上个研究');
  expect(plainSession.messages.filter((m) => m.role === 'user')).toHaveLength(2);
  expect(await readFile(brief, 'utf8')).toBe(original);
  expect(existsSync(join(workspace, '.research/controller.lock'))).toBe(false);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-inspector', 'closed');
  // Positive control: re-enable in the *same* conversation, then switch off again.
  await toggle.click();
  await expect(toggle).toBeChecked();
  h.hold();
  await post(request, api + '/messages', { text: '再次开启', researchEnabled: true });
  await expect.poll(() => h.calls.length).toBe(count + 2);
  const tools = (c: Call) => (c.tools || []).map((t) => t.function.name).sort();
  expect(tools(h.calls.at(-1)!)).toEqual(tools(active));
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => h.dropped).toBe(2);
});

test('turning off cancels a managed job and scheduled wake without discarding its checklist', async ({
  page,
  request,
  h,
}) => {
  test.skip(process.platform !== 'linux', 'Pi managed process jobs require Linux');
  const s = await post(request, `${h.url}/studioapi/sessions`),
    api = `${h.url}/studioapi/sessions/${s.id}`;
  // This offline job uses no external search providers; do not resolve their optional installs.
  const config = await request.patch(api + '/config/research', {
    data: { childExtensions: [], extraTools: [] },
  });
  expect(config.ok(), await config.text()).toBeTruthy();
  await page.goto(`${h.url}/c/${s.id}`);
  const toggle = page.getByRole('switch', { name: '科研流程' });
  await expect(toggle).toBeChecked();
  const objective = '验证关闭后不会唤醒科研';
  // Use the committed revision returned by the real previous tool, not a synthetic checklist.
  const revision = (c: Call) =>
    JSON.parse(content(c.messages.findLast((m) => m.role === 'tool'))).revision;
  h.tool('research_checklist', { action: 'init', objective });
  h.tool('research_plan', (c) => ({
    expectedRevision: revision(c),
    reason: '验证取消',
    modules: [
      {
        id: 'M1',
        objective,
        skills: ['research-task'],
        criteria: ['观察停止状态'],
        dependencies: [],
      },
    ],
  }));
  h.tool('research_checklist', (c) => ({
    action: 'start',
    moduleId: 'M1',
    expectedRevision: revision(c),
    reason: '开始测试',
  }));
  h.tool('research_job', { action: 'start', moduleId: 'M1', command: 'exec sleep 30' });
  h.tool('research_job', { action: 'wait', wakeAfterSeconds: 4 });
  const running = await post(request, api + '/messages', {
    text: objective,
    researchEnabled: true,
  });
  const dir = running.workspacePath!,
    checkpoint = join(dir, 'checklist.json');
  const control = async () => JSON.parse(await readFile(checkpoint, 'utf8')).control;
  await expect
    .poll(
      async () => {
        const v = await snapshot(request, api);
        const error =
          v.messages.find((m) => m.role === 'tool' && m.status === 'failed')?.text || v.error;
        const c = existsSync(checkpoint) ? await control() : {};
        return error || { state: c.state, scheduled: Number.isFinite(c.wakeAt) };
      },
      { intervals: [50, 100, 200] },
    )
    .toEqual({ state: 'waiting', scheduled: true });
  const waiting = await snapshot(request, api);
  const wakeAt: number = (await control()).wakeAt;
  expect(wakeAt).toBeGreaterThan(Date.now());
  const start = waiting.messages.find(
    (m) => m.name === 'research_job' && m.args?.action === 'start',
  );
  const { id: jobId, status } = JSON.parse(start!.text);
  expect(status).toBe('running');
  await expect(page.locator('.app-shell')).toHaveAttribute('data-inspector', 'open');
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-inspector', 'closed');
  const switched = await snapshot(request, api);
  expect(switched.researchEnabled).toBe(false);
  expect(switched.status).toBe('idle');
  const exit = JSON.parse(await readFile(join(dir, '.research/jobs', jobId, 'exit.json'), 'utf8'));
  expect(exit.status).toBe('cancelled');
  const stopped = await readFile(checkpoint, 'utf8');
  expect(JSON.parse(stopped)).toMatchObject({
    control: { state: 'stopped' },
    modules: [{ id: 'M1' }],
  });
  expect(existsSync(join(dir, '.research/controller.lock'))).toBe(false);
  const count = h.calls.length;
  await post(request, api + '/presentation/visible', { visible: true, viewer: 'stale-panel' });
  expect(
    (await request.post(api + '/presentation/retry', { data: { stageId: 'M1' } })).status(),
  ).toBe(409);
  await post(request, api + '/messages', { text: '/researcher resume', researchEnabled: false });
  await idle(request, api);
  // Observe past the real deadline to catch an uncancelled wake or job-completion callback.
  await delay(Math.max(0, wakeAt - Date.now()) + 250);
  expect(h.calls).toHaveLength(count + 1);
  plain(h.calls.at(-1)!);
  expect(lastUser(h.calls.at(-1)!)).toBe('/researcher resume');
  expect(await readFile(checkpoint, 'utf8')).toBe(stopped);
  const prior = await snapshot(request, api);
  expect(prior.status).toBe('idle');
  // A retry from an old research card must not rewind the new chat or replay the cancelled job.
  const rejected = await request.post(`${api}/tools/${start!.id}/retry`, {
    data: { researchEnabled: false },
  });
  expect(rejected.status()).toBe(409);
  expect(await rejected.json()).toMatchObject({
    error: expect.stringContaining('普通对话中不可用'),
  });
  expect((await snapshot(request, api)).messages).toEqual(prior.messages);
  expect(h.calls).toHaveLength(count + 1);
});

test('steering, stop and host crash never wake the researcher in a plain session', async ({
  request,
  h,
}) => {
  const s = await post(request, `${h.url}/studioapi/sessions`),
    path = `/studioapi/sessions/${s.id}`;
  const send = (text: string) =>
    post(request, h.url + path + '/messages', { text, researchEnabled: false });
  await post(request, h.url + path + '/research-mode', { enabled: false });
  h.hold();
  await send('流式普通消息');
  await expect.poll(() => h.calls.length).toBe(1);
  const queued = await send('/researcher resume');
  expect(queued.messages.at(-1)?.queued).toBe(true);
  h.finish();
  await expect.poll(() => h.calls.length).toBe(2);
  await idle(request, h.url + path);
  expect(lastUser(h.calls[1])).toBe('/researcher resume');
  h.hold();
  await send('停止这次生成');
  await expect.poll(() => h.calls.length).toBe(3);
  await post(request, h.url + path + '/stop');
  await expect.poll(() => h.dropped).toBe(1);
  expect((await idle(request, h.url + path)).messages.some((m) => m.status === 'running')).toBe(
    false,
  );
  h.hold();
  await send('重启前的普通消息');
  await expect.poll(() => h.calls.length).toBe(4);
  await h.restartAfterCrash();
  const restored = await snapshot(request, h.url + path);
  expect(restored.researchEnabled).toBe(false);
  expect(restored.status).toBe('interrupted');
  expect(h.calls).toHaveLength(4);
  await send('重启后的追问');
  noResearchFiles(await idle(request, h.url + path));
  expect(h.calls).toHaveLength(5);
  for (const c of h.calls) plain(c);
  expect(lastUser(h.calls.at(-1)!)).toBe('重启后的追问');
});

test('an unavailable detached-run provider cannot report a successful switch off', async ({
  request,
  h,
}) => {
  const draft = await post(request, h.url + '/studioapi/sessions'),
    id = randomUUID();
  // Simulate a stored native plugin run after the optional plugin was uninstalled.
  // Seed only the stopped, throw-away host; no third-party agent is launched.
  await h.restartAfterCrash(async () => {
    const file = join(h.root, 'data/sessions', draft.id + '.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    const asyncDir = join(h.root, 'native-runs', id);
    await mkdir(asyncDir, { recursive: true });
    await writeFile(join(asyncDir, 'status.json'), JSON.stringify({ runId: id, state: 'running' }));
    saved.phase = 'started';
    saved.subSessions = [
      {
        id,
        toolCallId: 'native-call',
        kind: 'subagent',
        label: '测试任务',
        status: 'running',
        messages: [],
        startedAt: Date.now(),
        asyncRunId: id,
        asyncDir,
      },
    ];
    await writeFile(file, JSON.stringify(saved));
  });
  const api = `${h.url}/studioapi/sessions/${draft.id}`;
  const rejected = await request.post(api + '/research-mode', { data: { enabled: false } });
  expect(rejected.status()).toBe(409);
  expect(await rejected.json()).toMatchObject({
    error: expect.stringContaining('无法停止已有后台子任务'),
  });
  const unchanged = await snapshot(request, api);
  expect(unchanged.researchEnabled).toBe(true);
  expect(unchanged.subSessions).toEqual([
    expect.objectContaining({ asyncRunId: id, status: 'running' }),
  ]);
  expect(h.calls).toHaveLength(0);
});
