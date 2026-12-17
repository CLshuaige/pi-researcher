import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ResearchService } from '../server/service.ts';
import { SessionStore } from '../server/store.ts';
import { isResearchWaiting } from '../shared/types.ts';

function assertStandaloneTools(active: string[]) {
  assert.ok(!active.includes('fds_simulate'), 'local FDS tool must not be loaded');
  for (const name of [
    'list_simulation_solvers',
    'prepare_solver_simulation',
    'start_solver_simulation',
    'get_solver_simulation_status',
    'get_solver_simulation_result',
    'list_solver_artifacts',
    'read_solver_artifact',
    'stop_solver_simulation',
    'repair_solver_simulation',
    'pdf_text_extract',
    'pptx_export',
    'pptx_text_extract',
    'bio_motif_search',
    'bio_protein_molecular_weight',
    'bio_gff3_stats',
    'bio_peptide_monoisotopic_mass',
    'rdkit_smiles_validate',
    'rdkit_descriptors',
    'bio_reverse_complement',
    'bio_sequence_stats',
    'bio_translate',
    'docx_text_extract',
    'xlsx_to_csv',
    'markdown_to_html',
    'html_to_text',
  ]) assert.ok(active.includes(name), `Missing standalone tool: ${name}`);
}

test('plain turns keep their input at the SDK boundary and cannot wake the researcher', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-mode-'));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const service = new ResearchService(root, join(dir, 'data'));
  service.store.root = root;
  service.store.workspaceRoot = join(dir, 'workspaces');
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(dir, 'agent');
  t.after(async () => {
    await service.close();
    if (agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = agentDir;
    await rm(dir, { recursive: true, force: true });
  });
  const s = service.store.draft();
  assert.equal(s.researchEnabled, true);
  await service.setResearchEnabled(s, false);
  const observe = t.mock.method(service.presentation, 'observe', async () => {});
  const name = t.mock.method(service, 'prepareName', async () => {});
  const calls: { text: string; expand?: boolean; steer?: string }[] = [];
  const ensure = service.bridge.ensure.bind(service.bridge);
  const open = t.mock.method(
    service.bridge,
    'ensure',
    async (...args: Parameters<typeof ensure>) => {
      const live = await ensure(...args);
      if (calls.length === 0) {
        assert.equal(live.session.extensionRunner.getCommand('research'), undefined);
        assertStandaloneTools(live.session.getActiveToolNames());
        assert.ok(live.session.extensionRunner.getCommand('tools'));
        assert.deepEqual(
          live.session.resourceLoader.getSkills().skills.map((skill) => skill.name).sort(),
          ['calculix', 'fds', 'meep', 'openfoam', 'slides', 'su2'],
        );
        assert.match(live.session.systemPrompt, /Research workflow is off/);
        t.mock.method(
          live.session,
          'prompt',
          async (
            text: string,
            opts?: { expandPromptTemplates?: boolean; streamingBehavior?: string },
          ) => {
            calls.push({
              text,
              expand: opts?.expandPromptTemplates,
              steer: opts?.streamingBehavior,
            });
          },
        );
      }
      return live;
    },
  );
  await service.send(s, '普通消息\n第二行');
  await service.send(s, '/researcher resume');
  const live = await ensure(s);
  const streaming = t.mock.getter(live.session, 'isStreaming', () => true);
  await service.send(s, '/research -- 原文');
  streaming.mock.restore();
  await service.stop(s);
  assert.deepEqual(
    calls.map((c) => [c.text, c.expand, c.steer]),
    [
      ['普通消息\n第二行', false, undefined],
      ['/researcher resume', false, undefined],
      ['/research -- 原文', false, 'steer'],
    ],
  );
  await assert.rejects(service.command(s, 'resume'), /科研流程已关闭/);
  assert.equal(name.mock.callCount(), 0);
  assert.equal(observe.mock.callCount(), 0);
  assert.equal(existsSync(join(service.store.workspace(s.id), '.research')), false);
  s.workflow.control = { state: 'waiting' };
  assert.equal(isResearchWaiting(s), false);
  s.status = 'running';
  service.store.save(s);
  const restored = new SessionStore(service.store.dataDir).get(s.id);
  assert.equal(restored.researchEnabled, false);
  assert.equal(restored.resumeOnRestart, undefined);
  open.mock.restore();
  await service.setResearchEnabled(s, true);
  assert.equal(s.messages.filter((m) => m.role === 'user').length, 3);
  // A normal research send still dispatches the registered slash command.
  const research = await ensure(s);
  assert.notEqual(research.session, live.session);
  assertStandaloneTools(research.session.getActiveToolNames());
  assert.ok(research.session.resourceLoader.getSkills().skills.some((skill) => skill.name === 'slides'));
  assert.ok(research.session.extensionRunner.getCommand('research'));
  t.mock.method(
    research.session,
    'prompt',
    async (
      text: string,
      opts?: { expandPromptTemplates?: boolean; streamingBehavior?: string },
    ) => {
      calls.push({ text, expand: opts?.expandPromptTemplates, steer: opts?.streamingBehavior });
    },
  );
  await service.bridge.send(s, { role: 'user', id: 'next', timestamp: 1, text: '研究问题' });
  assert.deepEqual(calls.at(-1), { text: '/research -- 研究问题', expand: true, steer: undefined });
  await service.setResearchEnabled(s, false);
  assert.equal(calls.at(-1)?.text, '/research stop');
  const plainAgain = (await ensure(s)).session;
  assert.equal(plainAgain.extensionRunner.getCommand('research'), undefined);
  assertStandaloneTools(plainAgain.getActiveToolNames());
  assert.ok(!plainAgain.getActiveToolNames().includes('research_checklist'));
});
