/**
 * SciToolWorld remote solver API client.
 *
 * The five open-source solvers (FDS, CalculiX, SU2, OpenFOAM and Meep) share one
 * job-oriented HTTP API. This extension registers the nine model tools from the
 * handover package (`tool-definitions.json` / `http-routes.json`) and forwards each
 * tool call to the API at `SOLVER_API_BASE` (default http://127.0.0.1:8091).
 *
 * All solver execution goes through this remote service, including FDS: the local
 * `fds_simulate` extension is kept in the repository for reference/tests but is no
 * longer loaded by the runtime. No Shell command is ever constructed from tool
 * arguments: the model only passes structured solver parameters and input files.
 */
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export const SOLVER_TOOL_IDS = [
  'list_simulation_solvers',
  'prepare_solver_simulation',
  'start_solver_simulation',
  'get_solver_simulation_status',
  'get_solver_simulation_result',
  'list_solver_artifacts',
  'read_solver_artifact',
  'stop_solver_simulation',
  'repair_solver_simulation',
] as const;

export type SolverToolId = (typeof SOLVER_TOOL_IDS)[number];

export const SOLVER_NAMES = ['fds', 'calculix', 'su2', 'openfoam', 'meep'] as const;
export type SolverName = (typeof SOLVER_NAMES)[number];

export const DEFAULT_SOLVER_API_BASE = 'http://127.0.0.1:8091';
const DEFAULT_TIMEOUT_MS = 120_000;

export const SOLVER_ROUTES: Record<
  SolverToolId,
  { method: 'GET' | 'POST'; path: string }
> = {
  list_simulation_solvers: { method: 'GET', path: '/api/v1/solvers' },
  prepare_solver_simulation: { method: 'POST', path: '/api/v1/simulations/prepare' },
  start_solver_simulation: { method: 'POST', path: '/api/v1/simulations' },
  get_solver_simulation_status: { method: 'GET', path: '/api/v1/simulations/{run_id}' },
  get_solver_simulation_result: { method: 'GET', path: '/api/v1/simulations/{run_id}/result' },
  list_solver_artifacts: { method: 'GET', path: '/api/v1/simulations/{run_id}/files' },
  read_solver_artifact: {
    method: 'GET',
    path: '/api/v1/simulations/{run_id}/content?path={path}',
  },
  stop_solver_simulation: { method: 'POST', path: '/api/v1/simulations/{run_id}/stop' },
  repair_solver_simulation: { method: 'POST', path: '/api/v1/simulations/{run_id}/repair' },
};

export interface SolverCallOptions {
  tool: SolverToolId | string;
  args?: Record<string, unknown>;
  /** Explicit base URL; overrides SOLVER_API_BASE for tests or advanced callers. */
  baseUrl?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam replacing global fetch. */
  fetch?: typeof fetch;
}

export interface SolverCallResult {
  ok: boolean;
  httpStatus?: number;
  method?: string;
  path?: string;
  data?: unknown;
  error?: string;
  durationMs: number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function resolveSolverApiBase(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = (explicit?.trim() || env.SOLVER_API_BASE?.trim() || DEFAULT_SOLVER_API_BASE).trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      `求解服务地址无效：${raw}。请将 SOLVER_API_BASE 设置为可访问的求解 API 地址，例如 http://127.0.0.1:8091`,
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`求解服务地址必须使用 http 或 https：${raw}`);
  }
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/+$/, '');
}

export interface BuiltSolverRequest {
  method: 'GET' | 'POST';
  path: string;
  body?: string;
}

/** Turn tool arguments into the route, URL-encoded path parameters and JSON body. */
export function buildSolverRequest(
  tool: string,
  args: Record<string, unknown> = {},
): BuiltSolverRequest {
  if (!Object.hasOwn(SOLVER_ROUTES, tool)) throw new Error(`未知求解器工具：${tool}`);
  const route = SOLVER_ROUTES[tool as SolverToolId];
  let path = route.path;

  if (path.includes('{run_id}')) {
    const runId = args.run_id;
    if (typeof runId !== 'string' || !runId.trim()) throw new Error('缺少 run_id');
    path = path.replace('{run_id}', encodeURIComponent(runId.trim()));
  }
  if (path.includes('{path}')) {
    const artifactPath = args.path;
    if (typeof artifactPath !== 'string' || !artifactPath.trim()) throw new Error('缺少产物路径 path');
    path = path.replace('{path}', encodeURIComponent(artifactPath));
  }

  // Stop / repair carry run_id in the path; all other POST tools submit their JSON body.
  const body =
    route.method === 'POST'
      ? route.path.includes('{run_id}')
        ? '{}'
        : JSON.stringify(args)
      : undefined;
  return { method: route.method, path, ...(body !== undefined ? { body } : {}) };
}

function describeApiError(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    for (const key of ['detail', 'error', 'message']) {
      const value = (data as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (value !== undefined && value !== null) return JSON.stringify(value);
    }
  }
  if (typeof data === 'string' && data.trim()) return data.trim().slice(0, 500);
  return fallback;
}

/** Call one solver tool. Transport and HTTP failures come back as `ok: false`. */
export async function callSolverTool(options: SolverCallOptions): Promise<SolverCallResult> {
  const started = Date.now();
  const request = buildSolverRequest(options.tool, options.args ?? {});
  let base: string;
  try {
    base = resolveSolverApiBase(options.baseUrl, options.env);
  } catch (error) {
    return {
      ok: false,
      method: request.method,
      path: request.path,
      error: message(error),
      durationMs: Date.now() - started,
    };
  }
  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      method: request.method,
      path: request.path,
      error: '当前运行环境没有可用的 fetch 实现',
      durationMs: Date.now() - started,
    };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (request.body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetchImpl(`${base}${request.path}`, {
      method: request.method,
      headers,
      ...(request.body !== undefined ? { body: request.body } : {}),
      signal: controller.signal,
    });
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        httpStatus: response.status,
        method: request.method,
        path: request.path,
        ...(data !== null ? { data } : {}),
        error: `求解服务返回 HTTP ${response.status}：${describeApiError(
          data,
          response.statusText || '请求失败',
        )}`,
        durationMs: Date.now() - started,
      };
    }
    return {
      ok: true,
      httpStatus: response.status,
      method: request.method,
      path: request.path,
      ...(data !== null ? { data } : {}),
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false,
      method: request.method,
      path: request.path,
      error: timedOut
        ? `求解服务请求超时（${Math.round(timeoutMs / 1000)} 秒）`
        : options.signal?.aborted
          ? '求解器请求已取消'
          : `无法连接求解服务 ${base}（${message(error)}）。请确认服务已启动或设置 SOLVER_API_BASE。`,
      durationMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

const solverSchema = Type.Union(
  SOLVER_NAMES.map((solver) => Type.Literal(solver)),
  { description: '目标求解器。' },
);

const filesSchema = Type.Array(
  Type.Object({
    path: Type.String({ minLength: 1 }),
    content: Type.Optional(Type.String()),
    content_base64: Type.Optional(Type.String()),
  }),
  { description: '输入文件。Meep 预置任务传空数组。' },
);

const optionsSchema = Type.Optional(
  Type.Record(Type.String(), Type.Any(), {
    description: '求解选项。Meep 使用 meep_case 指定服务端预置案例编号。',
  }),
);

function toolResult(result: SolverCallResult) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
    details: result,
    isError: !result.ok,
  };
}

function failedResult(error: unknown): SolverCallResult {
  return { ok: false, error: message(error), durationMs: 0 };
}

export default function solversExtension(pi: ExtensionAPI) {
  const run = (tool: SolverToolId, params: unknown, signal?: AbortSignal) =>
    callSolverTool({
      tool,
      args: (params ?? {}) as Record<string, unknown>,
      signal,
    });

  pi.registerTool({
    name: 'list_simulation_solvers',
    label: 'List simulation solvers',
    description:
      '列出 FDS、CalculiX、SU2、OpenFOAM 和 Meep 的可用状态及 Meep 预置案例。',
    parameters: Type.Object({}, { additionalProperties: false }),
    async execute(_id, params, signal) {
      try {
        return toolResult(await run('list_simulation_solvers', params, signal));
      } catch (error) {
        return toolResult(failedResult(error));
      }
    },
  });

  pi.registerTool({
    name: 'prepare_solver_simulation',
    label: 'Prepare solver inputs',
    description:
      '根据自然语言需求和已有附件生成受约束的求解输入；缺少网格等必要信息时返回缺项。',
    parameters: Type.Object(
      {
        solver: solverSchema,
        requirement: Type.String(),
        files: Type.Optional(filesSchema),
        options: optionsSchema,
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal) {
      try {
        return toolResult(await run('prepare_solver_simulation', params, signal));
      } catch (error) {
        return toolResult(failedResult(error));
      }
    },
  });

  pi.registerTool({
    name: 'start_solver_simulation',
    label: 'Start solver simulation',
    description:
      '用受控输入文件启动一个开源求解器任务，不接受 Shell 命令。',
    parameters: Type.Object(
      {
        solver: solverSchema,
        requirement: Type.String(),
        files: filesSchema,
        options: optionsSchema,
        chat_id: Type.Optional(Type.String()),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal) {
      try {
        return toolResult(await run('start_solver_simulation', params, signal));
      } catch (error) {
        return toolResult(failedResult(error));
      }
    },
  });

  pi.registerTool({
    name: 'get_solver_simulation_status',
    label: 'Get solver simulation status',
    description: '查询开源求解器任务状态。',
    parameters: Type.Object(
      {
        run_id: Type.String({ minLength: 1 }),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal) {
      try {
        return toolResult(await run('get_solver_simulation_status', params, signal));
      } catch (error) {
        return toolResult(failedResult(error));
      }
    },
  });

  pi.registerTool({
    name: 'get_solver_simulation_result',
    label: 'Get solver simulation result',
    description: '获取求解器完成状态、校验结果和结构化数值摘要。',
    parameters: Type.Object(
      {
        run_id: Type.String({ minLength: 1 }),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal) {
      try {
        return toolResult(await run('get_solver_simulation_result', params, signal));
      } catch (error) {
        return toolResult(failedResult(error));
      }
    },
  });

  pi.registerTool({
    name: 'list_solver_artifacts',
    label: 'List solver artifacts',
    description: '列出开源求解器工作区中的输入、日志和结果文件。',
    parameters: Type.Object(
      {
        run_id: Type.String({ minLength: 1 }),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal) {
      try {
        return toolResult(await run('list_solver_artifacts', params, signal));
      } catch (error) {
        return toolResult(failedResult(error));
      }
    },
  });

  pi.registerTool({
    name: 'read_solver_artifact',
    label: 'Read solver artifact',
    description: '读取开源求解器工作区中的文本成果。',
    parameters: Type.Object(
      {
        run_id: Type.String({ minLength: 1 }),
        path: Type.String({ minLength: 1 }),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal) {
      try {
        return toolResult(await run('read_solver_artifact', params, signal));
      } catch (error) {
        return toolResult(failedResult(error));
      }
    },
  });

  pi.registerTool({
    name: 'stop_solver_simulation',
    label: 'Stop solver simulation',
    description: '停止正在运行的开源求解器任务。',
    parameters: Type.Object(
      {
        run_id: Type.String({ minLength: 1 }),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal) {
      try {
        return toolResult(await run('stop_solver_simulation', params, signal));
      } catch (error) {
        return toolResult(failedResult(error));
      }
    },
  });

  pi.registerTool({
    name: 'repair_solver_simulation',
    label: 'Repair solver simulation',
    description:
      '根据失败日志和产物校验结果修复输入，并启动唯一一次受控重试。Meep 可检查日志后重新提交预置案例编号。',
    parameters: Type.Object(
      {
        run_id: Type.String({ minLength: 1 }),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal) {
      try {
        return toolResult(await run('repair_solver_simulation', params, signal));
      } catch (error) {
        return toolResult(failedResult(error));
      }
    },
  });
}
