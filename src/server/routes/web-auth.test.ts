import { describe, expect, it } from 'vitest';
import { createUser, makeTestContext, sessionFor, webRequest, type TestContext, type WebAuth } from '../test/helpers';
import { findUserByUsername } from '../auth/users';
import { verifyPassword } from '../auth/password';
import { sha256Hex } from '../lib/ids';
import { LOGIN_MAX_INFLIGHT_PER_IP } from '../accounts/login-limit';
import type { ApiErrorBody } from '../../shared/api-error';
import type {
  AuthResponse,
  CreateInviteResponse,
  InviteCheckResponse,
  InviteDTO,
  SessionResponse,
  UserDTO,
} from '../../shared/web-api';

const PASSWORD = 'correct horse battery';
const MIN = 60 * 1000;

async function body<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function errorCode(res: Response): Promise<string> {
  return (await body<ApiErrorBody>(res)).error.code;
}

function login(t: TestContext, username: string, password: string, headers: Record<string, string> = {}) {
  return webRequest(t, null, 'POST', '/api/web/login', { username, password }, headers);
}

/** 从登录 / 注册响应里取会话 cookie，拼成 webRequest 用的 WebAuth。 */
async function authFrom(t: TestContext, res: Response): Promise<WebAuth & { body: AuthResponse }> {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0]!;
  const data = await body<AuthResponse>(res);
  const user = findUserByUsername(t.deps, data.user.username)!;
  return { cookie, csrf: data.csrfToken, user, body: data };
}

async function getSession(t: TestContext, auth: WebAuth | null): Promise<SessionResponse> {
  return body<SessionResponse>(await webRequest(t, auth, 'GET', '/api/web/session'));
}

describe('会话与登录', () => {
  it('未登录时 GET /session 返回 200 和空用户', async () => {
    const t = makeTestContext();
    const res = await webRequest(t, null, 'GET', '/api/web/session');
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ user: null, csrfToken: null, publicUrl: 'https://briefing.example.com', version: 'test' });
  });

  it('登录成功设置 cookie 并返回 csrfToken，用户名不区分大小写', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'Alice' });
    const res = await login(t, 'ALICE', PASSWORD);
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/^__Host-ab_session=[A-Za-z0-9_-]{20,};/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    const auth = await authFrom(t, res);
    expect(auth.body.user).toEqual({ id: u.id, username: 'Alice', email: null, isAdmin: false, createdAt: u.created_at });
    expect(auth.body.csrfToken).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    // 库里只存令牌的哈希
    const token = auth.cookie.split('=')[1]!;
    expect(t.deps.db.get('SELECT 1 FROM sessions WHERE id = ?', token)).toBeUndefined();
    const row = t.deps.db.get<{ csrf_token: string }>('SELECT csrf_token FROM sessions WHERE id = ?', sha256Hex(token));
    expect(row?.csrf_token).toBe(auth.body.csrfToken);
    const s = await getSession(t, auth);
    expect(s.user?.id).toBe(u.id);
    expect(s.csrfToken).toBe(auth.body.csrfToken);
  });

  it('错误密码、不存在的用户、停用用户都返回同样的 401', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const wrong = await login(t, 'alice', 'not the password');
    const missing = await login(t, 'nobody', PASSWORD);
    t.deps.db.run('UPDATE users SET disabled_at = ? WHERE id = ?', t.deps.now().toISOString(), u.id);
    const disabled = await login(t, 'alice', PASSWORD);
    const bodies = [];
    for (const res of [wrong, missing, disabled]) {
      expect(res.status).toBe(401);
      expect(res.headers.get('set-cookie')).toBeNull();
      bodies.push(await body<ApiErrorBody>(res));
    }
    expect(bodies[0]!.error).toEqual({ code: 'invalid_credentials', message: '用户名或密码错误' });
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions')?.n).toBe(0);
  });

  it('缺字段返回 400 invalid_request', async () => {
    const t = makeTestContext();
    const res = await webRequest(t, null, 'POST', '/api/web/login', { username: 'alice' });
    expect(res.status).toBe(400);
    const b = await body<ApiErrorBody>(res);
    expect(b.error.code).toBe('invalid_request');
    expect(b.error.field).toBe('password');
  });

  it('退出后会话失效', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const auth = sessionFor(t, u);
    const res = await webRequest(t, auth, 'POST', '/api/web/logout');
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ ok: true });
    expect(res.headers.get('set-cookie')).toMatch(/^__Host-ab_session=;/);
    expect((await getSession(t, auth)).user).toBeNull();
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions')?.n).toBe(0);
  });
});

describe('登录限速', () => {
  it('同一用户名 + IP 失败 5 次后第 6 次 429（密码正确也一样），15 分钟后恢复', async () => {
    const t = makeTestContext();
    await createUser(t, { username: 'alice' });
    for (let i = 0; i < 5; i++) {
      expect((await login(t, 'alice', `wrong-${i}`)).status).toBe(401);
    }
    const blocked = await login(t, 'Alice', PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('set-cookie')).toBeNull();
    const retry = Number(blocked.headers.get('retry-after'));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(15 * 60);
    const b = await body<ApiErrorBody>(blocked);
    expect(b.error.code).toBe('rate_limited');
    expect(b.error.hint).toBeTruthy();

    t.clock.now = new Date(t.clock.now.getTime() + 14 * MIN);
    expect((await login(t, 'alice', PASSWORD)).status).toBe(429);
    t.clock.now = new Date(t.clock.now.getTime() + 1 * MIN + 1000);
    expect((await login(t, 'alice', PASSWORD)).status).toBe(200);
  });

  it('登录成功清掉该用户名 + IP 的失败计数', async () => {
    const t = makeTestContext();
    await createUser(t, { username: 'alice' });
    for (let i = 0; i < 4; i++) expect((await login(t, 'alice', 'wrong')).status).toBe(401);
    expect((await login(t, 'alice', PASSWORD)).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await login(t, 'alice', 'wrong')).status).toBe(401);
    expect((await login(t, 'alice', PASSWORD)).status).toBe(200);
  });

  it('按「用户名 + IP」计数：别的 IP 不受影响', async () => {
    const t = makeTestContext({ trustProxy: true });
    await createUser(t, { username: 'alice' });
    const ipA = { 'x-forwarded-for': '203.0.113.10' };
    const ipB = { 'x-forwarded-for': '203.0.113.20' };
    for (let i = 0; i < 5; i++) expect((await login(t, 'alice', 'wrong', ipA)).status).toBe(401);
    expect((await login(t, 'alice', PASSWORD, ipA)).status).toBe(429);
    expect((await login(t, 'alice', PASSWORD, ipB)).status).toBe(200);
  });

  it('同一 IP 失败 20 次后，换用户名也 429', async () => {
    const t = makeTestContext({ trustProxy: true });
    await createUser(t, { username: 'alice' });
    const ip = { 'x-forwarded-for': '198.51.100.7' };
    for (let i = 0; i < 20; i++) expect((await login(t, `user${i}`, 'wrong', ip)).status).toBe(401);
    const blocked = await login(t, 'alice', PASSWORD, ip);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();
    expect((await login(t, 'alice', PASSWORD, { 'x-forwarded-for': '198.51.100.8' })).status).toBe(200);
  });

  it('并发请求不能绕过限速：同一 IP 同时校验密码的请求有上限', async () => {
    const t = makeTestContext({ trustProxy: true });
    const ip = { 'x-forwarded-for': '198.51.100.9' };
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => login(t, `user${i}`, 'wrong', ip)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401).length).toBe(LOGIN_MAX_INFLIGHT_PER_IP);
    expect(statuses.filter((s) => s === 429).length).toBe(30 - LOGIN_MAX_INFLIGHT_PER_IP);
    // 同一用户名并发也一样
    const same = await Promise.all(Array.from({ length: 10 }, () => login(t, 'alice', 'wrong', { 'x-forwarded-for': '198.51.100.10' })));
    expect(same.filter((r) => r.status === 401).length).toBeLessThanOrEqual(LOGIN_MAX_INFLIGHT_PER_IP);
  });
});

describe('邀请与注册', () => {
  async function setup() {
    const t = makeTestContext();
    const admin = await createUser(t, { username: 'admin', isAdmin: true });
    const adminAuth = sessionFor(t, admin);
    return { t, admin, adminAuth };
  }

  async function invite(t: TestContext, adminAuth: WebAuth, note?: string) {
    const res = await webRequest(t, adminAuth, 'POST', '/api/web/admin/invites', note === undefined ? {} : { note });
    expect(res.status).toBe(201);
    const data = await body<CreateInviteResponse>(res);
    const token = data.url.slice('https://briefing.example.com/invite/'.length);
    return { ...data, token };
  }

  function register(t: TestContext, token: string, username: string, password = 'a-good-password', email?: string | null) {
    return webRequest(t, null, 'POST', '/api/web/register', { token, username, password, ...(email !== undefined ? { email } : {}) });
  }

  it('管理员建邀请得到 url，7 天有效，库里只存令牌哈希', async () => {
    const { t, adminAuth } = await setup();
    const { invite: inv, url, token } = await invite(t, adminAuth, ' 给小王 ');
    expect(url).toBe(`https://briefing.example.com/invite/${token}`);
    expect(token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(inv).toMatchObject({ note: '给小王', status: 'active', usedAt: null, usedByUsername: null, revokedAt: null });
    expect(new Date(inv.expiresAt).getTime() - new Date(inv.createdAt).getTime()).toBe(7 * 24 * 3600 * 1000);
    const row = t.deps.db.get<{ token_hash: string }>('SELECT token_hash FROM invites WHERE id = ?', inv.id);
    expect(row?.token_hash).toBe(sha256Hex(token));
    expect(JSON.stringify(t.deps.db.all('SELECT * FROM invites'))).not.toContain(token);

    const check = await body<InviteCheckResponse>(await webRequest(t, null, 'GET', `/api/web/invites/${token}`));
    expect(check).toEqual({ valid: true, expiresAt: inv.expiresAt });
    const bogus = await body<InviteCheckResponse>(await webRequest(t, null, 'GET', '/api/web/invites/not-a-real-token'));
    expect(bogus).toEqual({ valid: false, expiresAt: null });
  });

  it('非管理员 403，未登录 401', async () => {
    const { t } = await setup();
    const u = await createUser(t, { username: 'bob' });
    const auth = sessionFor(t, u);
    const routes: [string, string][] = [
      ['GET', '/api/web/admin/users'],
      ['GET', '/api/web/admin/invites'],
      ['POST', '/api/web/admin/invites'],
      ['POST', '/api/web/admin/invites/iv_0000000000000000/revoke'],
    ];
    for (const [method, path] of routes) {
      const res = await webRequest(t, auth, method, path, {});
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await errorCode(res)).toBe('admin_only');
      const anon = await webRequest(t, null, method, path, {});
      expect(anon.status, `${method} ${path}`).toBe(401);
    }
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM invites')?.n).toBe(0);
  });

  it('注册成功后登录态可用，邀请变为已用且不能再用', async () => {
    const { t, adminAuth } = await setup();
    const { invite: inv, token } = await invite(t, adminAuth);
    const res = await register(t, token, 'Carol_1', 'a-good-password', 'carol@example.com');
    expect(res.status).toBe(200);
    const auth = await authFrom(t, res);
    expect(auth.body.user).toMatchObject({ username: 'Carol_1', email: 'carol@example.com', isAdmin: false });
    expect((await getSession(t, auth)).user?.username).toBe('Carol_1');
    expect(await verifyPassword('a-good-password', auth.user.password_hash)).toBe(true);

    const list = await body<{ items: InviteDTO[] }>(await webRequest(t, adminAuth, 'GET', '/api/web/admin/invites'));
    expect(list.items.find((i) => i.id === inv.id)).toMatchObject({ status: 'used', usedByUsername: 'Carol_1' });

    const again = await register(t, token, 'dave');
    expect(again.status).toBe(400);
    expect(await errorCode(again)).toBe('invalid_invite');
    expect(findUserByUsername(t.deps, 'dave')).toBeUndefined();
    expect(await body(await webRequest(t, null, 'GET', `/api/web/invites/${token}`))).toEqual({ valid: false, expiresAt: null });

    // 撤销已用的邀请不改变状态
    const revoked = await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${inv.id}/revoke`);
    expect((await body<{ invite: InviteDTO }>(revoked)).invite.status).toBe('used');
  });

  it('过期、撤销、不存在的邀请都返回 400 invalid_invite', async () => {
    const { t, adminAuth } = await setup();
    const expired = await invite(t, adminAuth);
    t.clock.now = new Date(t.clock.now.getTime() + 7 * 24 * 3600 * 1000 + 1000);
    const revoked = await invite(t, adminAuth);
    const r1 = await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${revoked.invite.id}/revoke`);
    expect(r1.status).toBe(200);
    const first = (await body<{ invite: InviteDTO }>(r1)).invite;
    expect(first.status).toBe('revoked');
    // 再撤销一次直接返回
    const r2 = await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${revoked.invite.id}/revoke`);
    expect((await body<{ invite: InviteDTO }>(r2)).invite).toEqual(first);
    const r404 = await webRequest(t, adminAuth, 'POST', '/api/web/admin/invites/iv_0000000000000000/revoke');
    expect(r404.status).toBe(404);

    const messages = new Set<string>();
    for (const token of [expired.token, revoked.token, 'no-such-token']) {
      const res = await register(t, token, 'erin');
      expect(res.status).toBe(400);
      const b = await body<ApiErrorBody>(res);
      expect(b.error.code).toBe('invalid_invite');
      messages.add(b.error.message);
    }
    expect(messages.size).toBe(1);
    expect(findUserByUsername(t.deps, 'erin')).toBeUndefined();

    const list = await body<{ items: InviteDTO[] }>(await webRequest(t, adminAuth, 'GET', '/api/web/admin/invites'));
    // 按创建时间倒序
    expect(list.items.map((i) => i.id)).toEqual([revoked.invite.id, expired.invite.id]);
    expect(list.items.map((i) => i.status)).toEqual(['revoked', 'expired']);
  });

  it('用户名占用 409、规则不符 400，失败时邀请不会被用掉', async () => {
    const { t, adminAuth } = await setup();
    await createUser(t, { username: 'frank' });
    const { token } = await invite(t, adminAuth);

    const taken = await register(t, token, 'FRANK');
    expect(taken.status).toBe(409);
    expect(await errorCode(taken)).toBe('username_taken');

    const weak = await register(t, token, 'grace', 'short');
    expect(weak.status).toBe(400);
    expect((await body<ApiErrorBody>(weak)).error).toMatchObject({ code: 'invalid_request', field: 'password' });

    const badName = await register(t, token, 'a b');
    expect((await body<ApiErrorBody>(badName)).error).toMatchObject({ code: 'invalid_request', field: 'username' });

    const badEmail = await register(t, token, 'grace', 'a-good-password', 'not-an-email');
    expect((await body<ApiErrorBody>(badEmail)).error).toMatchObject({ code: 'invalid_request', field: 'email' });

    const ok = await register(t, token, 'grace', 'a-good-password', null);
    expect(ok.status).toBe(200);
    expect((await body<AuthResponse>(ok)).user.email).toBeNull();
  });

  it('管理员看用户列表', async () => {
    const { t, admin, adminAuth } = await setup();
    const u = await createUser(t, { username: 'heidi' });
    const res = await webRequest(t, adminAuth, 'GET', '/api/web/admin/users');
    expect(res.status).toBe(200);
    const items = (await body<{ items: UserDTO[] }>(res)).items;
    expect(items.map((i) => [i.id, i.isAdmin])).toEqual([
      [admin.id, true],
      [u.id, false],
    ]);
    expect(JSON.stringify(items)).not.toContain('argon2');
  });
});

describe('改密码', () => {
  it('旧密码错 400 wrong_password，新密码太短 400', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const auth = sessionFor(t, u);
    const wrong = await webRequest(t, auth, 'POST', '/api/web/account/password', { currentPassword: 'nope', newPassword: 'another-password' });
    expect(wrong.status).toBe(400);
    expect(await errorCode(wrong)).toBe('wrong_password');
    const weak = await webRequest(t, auth, 'POST', '/api/web/account/password', { currentPassword: PASSWORD, newPassword: 'short' });
    expect((await body<ApiErrorBody>(weak)).error).toMatchObject({ code: 'invalid_request', field: 'newPassword' });
    const row = findUserByUsername(t.deps, 'alice')!;
    expect(row.password_hash).toBe(u.password_hash);
  });

  it('成功后其他会话失效、当前会话保留，新密码能登录', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const current = sessionFor(t, u);
    const other = sessionFor(t, u);
    const bob = await createUser(t, { username: 'bob' });
    const bobAuth = sessionFor(t, bob);
    t.clock.now = new Date(t.clock.now.getTime() + MIN);

    const res = await webRequest(t, current, 'POST', '/api/web/account/password', {
      currentPassword: PASSWORD,
      newPassword: 'brand-new-password',
    });
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ ok: true });
    expect((await getSession(t, current)).user?.id).toBe(u.id);
    expect((await getSession(t, other)).user).toBeNull();
    expect((await getSession(t, bobAuth)).user?.id).toBe(bob.id);
    expect(findUserByUsername(t.deps, 'alice')!.password_changed_at).toBe(t.clock.now.toISOString());

    expect((await login(t, 'alice', PASSWORD)).status).toBe(401);
    expect((await login(t, 'alice', 'brand-new-password')).status).toBe(200);
  });

  it('未登录 401，缺 CSRF 403', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const auth = sessionFor(t, u);
    const payload = { currentPassword: PASSWORD, newPassword: 'brand-new-password' };
    expect((await webRequest(t, null, 'POST', '/api/web/account/password', payload)).status).toBe(401);
    const noCsrf = await t.app.request('/api/web/account/password', {
      method: 'POST',
      headers: { cookie: auth.cookie, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(noCsrf.status).toBe(403);
    expect(await errorCode(noCsrf)).toBe('csrf_failed');
    expect(findUserByUsername(t.deps, 'alice')!.password_hash).toBe(u.password_hash);
  });
});
