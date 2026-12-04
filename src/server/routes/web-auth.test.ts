import { describe, expect, it } from 'vitest';
import { createUser, makeTestContext, sessionFor, webRequest, type TestContext, type WebAuth } from '../test/helpers';
import { findUserByUsername } from '../auth/users';
import { verifyPassword } from '../auth/password';
import { sha256Hex } from '../lib/ids';
import { LOGIN_MAX_INFLIGHT_PER_IP, normalizeIp } from '../accounts/login-limit';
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
const DAY = 24 * 3600 * 1000;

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
    expect(await body(res)).toEqual({
      user: null,
      csrfToken: null,
      publicUrl: 'https://briefing.example.com',
      version: 'test',
      inviteRequestsOpen: true,
    });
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

  it('normalizeIp：IPv6 按 /64 归一，IPv4 映射地址还原成 IPv4', () => {
    expect(normalizeIp('203.0.113.5')).toBe('203.0.113.5');
    expect(normalizeIp('::ffff:203.0.113.5')).toBe('203.0.113.5');
    expect(normalizeIp('::FFFF:cb00:7105')).toBe('203.0.113.5');
    expect(normalizeIp('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(normalizeIp('2001:DB8:0:0:ffff:abcd:1:2')).toBe('2001:db8:0:0::/64');
    expect(normalizeIp('2001:db8:0:1::1')).toBe('2001:db8:0:1::/64');
    expect(normalizeIp('2001:0db8:00ab:0001::')).toBe('2001:db8:ab:1::/64');
    expect(normalizeIp('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0::/64');
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(normalizeIp('::1')).toBe('0:0:0:0::/64');
    expect(normalizeIp('unknown')).toBe('unknown');
  });

  it('IPv6 在同一个 /64 里换地址不能绕过限速，别的 /64 不受影响', async () => {
    const t = makeTestContext({ trustProxy: true });
    await createUser(t, { username: 'alice' });
    for (let i = 1; i <= 5; i++) {
      expect((await login(t, 'alice', 'wrong', { 'x-forwarded-for': `2001:db8:0:0::${i}` })).status).toBe(401);
    }
    const rotated = await login(t, 'alice', PASSWORD, { 'x-forwarded-for': '2001:db8::ffff:6' });
    expect(rotated.status).toBe(429);
    expect(rotated.headers.get('retry-after')).toBeTruthy();
    expect((await login(t, 'alice', PASSWORD, { 'x-forwarded-for': '2001:db8:0:1::1' })).status).toBe(200);

    // 按 IP 的 20 次也按 /64 计
    for (let i = 0; i < 20; i++) {
      expect((await login(t, `user${i}`, 'wrong', { 'x-forwarded-for': `2001:db8:0:2::${i + 1}` })).status).toBe(401);
    }
    expect((await login(t, 'alice', PASSWORD, { 'x-forwarded-for': '2001:db8:0:2:abcd::99' })).status).toBe(429);
  });

  it('IPv4 映射的 IPv6 地址和对应的 IPv4 一起计数，相邻 IPv4 不受影响', async () => {
    const t = makeTestContext({ trustProxy: true });
    await createUser(t, { username: 'alice' });
    for (let i = 0; i < 3; i++) expect((await login(t, 'alice', 'wrong', { 'x-forwarded-for': '::ffff:203.0.113.5' })).status).toBe(401);
    for (let i = 0; i < 2; i++) expect((await login(t, 'alice', 'wrong', { 'x-forwarded-for': '203.0.113.5' })).status).toBe(401);
    expect((await login(t, 'alice', PASSWORD, { 'x-forwarded-for': '203.0.113.5' })).status).toBe(429);
    expect((await login(t, 'alice', PASSWORD, { 'x-forwarded-for': '::ffff:203.0.113.6' })).status).toBe(200);
  });
});

describe('过期会话清理', () => {
  it('登录和注册成功时删除全部已过期的会话，未过期的保留', async () => {
    const t = makeTestContext();
    const admin = await createUser(t, { username: 'admin', isAdmin: true });
    const u = await createUser(t, { username: 'alice' });
    const sessionCount = () => t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions')?.n;
    sessionFor(t, u);
    sessionFor(t, admin);
    t.clock.now = new Date(t.clock.now.getTime() + 10 * DAY);
    const fresh = sessionFor(t, u); // 第 10 天建的，第 40 天才过期
    t.clock.now = new Date(t.clock.now.getTime() + 21 * DAY); // 第 31 天：前两个已过期
    expect(sessionCount()).toBe(3);

    // 失败的登录不清理
    expect((await login(t, 'alice', 'wrong')).status).toBe(401);
    expect(sessionCount()).toBe(3);
    expect((await login(t, 'alice', PASSWORD)).status).toBe(200);
    expect(sessionCount()).toBe(2);
    expect((await getSession(t, fresh)).user?.id).toBe(u.id);

    // 注册：第 31 天建邀请；补一个第 2 天建的会话（第 32 天过期），第 37 天注册时应被清掉
    const day31 = t.clock.now.getTime();
    const adminAuth = sessionFor(t, admin);
    const inv = await body<CreateInviteResponse>(await webRequest(t, adminAuth, 'POST', '/api/web/admin/invites', {}));
    const token = inv.invite.code!;
    t.clock.now = new Date(day31 - 29 * DAY);
    const stale = sessionFor(t, u);
    t.clock.now = new Date(day31 + 6 * DAY);
    expect(sessionCount()).toBe(4);
    const reg = await webRequest(t, null, 'POST', '/api/web/register', { token, username: 'carol', password: 'a-good-password' });
    expect(reg.status).toBe(200);
    expect(sessionCount()).toBe(4);
    expect(t.deps.db.get('SELECT 1 FROM sessions WHERE id = ?', sha256Hex(stale.cookie.split('=')[1]!))).toBeUndefined();
    expect((await getSession(t, fresh)).user?.id).toBe(u.id);
    expect((await getSession(t, adminAuth)).user?.id).toBe(admin.id);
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

  it('旧密码错 5 次后 429（旧密码正确也一样），15 分钟后恢复；新密码不合规不计次数', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const auth = sessionFor(t, u);
    const change = (currentPassword: string, newPassword = 'brand-new-password') =>
      webRequest(t, auth, 'POST', '/api/web/account/password', { currentPassword, newPassword });
    for (let i = 0; i < 6; i++) expect((await change(PASSWORD, 'short')).status).toBe(400);
    for (let i = 0; i < 5; i++) expect(await errorCode(await change(`wrong-${i}`))).toBe('wrong_password');
    const blocked = await change(PASSWORD);
    expect(blocked.status).toBe(429);
    const retry = Number(blocked.headers.get('retry-after'));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(15 * 60);
    expect(await body<ApiErrorBody>(blocked)).toMatchObject({ error: { code: 'rate_limited' } });
    expect(findUserByUsername(t.deps, 'alice')!.password_hash).toBe(u.password_hash);

    // 按用户计：别的用户不受影响
    const bob = await createUser(t, { username: 'bob' });
    const bobRes = await webRequest(t, sessionFor(t, bob), 'POST', '/api/web/account/password', {
      currentPassword: PASSWORD,
      newPassword: 'brand-new-password',
    });
    expect(bobRes.status).toBe(200);

    t.clock.now = new Date(t.clock.now.getTime() + 15 * MIN + 1000);
    expect((await change(PASSWORD)).status).toBe(200);
  });

  it('改成功后旧密码错误计数清零', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const auth = sessionFor(t, u);
    const change = (currentPassword: string, newPassword: string) =>
      webRequest(t, auth, 'POST', '/api/web/account/password', { currentPassword, newPassword });
    for (let i = 0; i < 4; i++) expect((await change('wrong', 'password-two')).status).toBe(400);
    expect((await change(PASSWORD, 'password-two')).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await change('wrong', 'password-three')).status).toBe(400);
    expect((await change('password-two', 'password-three')).status).toBe(200);
  });
});
