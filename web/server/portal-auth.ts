import { createHmac, timingSafeEqual } from 'node:crypto';
import { createConnection, type Socket } from 'node:net';
import type { Request, RequestHandler, Response } from 'express';

/** Ported from ai_researcher/researcher/api/{portal_auth,auth}.py so both stacks share one portal session. */

export const DEFAULT_PORTAL_COOKIE = 'ai_researcher_session';
/** 接口前缀：与 web/server/app.ts 的路由、web/src/api.ts 的 API_BASE、vite 代理三处必须一致，改一处就要改齐，否则要么 404 要么绕过鉴权。 */
export const API_PREFIX = '/studioapi';

export class PortalAuthError extends Error {}

/** Redis 本身连不上，token 无从判定 → 503；token 无效/过期才是 401，前端据此决定静默重试还是弹登录。 */
export class PortalAuthUnavailable extends Error {}

export interface PortalUser {
  userId: string;
  account: string;
  nickname: string;
  userKey: string;
}

export interface PortalAuthConfig {
  enabled: boolean;
  cookieName: string;
  jwtSecret: string;
  redis: RedisOptions;
  loginTokenPrefix: string;
  cacheMs: number;
}

interface RedisOptions {
  host: string;
  port: number;
  db: number;
  password: string;
  connectTimeoutMs: number;
  commandTimeoutMs: number;
}

const TRUTHY = new Set(['1', 'true', 'yes', 'on']);

function envFlag(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return TRUTHY.has(raw.trim().toLowerCase());
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function portalAuthConfig(): PortalAuthConfig {
  return {
    enabled: !envFlag('PORTAL_AUTH_DISABLED', false),
    cookieName: process.env.PORTAL_COOKIE_NAME?.trim() || DEFAULT_PORTAL_COOKIE,
    jwtSecret: process.env.PORTAL_JWT_SECRET || 'abcdefghijklmnopqrstuvwxyz',
    redis: {
      host: process.env.REDIS_HOST?.trim() || '182.18.90.74',
      port: envNumber('REDIS_PORT', 30088),
      db: envNumber('REDIS_DB', 2),
      password: process.env.REDIS_PASSWORD || '',
      connectTimeoutMs: envNumber('REDIS_CONNECT_TIMEOUT', 3) * 1000,
      commandTimeoutMs: envNumber('REDIS_SOCKET_TIMEOUT', 3) * 1000,
    },
    loginTokenPrefix: process.env.REDIS_LOGIN_TOKEN_PREFIX || 'login_tokens:',
    cacheMs: envNumber('PORTAL_AUTH_CACHE_SECONDS', 15) * 1000,
  };
}

/** 门户密钥按“截到 4 的倍数再补 =”做 base64 解码，Python 侧同款写法。 */
function jwtSecretKey(secret: string): Buffer {
  const truncated = secret.slice(0, secret.length - (secret.length % 4));
  return Buffer.from(truncated.padEnd(truncated.length + ((4 - (truncated.length % 4)) % 4), '='), 'base64');
}

function base64UrlDecode(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '='), 'base64');
}

export function parsePortalJwt(token: string, secret: string): Record<string, unknown> {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new PortalAuthError('Invalid token format');
  }
  let claims: unknown;
  try {
    const header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
    if (String(header?.alg).toUpperCase() !== 'HS512') throw new PortalAuthError('Invalid token format');
    const signature = base64UrlDecode(parts[2]);
    const expected = createHmac('sha512', jwtSecretKey(secret)).update(`${parts[0]}.${parts[1]}`).digest();
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      throw new PortalAuthError('Invalid token format');
    }
    claims = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
  } catch (error) {
    if (error instanceof PortalAuthError) throw error;
    throw new PortalAuthError('Invalid token format');
  }
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
    throw new PortalAuthError('Invalid token format');
  }
  const payload = claims as Record<string, unknown>;
  const now = Date.now() / 1000;
  if (typeof payload.exp === 'number' && payload.exp <= now) throw new PortalAuthError('Token expired');
  if (typeof payload.nbf === 'number' && payload.nbf > now) throw new PortalAuthError('Token not yet valid');
  return payload;
}

/** 门户把 Java 对象写进 Redis，残留 `Set([...])` 和 `123L` 这类非 JSON 记号，先抹平再解析。 */
export function parseRedisValue(value: string): Record<string, unknown> {
  if (!value) return {};
  const normalized = value
    .replace(/Set\[[^\]]*\]/g, '[]')
    .replace(/(\d+)L([,}\]])/g, '$1$2');
  let data: unknown;
  try {
    data = JSON.parse(normalized);
  } catch {
    throw new PortalAuthError('Invalid login session payload');
  }
  return data && typeof data === 'object' && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};
}

export function extractUserInfo(value: string): {
  user_id?: unknown;
  username?: unknown;
  nickname?: unknown;
  expire_time?: unknown;
} {
  const data = parseRedisValue(value);
  const sysUser = (data.sysUser && typeof data.sysUser === 'object' ? data.sysUser : {}) as Record<string, unknown>;
  return {
    user_id: sysUser.userId,
    username: sysUser.userName,
    nickname: sysUser.nickName,
    expire_time: data.expireTime,
  };
}

export function isExpired(expireTime: unknown): boolean {
  if (expireTime === null || expireTime === undefined || expireTime === '') return false;
  const expireMs = Number(expireTime);
  if (!Number.isFinite(expireMs)) return false;
  return expireMs <= Date.now();
}

function encodeCommand(args: (string | number)[]): Buffer {
  const chunks = [`*${args.length}\r\n`];
  for (const arg of args) chunks.push(`$${Buffer.byteLength(String(arg))}\r\n${arg}\r\n`);
  return Buffer.from(chunks.join(''), 'utf8');
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** 单条长连接 + 命令队列：门户鉴权每个请求都要读一次 Redis，不值得每次新建连接。 */
class RedisConnection {
  private socket: Socket | null = null;
  private buffer: Buffer[] = [];
  private bufferLength = 0;
  private queue: Pending[] = [];
  private dead = false;

  constructor(private options: RedisOptions) {}

  async get(key: string): Promise<string | null> {
    const value = await this.send(['GET', key]);
    return value === null || value === undefined ? null : String(value);
  }

  private async send(command: (string | number)[]): Promise<unknown> {
    try {
      return await this.dispatch(command);
    } catch (error) {
      // 服务端明确报错（NOAUTH/WRONGTYPE）连接是健康的，重连没意义；只有传输层故障才重试一次。
      if (!(error instanceof PortalAuthUnavailable) || error instanceof RedisReplyError) throw error;
      this.reset();
      return await this.dispatch(command);
    }
  }

  private dispatch(command: (string | number)[]): Promise<unknown> {
    // connect() 先把 AUTH/SELECT 排进队列，真实命令必须排在它后面，否则回复错位。
    const socket = this.connect();
    return new Promise((resolve, reject) => {
      const pending: Pending = { resolve, reject, timer: undefined as unknown as NodeJS.Timeout };
      pending.timer = setTimeout(() => {
        this.drop(pending, new PortalAuthUnavailable(`Redis command timed out: ${command[0]}`));
      }, this.options.commandTimeoutMs);
      this.queue.push(pending);
      socket.write(encodeCommand(command));
    });
  }

  private connect(): Socket {
    if (this.socket && !this.dead) return this.socket;
    this.dead = false;
    this.buffer = [];
    this.bufferLength = 0;
    const socket = createConnection({ host: this.options.host, port: this.options.port });
    socket.setNoDelay(true);
    socket.setTimeout(this.options.connectTimeoutMs);
    socket.once('connect', () => socket.setTimeout(0));
    socket.on('timeout', () => socket.destroy(new Error('Redis connect timeout')));
    socket.on('data', (chunk) => this.consume(chunk));
    // 重连后旧 socket 的 close/error 仍会迟到触发，必须只处理当前这条连接的，否则会打死新连接的排队命令。
    socket.on('close', () => {
      if (this.socket === socket) this.failAll(new PortalAuthUnavailable('Redis connection closed'));
    });
    socket.on('error', (error) => {
      if (this.socket === socket) this.failAll(error);
    });
    this.socket = socket;
    const handshake: (string | number)[][] = [];
    if (this.options.password) handshake.push(['AUTH', this.options.password]);
    if (this.options.db) handshake.push(['SELECT', this.options.db]);
    for (const command of handshake) {
      this.queue.push({
        resolve: () => {},
        reject: () => {},
        timer: setTimeout(() => {}, this.options.commandTimeoutMs),
      });
      socket.write(encodeCommand(command));
    }
    return socket;
  }

  private consume(chunk: Buffer) {
    this.buffer.push(chunk);
    this.bufferLength += chunk.length;
    for (;;) {
      const view = this.buffer.length === 1 ? this.buffer[0] : Buffer.concat(this.buffer);
      const parsed = readReply(view, 0);
      if (!parsed) break;
      this.buffer = [view.subarray(parsed.offset)];
      this.bufferLength = view.length - parsed.offset;
      const pending = this.queue.shift();
      if (!pending) continue;
      clearTimeout(pending.timer);
      if (parsed.value instanceof Error) pending.reject(parsed.value);
      else pending.resolve(parsed.value);
    }
  }

  private drop(pending: Pending, error: Error) {
    const index = this.queue.indexOf(pending);
    if (index >= 0) this.queue.splice(index, 1);
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  private failAll(error: Error) {
    const pending = this.queue.splice(0, this.queue.length);
    for (const item of pending) {
      clearTimeout(item.timer);
      item.reject(
        error instanceof PortalAuthUnavailable ? error : new PortalAuthUnavailable(String(error.message || error)),
      );
    }
    this.reset();
  }

  private reset() {
    const socket = this.socket;
    this.socket = null;
    this.dead = true;
    this.buffer = [];
    this.bufferLength = 0;
    socket?.destroy();
  }
}

class ProtocolError extends PortalAuthUnavailable {}

/** 服务端明确回 -ERR（NOAUTH、WRONGTYPE 等）：连接没问题，不该触发重连。 */
class RedisReplyError extends PortalAuthUnavailable {}

function findLine(buffer: Buffer, from: number): number {
  for (let index = from; index + 1 < buffer.length; index += 1) {
    if (buffer[index] === 13 && buffer[index + 1] === 10) return index;
  }
  return -1;
}

function readReply(buffer: Buffer, offset: number): { value: unknown; offset: number } | null {
  if (offset >= buffer.length) return null;
  const type = String.fromCharCode(buffer[offset]);
  const lineEnd = findLine(buffer, offset + 1);
  if (lineEnd < 0) return null;
  const line = buffer.subarray(offset + 1, lineEnd).toString('utf8');
  const next = lineEnd + 2;
  if (type === '+') return { value: line, offset: next };
  if (type === '-') return { value: new RedisReplyError(`Redis error: ${line}`), offset: next };
  if (type === ':') return { value: Number(line), offset: next };
  if (type === '$') {
    const length = Number(line);
    if (length === -1) return { value: null, offset: next };
    if (!Number.isInteger(length) || length < 0) return { value: new ProtocolError('malformed bulk reply'), offset: buffer.length };
    if (buffer.length < next + length + 2) return null;
    return { value: buffer.subarray(next, next + length).toString('utf8'), offset: next + length + 2 };
  }
  if (type === '*') {
    const count = Number(line);
    if (count === -1) return { value: null, offset: next };
    const items: unknown[] = [];
    let cursor = next;
    for (let index = 0; index < count; index += 1) {
      const item = readReply(buffer, cursor);
      if (!item) return null;
      items.push(item.value);
      cursor = item.offset;
    }
    return { value: items, offset: cursor };
  }
  return { value: new ProtocolError(`unexpected reply type ${type}`), offset: buffer.length };
}

let sharedRedis: RedisConnection | null = null;
let sharedRedisKey = '';

function redisFor(options: RedisOptions): RedisConnection {
  const key = `${options.host}:${options.port}:${options.db}:${options.password ? 'auth' : 'anon'}`;
  if (!sharedRedis || sharedRedisKey !== key) {
    sharedRedis = new RedisConnection(options);
    sharedRedisKey = key;
  }
  return sharedRedis;
}

const cache = new Map<string, { user: PortalUser; until: number }>();

function cachedUser(token: string, cacheMs: number): PortalUser | null {
  if (!cacheMs) return null;
  const hit = cache.get(token);
  if (!hit) return null;
  if (hit.until <= Date.now()) {
    cache.delete(token);
    return null;
  }
  return hit.user;
}

export async function authenticatePortalToken(token: string, config: PortalAuthConfig): Promise<PortalUser> {
  const trimmed = String(token || '').trim();
  if (!trimmed) throw new PortalAuthError('Missing token');
  const cached = cachedUser(trimmed, config.cacheMs);
  if (cached) return cached;

  const claims = parsePortalJwt(trimmed, config.jwtSecret);
  const userKey = String(claims.user_key ?? '').trim();
  if (!userKey) throw new PortalAuthError('Missing user_key in token');

  let value: string | null;
  try {
    value = await redisFor(config.redis).get(`${config.loginTokenPrefix}${userKey}`);
  } catch (error) {
    if (error instanceof PortalAuthUnavailable) throw error;
    throw new PortalAuthUnavailable(`Redis authentication unavailable: ${String((error as Error).message || error)}`);
  }
  if (!value) throw new PortalAuthError('Invalid or expired token');

  const info = extractUserInfo(value);
  if (isExpired(info.expire_time)) throw new PortalAuthError('Token expired');

  const ownerId = String(claims.user_id ?? info.user_id ?? '').trim();
  if (!ownerId) throw new PortalAuthError('Missing user_id in token');
  const account = String(claims.username ?? info.username ?? ownerId).trim() || ownerId;
  const nickname = String(info.nickname ?? account).trim() || account;
  const user: PortalUser = { userId: ownerId, account, nickname, userKey };

  if (config.cacheMs) {
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
    cache.set(trimmed, { user, until: Date.now() + config.cacheMs });
  }
  return user;
}

function cookieValue(header: string | undefined, name: string): string {
  if (!header) return '';
  for (const pair of header.split(';')) {
    const split = pair.indexOf('=');
    if (split < 0) continue;
    if (pair.slice(0, split).trim() !== name) continue;
    const raw = pair.slice(split + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return '';
}

/** 与旧版 _first_token 同优先级：Authorization > cookie > session_token（query 最后兜底，避免被他人注入的查询参数抢过 cookie）。 */
export function requestToken(req: Request, cookieName: string): string {
  const authorization = String(req.headers.authorization || '').trim();
  const [scheme, ...rest] = authorization.split(/\s+/);
  const bearer = rest.join(' ').trim();
  if (scheme?.toLowerCase() === 'bearer' && bearer) return bearer;
  return cookieValue(req.headers.cookie, cookieName).trim() || queryToken(req).trim();
}

function queryToken(req: Request): string {
  const query = (req.query as Record<string, unknown> | undefined)?.session_token;
  return Array.isArray(query) ? String(query[0] ?? '') : String(query ?? '');
}

export interface PortalAuthHandle {
  middleware: RequestHandler;
  user(req: Request): PortalUser | null;
  /** 关闭鉴权时数据隔离一并失效（本机单用户开发），别让 devUser 变成隐形的归属人。 */
  enforced: boolean;
}

/** 默认放行 /studioapi/health（部署探活）与非接口路径的静态资源；其余 /studioapi/* 必须带门户登录态。 */
export function portalAuth(
  config = portalAuthConfig(),
  openPaths = [`${API_PREFIX}/health`],
): PortalAuthHandle {
  const open = new Set(openPaths);
  if (!config.enabled) {
    const devUser: PortalUser = {
      userId: process.env.PORTAL_AUTH_DEV_USER_ID || 'local-dev',
      account: process.env.PORTAL_AUTH_DEV_USER || 'local-dev',
      nickname: process.env.PORTAL_AUTH_DEV_USER || '本地开发',
      userKey: '',
    };
    console.warn('门户鉴权已关闭（PORTAL_AUTH_DISABLED=1），仅供本地开发使用。');
    return {
      middleware: (_req, _res, next) => {
        (_req as Request & { portalUser?: PortalUser }).portalUser = devUser;
        next();
      },
      user: () => devUser,
      enforced: false,
    };
  }

  const middleware: RequestHandler = async (req, res, next) => {
    const path = req.path.split('?')[0].replace(/\/+$/, '') || '/';
    if (!path.startsWith(`${API_PREFIX}/`) || open.has(path)) return next();
    const token = requestToken(req, config.cookieName);
    if (!token) return deny(res, 401, '未登录，请通过门户登录');
    try {
      const user = await authenticatePortalToken(token, config);
      (req as Request & { portalUser?: PortalUser }).portalUser = user;
      next();
    } catch (error) {
      if (error instanceof PortalAuthUnavailable) {
        console.warn('Auth backend temporarily unavailable: %s', error.message);
        return deny(res, 503, 'auth_unavailable');
      }
      console.warn(
        'Portal token rejected: %s (token_source=%s, token_len=%d)',
        (error as Error).message,
        req.headers.authorization ? 'header' : cookieValue(req.headers.cookie, config.cookieName) ? 'cookie' : 'query',
        token.length,
      );
      return deny(res, 401, '登录已过期，请重新通过门户登录');
    }
  };

  return {
    middleware,
    user: (req) => (req as Request & { portalUser?: PortalUser }).portalUser ?? null,
    enforced: true,
  };
}

function deny(res: Response, status: number, message: string) {
  res.setHeader('Cache-Control', 'no-store');
  if (!res.headersSent) res.status(status).json({ error: message });
}
