/**
 * 服务端测试工具：内存库 + 完整应用。各子项的测试都用它造用户、会话、空间和 key，
 * 不依赖登录接口本身。
 */
import type { Hono } from 'hono';
import { testConfig, type Config } from '../config';
import { openDb } from '../db/db';
import { createApp, createDeps } from '../app';
import type { AppDeps, AppEnv } from '../context';
import { insertUser } from '../auth/users';
import { createApiKey } from '../auth/api-keys';
import { randomToken, sha256Hex, newId } from '../lib/ids';
import { SESSION_TTL_MS } from '../auth/session';
import type { SpaceRow, UserRow } from '../auth/rows';

export interface TestContext {
  deps: AppDeps;
  app: Hono<AppEnv>;
  /** 可调的时钟：改 clock.now 来模拟时间流逝。 */
  clock: { now: Date };
}

export function makeTestContext(configOverrides: Partial<Config> = {}): TestContext {
  const clock = { now: new Date('2026-12-04T02:00:00.000Z') };
  const db = openDb(':memory:');
  const deps = createDeps({ db, config: testConfig(configOverrides), now: () => clock.now });
  const app = createApp(deps);
  return { deps, app, clock };
}

export async function createUser(
  t: TestContext,
  input: { username: string; password?: string; isAdmin?: boolean },
): Promise<UserRow> {
  return insertUser(t.deps, {
    username: input.username,
    password: input.password ?? 'correct horse battery',
    isAdmin: input.isAdmin,
  });
}

export interface WebAuth {
  cookie: string;
  csrf: string;
  user: UserRow;
}

/** 直接在库里建一个会话，返回请求要带的 cookie 和 CSRF 令牌。 */
export function sessionFor(t: TestContext, user: UserRow): WebAuth {
  const token = randomToken();
  const csrf = randomToken();
  const now = t.deps.now();
  t.deps.db.run(
    `INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at, last_seen_at, user_agent, ip)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
    sha256Hex(token),
    user.id,
    csrf,
    now.toISOString(),
    new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    now.toISOString(),
  );
  const name = t.deps.config.cookieSecure ? '__Host-ab_session' : 'ab_session';
  return { cookie: `${name}=${token}`, csrf, user };
}

export function createSpace(t: TestContext, owner: UserRow, name = '测试空间'): SpaceRow {
  const now = t.deps.now().toISOString();
  const row: SpaceRow = { id: newId('sp'), owner_id: owner.id, name, description: '', created_at: now, updated_at: now };
  t.deps.db.run(
    'INSERT INTO spaces (id, owner_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    row.id,
    row.owner_id,
    row.name,
    row.description,
    row.created_at,
    row.updated_at,
  );
  return row;
}

export function createKey(t: TestContext, space: SpaceRow, name = 'test-agent'): { id: string; secret: string } {
  const { row, secret } = createApiKey(t.deps, { spaceId: space.id, name, createdBy: space.owner_id });
  return { id: row.id, secret };
}

/** 发网页接口请求：自动带 cookie、CSRF 头和 JSON 请求体。auth 为 null 表示未登录。 */
export function webRequest(
  t: TestContext,
  auth: WebAuth | null,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...extraHeaders };
  if (auth) {
    headers.cookie = auth.cookie;
    headers['x-csrf-token'] = auth.csrf;
  }
  if (method !== 'GET' && method !== 'HEAD') headers['content-type'] = 'application/json';
  return Promise.resolve(
    t.app.request(path, { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body ?? {}) }),
  );
}

/** 发 Agent API 请求。body 是字符串时按 text/markdown 发送，是对象时按 JSON 发送。 */
export function agentRequest(
  t: TestContext,
  secret: string | null,
  method: string,
  path: string,
  body?: string | object,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...extraHeaders };
  if (secret) headers.authorization = `Bearer ${secret}`;
  let payload: string | undefined;
  if (typeof body === 'string') {
    headers['content-type'] ??= 'text/markdown; charset=utf-8';
    payload = body;
  } else if (body !== undefined) {
    headers['content-type'] ??= 'application/json';
    payload = JSON.stringify(body);
  }
  return Promise.resolve(t.app.request(path, { method, headers, body: payload }));
}
