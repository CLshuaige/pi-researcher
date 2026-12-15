import { readableError } from '../shared/errors.ts';
import { readModelConfiguration, readUserSettings, writeUserSettings } from './user-settings.ts';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import archiver from 'archiver';
import { createReadStream, existsSync, rmSync } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ResearchService } from './service.ts';
import { legacyOwner, ownedBy } from './store.ts';
import { API_PREFIX, portalAuth } from './portal-auth.ts';
import {
  displayFilename,
  flattenFiles,
  isVisiblePath,
  listArtifacts,
  safePath,
  resolveFileReference,
} from './files.ts';
import type { Attachment, ModelOption } from '../shared/types.ts';
import { parseCapabilities, parseQuote, parseQuotes } from './messages.ts';
import {
  syncRuntimeConfig,
  CONFIG_KEYS,
  readAllConfigs,
  readConfig,
  writeWorkspaceConfig,
  removeWorkspaceConfig,
  hasWorkspaceOverride,
  type ConfigKey,
} from './config.ts';
import { parseTags, queryAdditions, queryAddedSkills, queryTools, readToolCatalog } from './tool-catalog.ts';
import { readSkillCatalog } from '../../package/extensions/catalog/core.ts';
import { ensureToolEnv, findManifestsSync, toolEnvStatus } from '../../package/extensions/shared/tool-env.ts';

const defaultResearchModel = 'blsc/Kimi-K3.1-Pro';

async function readModelOptions(root: string): Promise<ModelOption[]> {
  const config = await readModelConfiguration(root);
  return Object.entries(config.providers || {}).flatMap(([provider, value]) =>
    ((value as { models?: Omit<ModelOption, 'provider'>[] }).models || []).map(
      ({ id, name, reasoning }) => ({ id, provider, name, reasoning }),
    ),
  );
}

function preferredResearchModel(models: ModelOption[]) {
  const ids = models.map(({ provider, id }) => `${provider}/${id}`);
  return ids.includes(defaultResearchModel) ? defaultResearchModel : ids[0] || '';
}

export async function createApp(root: string, dataDir: string) {
  const service = new ResearchService(root, dataDir);
  service.store.root = root;
  if (process.env.GEWU_WORKSPACE_DIR)
    service.store.workspaceRoot = resolve(root, process.env.GEWU_WORKSPACE_DIR);
  await service.init();
  const app = express();
  app.disable('x-powered-by');
  // 反向代理（含 dev 代理的 changeOrigin）会改写甚至抹掉端口，所以同源只看主机名。
  // 内网主机的页面视为自己人；公网页面仍拦，drive-by 写请求这层防护保持不变。
  const extraOrigins = (process.env.API_ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const hostOf = (value: string) => {
    const normalized = /^https?:\/\//i.test(value) ? value : `http://${value}`;
    try {
      return new URL(normalized).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch {
      return '';
    }
  };
  const isPrivateHost = (hostname: string) =>
    /^(127\.|localhost|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname);
  const extraHosts = extraOrigins.map(hostOf);
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin) {
      const originHost = hostOf(origin);
      const selfHosts = [req.get('host'), req.get('x-forwarded-host')]
        .filter(Boolean)
        .map((value) => hostOf(String(value)));
      const allowed =
        !!originHost &&
        (selfHosts.includes(originHost) ||
          isPrivateHost(originHost) ||
          extraOrigins.includes(origin) ||
          extraHosts.includes(originHost));
      if (!allowed) return res.status(403).json({ error: '仅接受同源请求' });
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        return res.status(204).end();
      }
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  const auth = portalAuth();
  if (auth.enforced) {
    // 升级前的会话文件没有 userId，不给归属人就会全体不可见，容易被误判成数据被删。
    const unowned = [...service.store.sessions.values()].filter((s) => !s.userId).length;
    if (unowned && !legacyOwner())
      console.warn(
        `门户鉴权已开启：${unowned} 条历史研究记录暂无归属，需要显示请设 GEWU_DEFAULT_OWNER=<门户 user_id>`,
      );
  }
  app.use(auth.middleware);
  app.use(express.json({ limit: '20mb' }));
  const uploadDir = join(dataDir, 'upload-temp');
  await mkdir(uploadDir, { recursive: true });
  const upload = multer({ dest: uploadDir, limits: { fileSize: 32 * 1024 * 1024, files: 10 } });
  // 归属过滤交给 store：所有 /studioapi/sessions/:id/* 都从 session(req) 取会话，别人的记录一律“会话不存在”。
  const owner = (req: Request) => (auth.enforced ? auth.user(req) ?? undefined : undefined);
  const session = (req: Request) => service.store.get(String(req.params.id), owner(req));
  app.get(`${API_PREFIX}/research-examples`, async (_req, res) => {
    const examples = JSON.parse(
      await readFile(join(root, 'package/config/research-examples.json'), 'utf8'),
    );
    res.set('Cache-Control', 'no-store').json(examples);
  });
  // 工具目录：只读展示（中文名称/简介/标签），支持关键词模糊搜索、标签与分类筛选、分页。
  app.get(`${API_PREFIX}/tools`, async (req, res) => {
    try {
      const catalog = await readToolCatalog(root);
      res.set('Cache-Control', 'no-store').json(
        queryTools(catalog.tools, {
          q: typeof req.query.q === 'string' ? req.query.q : '',
          tags: parseTags(req.query.tag),
          category: typeof req.query.category === 'string' ? req.query.category : undefined,
          page: req.query.page,
          pageSize: req.query.pageSize,
          root,
        }),
      );
    } catch (error) {
      res.status(500).json({ error: readableError(error) });
    }
  });
  // 新增技能目录：只返回本分支新增的 skill（added=true），支持分页、模糊搜索与标签筛选。
  app.get(`${API_PREFIX}/skills`, async (req, res) => {
    try {
      const catalog = await readSkillCatalog(root);
      res.set('Cache-Control', 'no-store').json(
        queryAddedSkills(catalog.skills, {
          q: typeof req.query.q === 'string' ? req.query.q : '',
          tags: parseTags(req.query.tag),
          category: typeof req.query.category === 'string' ? req.query.category : undefined,
          page: req.query.page,
          pageSize: req.query.pageSize,
          root,
        }),
      );
    } catch (error) {
      res.status(500).json({ error: readableError(error) });
    }
  });
  // 新增能力目录：只返回本分支新增的 skill 与 tool（目录里 added=true 的条目），独立于 /tools、/skills。
  app.get(`${API_PREFIX}/additions`, async (req, res) => {
    try {
      const [tools, skills] = await Promise.all([readToolCatalog(root), readSkillCatalog(root)]);
      res.set('Cache-Control', 'no-store').json(
        queryAdditions(
          { tools: tools.tools, skills: skills.skills },
          {
            q: typeof req.query.q === 'string' ? req.query.q : '',
            tags: parseTags(req.query.tag),
            category: typeof req.query.category === 'string' ? req.query.category : undefined,
            kind:
              req.query.kind === 'tool' || req.query.kind === 'skill' ? req.query.kind : undefined,
            page: req.query.page,
            pageSize: req.query.pageSize,
            root,
          },
        ),
      );
    } catch (error) {
      res.status(500).json({ error: readableError(error) });
    }
  });
  // 工具环境：.pi/tool-envs 下各 Python 工具环境的状态与手动安装（首次调用工具时也会自动安装）。
  app.get(`${API_PREFIX}/tool-envs`, async (_req, res) => {
    try {
      const items = findManifestsSync(root).map((manifest) => ({
        extension: manifest.extension,
        modules: manifest.modules,
        ...toolEnvStatus(root, manifest),
      }));
      res.set('Cache-Control', 'no-store').json({ items, total: items.length });
    } catch (error) {
      res.status(500).json({ error: readableError(error) });
    }
  });
  app.post(`${API_PREFIX}/tool-envs/:env/install`, async (req, res) => {
    try {
      const manifest = findManifestsSync(root).find((item) => item.env === req.params.env);
      if (!manifest) return res.status(404).json({ error: `未知的工具环境：${req.params.env}` });
      const result = await ensureToolEnv(root, manifest, { force: req.body?.force === true });
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: readableError(error) });
    }
  });
  app.get(`${API_PREFIX}/settings/user`, async (req, res) =>
    res.json(await readUserSettings(root, dataDir, owner(req)?.userId)),
  );
  app.put(`${API_PREFIX}/settings/user`, async (req, res) => {
    const result = await writeUserSettings(root, dataDir, req.body, owner(req)?.userId);
    await service.bridge.refreshModels();
    res.json(result);
  });
  app.get(`${API_PREFIX}/health`, async (_req, res) => {
    // Check whether pi CLI is available
    let piAvailable = false;
    try {
      const { execFile } = await import('node:child_process');
      piAvailable = await new Promise<boolean>((resolvePromise) => {
        execFile('pi', ['--version'], { timeout: 5000 }, (err) => resolvePromise(!err));
      });
    } catch {
      /* pi not found */
    }
    // Load available models from models.json
    let models: ModelOption[] = [];
    try {
      models = await readModelOptions(root);
    } catch {
      /* models.json not available */
    }
    res.json({
      ok: true,
      piVersion: '1.4.0',
      piAvailable,
      configured: (await readUserSettings(root, dataDir)).providers.some((p) => p.configured),
      model: preferredResearchModel(models),
      models,
    });
  });
  app.get(`${API_PREFIX}/auth/me`, (req, res) => {
    const user = auth.user(req);
    if (!user) return res.status(401).json({ error: 'Not authenticated' });
    res.json({
      user_id: user.userId,
      account: user.account,
      nickname: user.nickname,
      user_key: user.userKey,
    });
  });
  app.get(`${API_PREFIX}/sessions`, (req, res) => res.json(service.store.list(owner(req))));
  // Synchronous draft selection is serialized before any configuration I/O.
  app.post(`${API_PREFIX}/sessions`, async (req, res) => {
    const who = owner(req);
    const s = await service.exclusive('draft', async () => {
      const draft = service.store.draft(who);
      if (!draft.model || draft.revision === 0) {
        const model = preferredResearchModel(await readModelOptions(root));
        // A revision-zero draft has never been edited, including drafts created before these defaults.
        if (!draft.model || draft.revision === 0) draft.model = model;
        if (draft.revision === 0) draft.thinkingLevel = 'high';
        service.store.save(draft);
      }
      return draft;
    });
    res.json(service.store.public(s));
  });
  app.get(`${API_PREFIX}/sessions/:id`, (req, res) => res.json(service.store.public(session(req))));
  app.patch(`${API_PREFIX}/sessions/:id`, async (req, res) => {
    const s = session(req);
    const title = String(req.body.title || '')
      .trim()
      .slice(0, 80);
    if (!title) return res.status(400).json({ error: '标题不能为空' });
    await service.exclusive(s.id, () => service.rename(s, title));
    res.json(service.store.public(s));
  });
  app.delete(`${API_PREFIX}/sessions/:id`, async (req, res) => {
    const id = String(req.params.id);
    const s = service.store.sessions.get(id);
    const who = owner(req);
    if (s && who && !ownedBy(s, who)) return res.status(404).json({ error: '会话不存在' });
    if (s) await service.exclusive(id, () => service.remove(s));
    else if (/^[a-zA-Z0-9-]+$/.test(id))
      rmSync(join(service.store.dataDir, 'sessions', `${id}.json`), { force: true });
    res.json({ ok: true });
  });
  app.get(`${API_PREFIX}/sessions/:id/events`, (req, res) => {
    const s = session(req);
    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = () =>
      res.write(
        `id: ${s.revision}\nevent: snapshot\ndata: ${JSON.stringify(service.store.public(s))}\n\n`,
      );
    send();
    const off = service.subscribe(s.id, send);
    // Opening a session drives presentation generation so boards interrupted by a restart
    // self-heal without needing the panel open or a manual retry.
    void service.presentation.observe(s).catch(() => {});
    void service.presentation
      .state(s)
      .then((state) => {
        if (!res.destroyed) res.write(`event: presentation\ndata: ${JSON.stringify(state)}\n\n`);
      })
      .catch(() => {});
    const offPresentation = service.presentation.subscribe(s.id, (state) =>
      res.write(`event: presentation\ndata: ${JSON.stringify(state)}\n\n`),
    );
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000);
    req.on('close', () => {
      void service.presentation
        .visible(s, false, String(req.query.viewer || 'default'))
        .catch(() => {});
      clearInterval(heartbeat);
      off();
      offPresentation();
    });
  });
  app.get(`${API_PREFIX}/sessions/:id/presentation`, async (req, res) =>
    res.json(await service.presentation.state(session(req))),
  );
  app.post(`${API_PREFIX}/sessions/:id/presentation/visible`, async (req, res) => {
    await service.presentation.visible(
      session(req),
      req.body.visible === true,
      String(req.body.viewer || 'default'),
    );
    res.json(await service.presentation.state(session(req)));
  });
  app.post(`${API_PREFIX}/sessions/:id/presentation/retry`, async (req, res) => {
    const s = session(req);
    if (req.body.stageId && !s.workflow.nodes.some((node) => node.id === req.body.stageId))
      return res.status(400).json({ error: '研究阶段不存在' });
    await service.presentation.retry(s, req.body.stageId);
    res.json(await service.presentation.state(s));
  });
  app.get(`${API_PREFIX}/sessions/:id/presentation/:stageId`, async (req, res) => {
    res
      .set('Cache-Control', 'no-store')
      .json(
        await service.presentation.document(
          session(req),
          String(req.params.stageId),
          typeof req.query.version === 'string' ? req.query.version : undefined,
          req.query.preview === '1',
        ),
      );
  });
  async function checkedAttachments(sid: string, raw: unknown): Promise<Attachment[]> {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > 10)
      throw Object.assign(new Error('附件格式无效'), { status: 400 });
    const result: Attachment[] = [];
    for (const a of raw) {
      if (
        !a ||
        typeof a.path !== 'string' ||
        !a.path.startsWith('inputs/') ||
        !/^[a-zA-Z0-9-]+$/.test(a.id) ||
        !a.path
          .split('/')
          .pop()
          ?.startsWith(a.id + '-')
      )
        throw Object.assign(new Error('附件无效'), { status: 400 });
      const path = await safePath(service.store.workspace(sid), a.path);
      const info = await stat(path);
      if (!info.isFile()) throw Object.assign(new Error('附件不是文件'), { status: 400 });
      result.push({
        id: a.id,
        path: a.path,
        name: a.path
          .split('/')
          .pop()!
          .slice(a.id.length + 1),
        size: info.size,
      });
    }
    return result;
  }
  const textOf = (body: unknown) => {
    const text = (body as { text?: unknown })?.text;
    if (typeof text !== 'string' || text.length > 50000)
      throw Object.assign(new Error('消息格式无效或超过长度限制'), { status: 400 });
    return text.trim();
  };
  app.post(`${API_PREFIX}/sessions/:id/commands`, async (req, res) => {
    const s = session(req);
    if (typeof req.body.command !== 'string' || req.body.command.length > 12000)
      return res.status(400).json({ error: '研究命令格式无效' });
    await service.exclusive(s.id, () => service.command(s, req.body.command));
    res.json(service.store.public(s));
  });
  // 通用斜杠命令（/tools、/engine、/research …），由 pi 的命令处理器执行。
  app.post(`${API_PREFIX}/sessions/:id/slash`, async (req, res) => {
    const s = session(req);
    if (typeof req.body.command !== 'string')
      return res.status(400).json({ error: '命令格式无效' });
    await service.exclusive(s.id, () => service.slash(s, req.body.command));
    res.json(service.store.public(s));
  });
  function checkResearchMode(expected: unknown, actual: boolean) {
    if (expected !== undefined && expected !== actual)
      throw Object.assign(new Error('科研流程开关已在其他窗口更改，请确认后重新发送'), { status: 409 });
  }
  app.post(`${API_PREFIX}/sessions/:id/research-mode`, async (req, res) => {
    const s = session(req);
    const enabled = req.body.enabled;
    if (typeof enabled !== 'boolean') return res.status(400).json({ error: '科研流程开关必须是布尔值' });
    await service.exclusive(s.id, () => service.setResearchEnabled(s, enabled));
    res.json(service.store.public(s));
  });
  app.post(`${API_PREFIX}/sessions/:id/messages`, async (req, res) => {
    const s = session(req);
    const text = textOf(req.body);
    const requestId = req.body.requestId ?? randomUUID();
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(requestId))
      return res.status(400).json({ error: '缺少有效的消息请求编号' });
    await service.exclusive(s.id, async () => {
      if (s.messages.some((m) => m.role === 'user' && m.requestId === requestId)) return;
      checkResearchMode(req.body.researchEnabled, s.researchEnabled);
      const files = await checkedAttachments(s.id, req.body.attachments);
      if (!text && !files.length)
        throw Object.assign(new Error('请输入消息或添加附件'), { status: 400 });
      const quotes = parseQuotes(req.body.quotes, s.messages);
      const quote = quotes?.length ? undefined : parseQuote(req.body.quote, s.messages);
      const capabilities = await parseCapabilities(root, req.body.capabilities);
      return service.send(s, text, files, quote, quotes, requestId, capabilities);
    });
    res.status(202).json(service.store.public(s));
  });
  app.post(`${API_PREFIX}/sessions/:id/stop`, async (req, res) => {
    const s = session(req);
    await service.exclusive(s.id, () => service.stop(s));
    res.json(service.store.public(s));
  });
  app.post(`${API_PREFIX}/sessions/:id/messages/:messageId/edit`, async (req, res) => {
    const s = session(req);
    const text = textOf(req.body);
    if (!text) return res.status(400).json({ error: '消息不能为空' });
    await service.exclusive(s.id, async () => {
      checkResearchMode(req.body?.researchEnabled, s.researchEnabled);
      return service.edit(s, String(req.params.messageId), text);
    });
    res.status(202).json(service.store.public(s));
  });
  app.post(`${API_PREFIX}/sessions/:id/tools/:toolId/retry`, async (req, res) => {
    const s = session(req);
    const instructions = req.body?.instructions;
    if (
      instructions !== undefined &&
      (typeof instructions !== 'string' || instructions.length > 12000)
    )
      throw Object.assign(new Error('重试补充说明必须为不超过 12000 字符的文本'), { status: 400 });
    await service.exclusive(s.id, async () => {
      checkResearchMode(req.body?.researchEnabled, s.researchEnabled);
      return service.retry(s, String(req.params.toolId), instructions);
    });
    res.status(202).json(service.store.public(s));
  });
  app.post(`${API_PREFIX}/sessions/:id/questions/:questionId`, (req, res) => {
    const s = session(req);
    const value = String(req.body.value || '').slice(0, 12000);
    service.bridge.answer(s, String(req.params.questionId), value);
    res.json({ ok: true });
  });
  // Model and thinking level control
  app.post(`${API_PREFIX}/sessions/:id/model`, async (req, res) => {
    const s = session(req);
    const model = String(req.body.model || '');
    if (!model) return res.status(400).json({ error: '模型不能为空' });
    try {
      await service.exclusive(s.id, () => service.setModel(s, model));
      res.json(service.store.public(s));
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });
  app.post(`${API_PREFIX}/sessions/:id/thinking-level`, async (req, res) => {
    const s = session(req);
    const level = String(req.body.level || '');
    if (!level) return res.status(400).json({ error: '思考强度不能为空' });
    try {
      await service.setThinkingLevel(s, level as any);
      res.json(service.store.public(s));
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });
  app.post(
    `${API_PREFIX}/sessions/:id/uploads`,
    (req, _res, next) => {
      session(req);
      next();
    },
    upload.array('files', 10),
    async (req, res) => {
      const s = session(req);
      const files = await service.exclusive(s.id, async () => {
        const workspace = service.store.workspace(s.id);
        const templates = req.query.kind === 'templates';
        const folder = templates ? 'templates' : 'inputs';
        await mkdir(join(workspace, folder), { recursive: true });
        const target = await safePath(workspace, folder);
        const files: Attachment[] = [];
        for (const f of (req.files || []) as Express.Multer.File[]) {
          // Multer decodes multipart names as latin1; browser File names are UTF-8.
          const decoded = Buffer.from(f.originalname, 'latin1').toString('utf8');
          const name =
            decoded
              .replace(/[\\/\x00-\x1f]/g, '_')
              .replace(/^\.+/, '')
              .slice(0, 150) || 'attachment';
          const id = randomUUID();
          const filename = templates ? name : `${id}-${name}`;
          const path = `${folder}/${filename}`;
          if (!isVisiblePath(path))
            throw Object.assign(new Error('不支持此附件名'), { status: 400 });
          await rename(f.path, join(target, filename));
          files.push({ id, name, path, size: f.size });
        }
        if (!templates && s.phase === 'draft') {
          s.draftAttachments = [...(s.draftAttachments || []), ...files];
          service.store.save(s);
        }
        await service.refresh(s);
        return files;
      });
      res.status(201).json(files);
    },
  );
  app.get(`${API_PREFIX}/sessions/:id/files/resolve`, async (req, res) => {
    const s = session(req);
    const path = await resolveFileReference(
      service.store.workspace(s.id),
      String(req.query.path || ''),
    );
    res.json({ path, name: displayFilename(path) });
  });
  app.get(`${API_PREFIX}/sessions/:id/files/preview`, async (req, res, next) => {
    const s = session(req);
    const path = await resolveFileReference(
      service.store.workspace(s.id),
      String(req.query.path || ''),
    );
    // Image files: serve inline for preview
    if (/\.(png|jpe?g|gif|webp|pdf)$/i.test(path)) {
      const target = await safePath(service.store.workspace(s.id), path);
      // Express 5 sendFile 404s on non-ASCII paths; stream the file instead.
      const info = await stat(target);
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(displayFilename(path))}`);
      res.setHeader('Content-Length', info.size);
      res.type(displayFilename(path));
      createReadStream(target).on('error', next).pipe(res);
      return;
    }
    const full = await safePath(service.store.workspace(s.id), path);
    const info = await stat(full);
    if (!info.isFile() || info.size > 16 * 1024 * 1024)
      return res.status(415).json({ error: '此文件请下载后查看（预览上限 16 MB）' });
    const buffer = await readFile(full);
    if (buffer.includes(0)) return res.status(415).json({ error: '此文件请下载后查看' });
    res.json({ text: buffer.toString('utf8') });
  });
  app.put(`${API_PREFIX}/sessions/:id/files/content`, async (req, res) => {
    const s = session(req);
    const path = String(req.query.path || '');
    if (
      !/\.(md|markdown|txt|json|jsonl|yaml|yml|toml|py|ts|tsx|js|jsx|sh|csv|css|html|xml|sql)$/i.test(
        path,
      ) ||
      typeof req.body.text !== 'string'
    )
      return res.status(400).json({ error: '不支持编辑此文件' });
    if (Buffer.byteLength(req.body.text, 'utf8') > 16 * 1024 * 1024)
      return res.status(413).json({ error: '文本文件上限为 16 MB' });
    const target = await safePath(service.store.workspace(s.id), path);
    if (!(await stat(target)).isFile()) return res.status(400).json({ error: '请选择文件' });
    await writeFile(target, req.body.text, 'utf8');
    await service.refresh(s);
    res.json({ ok: true });
  });
  app.get(`${API_PREFIX}/sessions/:id/files/download`, async (req, res, next) => {
    const s = session(req);
    const workspace = service.store.workspace(s.id);
    const path = String(req.query.path || '');
    if (path) {
      const resolved = await resolveFileReference(workspace, path);
      const target = await safePath(workspace, resolved);
      const info = await stat(target);
      if (info.isFile()) {
        // Express 5 sendFile/download 404s on non-ASCII paths; stream instead.
        const name = displayFilename(resolved);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        );
        res.setHeader('Content-Length', info.size);
        res.type(name);
        createReadStream(target).on('error', next).pipe(res);
        return;
      }
    }
    const tree = await listArtifacts(workspace);
    const files = flattenFiles(tree).filter((f) => !path || f.path.startsWith(path + '/'));
    res.attachment(
      (path ? path.split('/').pop() : s.title.replace(/[\\/\x00-\x1f]/g, '_').slice(0, 70)) +
        '.zip',
    );
    const zip = archiver('zip', { zlib: { level: 6 } });
    zip.on('error', (error) => {
      if (!res.headersSent) res.status(500).json({ error: error.message });
      else res.destroy(error);
    });
    res.on('close', () => zip.abort());
    zip.pipe(res);
    for (const file of files) {
      const full = await safePath(workspace, file.path);
      zip.file(full, { name: file.path });
    }
    await zip.finalize();
  });
  app.post(`${API_PREFIX}/sessions/:id/files/delete`, async (req, res) => {
    const s = session(req);
    const workspace = service.store.workspace(s.id);
    const path = String(req.body.path || '');
    if (!path) return res.status(400).json({ error: '路径不能为空' });
    try {
      const target = await safePath(workspace, path);
      const { rm } = await import('node:fs/promises');
      await rm(target, { recursive: true });
      await service.refresh(s);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });
  // ── Configuration API ──────────────────────────────────────────
  // Read effective config for a session (workspace override > package default)
  app.get(`${API_PREFIX}/sessions/:id/config`, async (req, res) => {
    const s = session(req);
    const ws = service.store.workspace(s.id);
    const configs = await readAllConfigs(root, ws);
    const overrides: Record<string, boolean> = {};
    for (const key of CONFIG_KEYS) overrides[key] = hasWorkspaceOverride(ws, key);
    res.json({ configs, overrides });
  });
  // Read a single config key
  app.get(`${API_PREFIX}/sessions/:id/config/:key`, async (req, res) => {
    const s = session(req);
    const key = String(req.params.key) as ConfigKey;
    if (!CONFIG_KEYS.includes(key)) return res.status(400).json({ error: `未知的配置项：${key}` });
    const ws = service.store.workspace(s.id);
    const value = await readConfig(root, ws, key);
    const overridden = hasWorkspaceOverride(ws, key);
    res.json({ key, value, overridden });
  });
  // Write (patch) a workspace-level config override
  app.route(`${API_PREFIX}/sessions/:id/config/:key`).put(saveConfig).patch(saveConfig);
  async function saveConfig(req: Request, res: Response) {
    const s = session(req);
    const key = String(req.params.key) as ConfigKey;
    if (!CONFIG_KEYS.includes(key)) return res.status(400).json({ error: `未知的配置项：${key}` });
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
      return res.status(400).json({ error: '配置必须是 JSON 对象' });
    const value = await service.exclusive(s.id, async () => {
      const ws = service.store.workspace(s.id);
      const value =
        req.method === 'PATCH' ? { ...(await readConfig(root, ws, key)), ...req.body } : req.body;
      if (key === 'research-modules') await syncRuntimeConfig(root, ws, value);
      await writeWorkspaceConfig(ws, key, value);
      if (key === 'research-modules') {
        await service.presentation.setEnabled(
          s,
          (value.presentation as { enabled?: boolean } | undefined)?.enabled ?? true,
        );
        await service.bridge.settingsChanged(s, value);
      }
      return value;
    });
    res.json({ key, value, overridden: true });
  }
  // Remove workspace override → revert to default
  app.delete(`${API_PREFIX}/sessions/:id/config/:key`, async (req, res) => {
    const s = session(req);
    const key = String(req.params.key) as ConfigKey;
    if (!CONFIG_KEYS.includes(key)) return res.status(400).json({ error: `未知的配置项：${key}` });
    const value = await service.exclusive(s.id, async () => {
      const ws = service.store.workspace(s.id);
      await removeWorkspaceConfig(ws, key);
      if (key === 'research-modules') await syncRuntimeConfig(root, ws);
      const value = await readConfig(root, ws, key);
      if (key === 'research-modules') {
        await service.presentation.setEnabled(
          s,
          (value.presentation as { enabled?: boolean } | undefined)?.enabled ?? true,
        );
        await service.bridge.settingsChanged(s, value);
      }
      return value;
    });
    res.json({ key, value, overridden: false });
  });
  app.use(API_PREFIX, (_req, res) => res.status(404).json({ error: '接口不存在' }));
  const dist = join(root, 'web/dist');
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get('/{*splat}', (_req, res) => res.sendFile(resolve(dist, 'index.html')));
  }
  app.use(
    (
      error: Error & { status?: number; code?: string },
      _req: Request,
      res: Response,
      _next: NextFunction,
    ) => {
      const status =
        error.status ||
        (error.code === 'ENOENT' ? 404 : error instanceof multer.MulterError ? 400 : 500);
      let message = error.message;
      for (const [key, value] of Object.entries(process.env))
        if (/KEY|TOKEN|SECRET|PASSWORD/.test(key) && value && value.length > 6)
          message = message.split(value).join('[redacted]');
      if (!res.headersSent) res.status(status).json({ error: readableError(message) });
    },
  );
  return { app, service };
}
