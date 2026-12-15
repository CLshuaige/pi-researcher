// Only the model is a fixture. Requests go through the actual Web server, SDK, tools and session files.
import { test as base } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('../', import.meta.url));
interface WireMessage {
  role: string;
  content: string | { type: string; text?: string }[] | null;
}
export interface Call {
  messages: WireMessage[];
  tools?: { function: { name: string } }[];
  stream?: boolean;
}
export function content(m?: WireMessage) {
  return Array.isArray(m?.content)
    ? m.content.map((block) => block.text || '').join('')
    : (m?.content ?? '');
}
export function lastUser(call: Call) {
  return content(call.messages.findLast((m) => m.role === 'user'));
}

// No .env, API keys, real sessions or open ports are inherited from the user's server.
const boot = `
  import { createApp } from './server/app.ts';
  const { app, service } = await createApp(process.env.TEST_ROOT, process.env.GEWU_DATA_DIR);
  const server = app.listen(0, '127.0.0.1', async () => {
    await service.resumeAfterRestart();
    process.send(server.address().port);
  });
  process.on('message', async () => {
    server.close(); server.closeAllConnections(); await service.close(); process.exit(0);
  });`;
async function runHost(root: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', boot], {
    cwd: web,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: {
      PATH: process.env.PATH,
      HOME: root,
      TEST_ROOT: root,
      PORTAL_AUTH_DISABLED: '1', // Isolated loopback fixture; no portal or Redis.
      GEWU_DATA_DIR: join(root, 'data'),
      GEWU_WORKSPACE_DIR: join(root, 'workspaces'),
      PI_CODING_AGENT_DIR: join(root, 'agent'),
      NO_PROXY: '127.0.0.1,localhost',
    },
  });
  let stderr = '';
  child.stderr!.on('data', (b) => {
    stderr = (stderr + b).slice(-2000);
  });
  const done = once(child, 'exit');
  const port = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(15000) }).then(([port]) => port),
    done.then(() => {
      throw new Error(`Test Web host exited before ready: ${stderr}`);
    }),
  ]).catch((error) => {
    child.kill();
    throw error;
  });
  return {
    url: `http://127.0.0.1:${port}`,
    async close(crash = false) {
      if (child.exitCode === null && !child.signalCode) {
        if (crash) child.kill('SIGKILL');
        else child.send('close');
      }
      await done;
    },
  };
}

async function harness() {
  const root = await mkdtemp(join(tmpdir(), 'pi-mode-wire-'));
  const calls: Call[] = [];
  type Args = Record<string, unknown> | ((call: Call) => Record<string, unknown>);
  const actions: ('hold' | { text: string } | { name: string; args: Args })[] = [];
  let pending: (() => void) | undefined;
  let dropped = 0;
  const model = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    let input = '';
    for await (const chunk of req) input += chunk;
    const call = JSON.parse(input) as Call;
    calls.push(call);
    if (!call.stream) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: '开关验证' } }] }),
      );
      return;
    }
    const n = calls.length;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    function chunk(out: ServerResponse, delta: object, finish: string | null = null) {
      out.write(
        'data: ' +
          JSON.stringify({
            id: `chatcmpl-${n}`,
            object: 'chat.completion.chunk',
            model: 'local-probe',
            created: 1,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          '\n\n',
      );
    }
    chunk(res, { role: 'assistant', content: '' });
    const action = actions.shift();
    const finish = () => {
      if (action && action !== 'hold' && 'name' in action) {
        chunk(res, {
          tool_calls: [
            {
              index: 0,
              id: `call_${n}`,
              type: 'function',
              function: {
                name: action.name,
                arguments: JSON.stringify(
                  typeof action.args === 'function' ? action.args(call) : action.args,
                ),
              },
            },
          ],
        });
        chunk(res, {}, 'tool_calls');
      } else {
        chunk(res, { content: action && action !== 'hold' ? action.text : `本地回执 ${n}` });
        chunk(res, {}, 'stop');
      }
      res.end('data: [DONE]\n\n');
    };
    if (action === 'hold') {
      chunk(res, { content: '本地流进行中' });
      pending = finish;
      res.on('close', () => {
        if (!res.writableEnded) dropped++;
        if (pending === finish) pending = undefined;
      });
    } else finish();
  });
  await mkdir(join(root, 'agent'));
  await mkdir(join(root, 'web'));
  await symlink(join(web, '../package'), join(root, 'package'), 'dir');
  await symlink(join(web, 'dist'), join(root, 'web/dist'), 'dir');
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const address = model.address() as AddressInfo;
  await writeFile(
    join(root, 'agent/models.json'),
    JSON.stringify({
      providers: {
        local: {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          api: 'openai-completions',
          apiKey: 'local-fixture-only',
          models: [
            {
              id: 'local-probe',
              name: 'Local probe',
              reasoning: false,
              input: ['text'],
              contextWindow: 65536,
              maxTokens: 4096,
            },
          ],
        },
      },
    }),
  );
  let host = await runHost(root);
  return {
    root,
    calls,
    get url() {
      return host.url;
    },
    get dropped() {
      return dropped;
    },
    hold() {
      actions.push('hold');
    },
    finish() {
      if (!pending) throw new Error('No pending stream');
      pending();
    },
    answer(text: string) {
      actions.push({ text });
    },
    tool(name: string, args: Args) {
      actions.push({ name, args });
    },
    async restartAfterCrash(whileStopped?: () => Promise<void>) {
      await host.close(true);
      await whileStopped?.();
      host = await runHost(root);
    },
    async close() {
      try {
        await host.close();
      } finally {
        model.closeAllConnections();
        await new Promise<void>((r) => model.close(() => r()));
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}
export const test = base.extend<{ h: Awaited<ReturnType<typeof harness>> }>({
  h: async ({}, use) => {
    const h = await harness();
    try {
      await use(h);
    } finally {
      await h.close();
    }
  },
});
