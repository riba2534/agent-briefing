import { describe, expect, it, vi } from 'vitest';
import { createUser, makeTestContext, sessionFor, webRequest, type TestContext, type WebAuth } from '../test/helpers';
import { findUserByUsername } from '../auth/users';
import type { InviteRow, UserRow } from '../auth/rows';
import { newId, randomToken, sha256Hex } from '../lib/ids';
import { NEVER_EXPIRES } from '../accounts/invite-codes';
import {
  INVITE_GUESS_MAX_FAILS,
  INVITE_GUESS_WINDOW_MS,
  REGISTER_MAX_PER_IP,
  REGISTER_WINDOW_MS,
} from '../accounts/register-limit';
import { INVITE_CODE_ALPHABET } from '../../shared/invite-code';
import type { ApiErrorBody } from '../../shared/api-error';
import type {
  AuthResponse,
  CreateInviteResponse,
  InviteCheckResponse,
  InviteDTO,
  InviteListResponse,
  InviteResponse,
} from '../../shared/web-api';

const PASSWORD = 'a-good-password';
const MIN = 60 * 1000;
const DAY = 24 * 3600 * 1000;
const PUBLIC_URL = 'https://briefing.example.com';
const CODE_RE = new RegExp(`^[${INVITE_CODE_ALPHABET}]{4}-[${INVITE_CODE_ALPHABET}]{4}-[${INVITE_CODE_ALPHABET}]{4}$`);

async function body<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function errorOf(res: Response) {
  return (await body<ApiErrorBody>(res)).error;
}

async function setup(opts: { trustProxy?: boolean } = {}) {
  const t = makeTestContext(opts);
  const admin = await createUser(t, { username: 'admin', isAdmin: true });
  return { t, admin, adminAuth: sessionFor(t, admin) };
}

function ipHeader(ip?: string): Record<string, string> {
  return ip ? { 'x-forwarded-for': ip } : {};
}

async function createInvite(t: TestContext, auth: WebAuth, payload: Record<string, unknown> = {}): Promise<InviteDTO> {
  const res = await webRequest(t, auth, 'POST', '/api/web/admin/invites', payload);
  expect(res.status).toBe(201);
  return (await body<CreateInviteResponse>(res)).invite;
}

function register(t: TestContext, payload: Record<string, unknown>, ip?: string): Promise<Response> {
  return webRequest(t, null, 'POST', '/api/web/register', { password: PASSWORD, ...payload }, ipHeader(ip));
}

function checkCode(t: TestContext, code: string, ip?: string): Promise<Response> {
  return webRequest(t, null, 'GET', `/api/web/invites/${encodeURIComponent(code)}`, undefined, ipHeader(ip));
}

async function listInvites(t: TestContext, auth: WebAuth): Promise<InviteDTO[]> {
  const res = await webRequest(t, auth, 'GET', '/api/web/admin/invites');
  expect(res.status).toBe(200);
  return (await body<InviteListResponse>(res)).items;
}

function inviteRow(t: TestContext, id: string): InviteRow | undefined {
  return t.deps.db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', id);
}

function userRow(t: TestContext, username: string): UserRow | undefined {
  return findUserByUsername(t.deps, username);
}

function count(t: TestContext, sql: string, ...params: string[]): number {
  return t.deps.db.get<{ n: number }>(sql, ...params)?.n ?? 0;
}

function later(t: TestContext, ms: number): void {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
}

/** 按上一版程序（main 3edb06b）的写法插一条一次性邀请链接：只有 token_hash，没有 code。返回令牌原文和 id。 */
function insertLegacyInvite(t: TestContext, createdBy: UserRow, opts: { usedBy?: UserRow; note?: string } = {}) {
  const token = randomToken();
  const id = newId('iv');
  const now = t.deps.now();
  t.deps.db.run(
    `INSERT INTO invites (id, token_hash, created_by, note, created_at, expires_at, used_at, used_by, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    id,
    sha256Hex(token),
    createdBy.id,
    opts.note ?? '',
    now.toISOString(),
    new Date(now.getTime() + 7 * DAY).toISOString(),
    opts.usedBy ? now.toISOString() : null,
    opts.usedBy?.id ?? null,
  );
  return { token, id };
}

/** 直接往 invite_requests 插一条已通过的申请（申请接口在 routes/web-invite-requests.ts）。 */
function insertRequest(t: TestContext, inviteId: string | null, name: string): string {
  const id = newId('rq');
  const now = t.deps.now().toISOString();
  t.deps.db.run(
    `INSERT INTO invite_requests (id, status_token_hash, name, contact, reason, status, reject_reason, invite_id, decided_by, created_at, decided_at)
     VALUES (?, ?, ?, 'demo@briefing.example.com', '想试用', ?, NULL, ?, NULL, ?, ?)`,
    id,
    sha256Hex(randomToken()),
    name,
    inviteId ? 'approved' : 'pending',
    inviteId,
    now,
    inviteId ? now : null,
  );
  return id;
}

describe('新建邀请码', () => {
  it('默认 1 次、7 天；返回显示格式的邀请码和注册链接，库里存规范化形式', async () => {
    const { t, adminAuth } = await setup();
    const inv = await createInvite(t, adminAuth);
    expect(inv.code).toMatch(CODE_RE);
    expect(inv).toEqual({
      id: expect.stringMatching(/^iv_/),
      kind: 'code',
      code: inv.code,
      registerUrl: `${PUBLIC_URL}/register?code=${inv.code}`,
      note: '',
      createdAt: t.clock.now.toISOString(),
      createdByUsername: 'admin',
      expiresAt: new Date(t.clock.now.getTime() + 7 * DAY).toISOString(),
      maxUses: 1,
      useCount: 0,
      revokedAt: null,
      status: 'active',
      users: [],
      request: null,
    });
    const row = inviteRow(t, inv.id)!;
    expect(row.code).toBe(inv.code!.replace(/-/g, ''));
    expect(row.max_uses).toBe(1);
    expect(row.use_count).toBe(0);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.used_at).toBeNull();
  });

  it('备注去掉首尾空白，可用次数、有效期按参数；null 为长期（库里写 NEVER_EXPIRES）', async () => {
    const { t, adminAuth } = await setup();
    const a = await createInvite(t, adminAuth, { note: '  给 Bob  ', maxUses: 5, expiresInDays: 30 });
    expect(a).toMatchObject({ note: '给 Bob', maxUses: 5, useCount: 0, status: 'active' });
    expect(a.expiresAt).toBe(new Date(t.clock.now.getTime() + 30 * DAY).toISOString());
    const b = await createInvite(t, adminAuth, { expiresInDays: null });
    expect(b.expiresAt).toBeNull();
    expect(b.maxUses).toBe(1);
    expect(inviteRow(t, b.id)!.expires_at).toBe(NEVER_EXPIRES);
    // 边界值
    const c = await createInvite(t, adminAuth, { note: '备'.repeat(100), maxUses: 1000, expiresInDays: 365 });
    expect(c).toMatchObject({ maxUses: 1000, expiresAt: new Date(t.clock.now.getTime() + 365 * DAY).toISOString() });
    expect(new Set([a.code, b.code, c.code]).size).toBe(3);
  });

  it('参数不合法返回 400 invalid_request 并指明字段，不入库', async () => {
    const { t, adminAuth } = await setup();
    const cases: [Record<string, unknown>, string][] = [
      [{ note: '备'.repeat(101) }, 'note'],
      [{ note: '第一行\n第二行' }, 'note'],
      [{ note: 'abc\u202e' }, 'note'],
      [{ note: 123 }, 'note'],
      [{ maxUses: 0 }, 'maxUses'],
      [{ maxUses: 1001 }, 'maxUses'],
      [{ maxUses: 1.5 }, 'maxUses'],
      [{ maxUses: '3' }, 'maxUses'],
      [{ maxUses: null }, 'maxUses'],
      [{ expiresInDays: 0 }, 'expiresInDays'],
      [{ expiresInDays: 366 }, 'expiresInDays'],
      [{ expiresInDays: 2.5 }, 'expiresInDays'],
      [{ expiresInDays: '7' }, 'expiresInDays'],
    ];
    for (const [payload, field] of cases) {
      const res = await webRequest(t, adminAuth, 'POST', '/api/web/admin/invites', payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(await errorOf(res), JSON.stringify(payload)).toMatchObject({ code: 'invalid_request', field });
    }
    const bad = await errorOf(await webRequest(t, adminAuth, 'POST', '/api/web/admin/invites', { maxUses: 0 }));
    expect(bad.message).toBe('可用次数是 1–1000 的整数');
    expect(count(t, 'SELECT COUNT(*) AS n FROM invites')).toBe(0);
  });
});

describe('邀请码列表', () => {
  it('按创建时间倒序；带用它注册的用户（按注册时间升序）、来源申请、旧链接和四种状态', async () => {
    const { t, admin, adminAuth } = await setup();
    const expired = await createInvite(t, adminAuth, { note: '过期', expiresInDays: 1 });
    later(t, 2 * DAY);
    const legacy = insertLegacyInvite(t, admin, { note: '旧链接' });
    later(t, MIN);
    const multi = await createInvite(t, adminAuth, { note: '多次', maxUses: 3 });
    later(t, MIN);
    const exhausted = await createInvite(t, adminAuth, { note: '一次' });
    later(t, MIN);
    const revoked = await createInvite(t, adminAuth, { note: '吊销' });
    expect((await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${revoked.id}/revoke`)).status).toBe(200);
    const requestId = insertRequest(t, multi.id, '小明');
    insertRequest(t, null, '还没处理');

    later(t, MIN);
    expect((await register(t, { code: multi.code, username: 'carol' })).status).toBe(200);
    later(t, MIN);
    expect((await register(t, { code: exhausted.code, username: 'dave' })).status).toBe(200);
    later(t, MIN);
    expect((await register(t, { code: multi.code, username: 'bob' })).status).toBe(200);
    later(t, MIN);
    expect((await register(t, { code: multi.code, username: 'erin' })).status).toBe(200);
    // 被删除的用户不在列表里
    t.deps.db.run('DELETE FROM users WHERE username = ?', 'erin');

    const items = await listInvites(t, adminAuth);
    expect(items.map((i) => i.note)).toEqual(['吊销', '一次', '多次', '旧链接', '过期']);
    const byNote = Object.fromEntries(items.map((i) => [i.note, i]));
    expect(byNote['过期']).toMatchObject({ status: 'expired', useCount: 0, users: [], request: null });
    expect(byNote['吊销']).toMatchObject({ status: 'revoked', revokedAt: expect.any(String), users: [], request: null });
    expect(byNote['一次']).toMatchObject({ status: 'exhausted', useCount: 1, maxUses: 1 });
    expect(byNote['一次']!.users.map((u) => u.username)).toEqual(['dave']);

    const m = byNote['多次']!;
    expect(m.status).toBe('exhausted');
    expect(m.useCount).toBe(3);
    expect(m.request).toEqual({ id: requestId, name: '小明' });
    const carol = userRow(t, 'carol')!;
    const bob = userRow(t, 'bob')!;
    expect(m.users).toEqual([
      { id: carol.id, username: 'carol', createdAt: carol.created_at },
      { id: bob.id, username: 'bob', createdAt: bob.created_at },
    ]);

    expect(byNote['旧链接']).toEqual({
      id: legacy.id,
      kind: 'link',
      code: null,
      registerUrl: null,
      note: '旧链接',
      createdAt: expect.any(String),
      createdByUsername: 'admin',
      expiresAt: expect.any(String),
      maxUses: 1,
      useCount: 0,
      revokedAt: null,
      status: 'active',
      users: [],
      request: null,
    });

    // 同一个时刻：一个有效、一个已过期
    const active = await createInvite(t, adminAuth, { note: '有效' });
    expect((await listInvites(t, adminAuth)).find((i) => i.id === active.id)?.status).toBe('active');
    expect(expired.status).toBe('active');
  });

  it('查询次数不随条数增长', async () => {
    const { t, admin, adminAuth } = await setup();
    const queries = async () => {
      const spies = [vi.spyOn(t.deps.db, 'get'), vi.spyOn(t.deps.db, 'all'), vi.spyOn(t.deps.db, 'run')];
      const items = await listInvites(t, adminAuth);
      const n = spies.reduce((sum, s) => sum + s.mock.calls.length, 0);
      for (const s of spies) s.mockRestore();
      return { n, items };
    };
    const seed = async (k: number) => {
      for (let i = 0; i < k; i++) {
        const inv = await createInvite(t, adminAuth, { maxUses: 2 });
        insertRequest(t, inv.id, `申请人${i}`);
        insertLegacyInvite(t, admin);
        // 直接把用户挂到邀请上，不走注册接口（注册接口按 IP 限速）
        const u = await createUser(t, { username: `user${k}x${i}` });
        t.deps.db.run('UPDATE users SET invite_id = ? WHERE id = ?', inv.id, u.id);
      }
    };
    await seed(1);
    const small = await queries();
    await seed(10);
    const big = await queries();
    expect(small.items.length).toBe(2);
    expect(big.items.length).toBe(22);
    expect(big.items.filter((i) => i.users.length === 1 && i.request).length).toBe(11);
    expect(big.n).toBe(small.n);
  });
});

describe('注册', () => {
  it('用邀请码注册：直接登录，用户记下 invite_id，一次性的码用完后写 used_at / used_by', async () => {
    const { t, adminAuth } = await setup();
    const inv = await createInvite(t, adminAuth);
    later(t, MIN);
    const res = await register(t, { code: inv.code, username: 'Carol', email: ' carol@briefing.example.com ' });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/^__Host-ab_session=/);
    const data = await body<AuthResponse>(res);
    const carol = userRow(t, 'carol')!;
    expect(data.user).toEqual({ id: carol.id, username: 'Carol', email: 'carol@briefing.example.com', isAdmin: false, createdAt: carol.created_at });
    expect(carol.invite_id).toBe(inv.id);
    const row = inviteRow(t, inv.id)!;
    expect(row).toMatchObject({ use_count: 1, used_at: t.clock.now.toISOString(), used_by: carol.id, revoked_at: null });
    // 新会话可用
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    const session = await webRequest(t, { cookie, csrf: data.csrfToken, user: carol }, 'GET', '/api/web/session');
    expect((await body<{ user: { id: string } }>(session)).user.id).toBe(carol.id);

    const again = await register(t, { code: inv.code, username: 'dave' });
    expect(again.status).toBe(400);
    expect(await errorOf(again)).toEqual({
      code: 'invalid_invite',
      message: '邀请码无效、已用完、已过期或已吊销',
      field: 'code',
      hint: '请向管理员索取新的邀请码，或者申请一个',
    });
    expect(userRow(t, 'dave')).toBeUndefined();
  });

  it('可用 3 次的码：用 3 次后再注册被拒；用到最后一次才写 used_at / used_by', async () => {
    const { t, adminAuth } = await setup();
    const inv = await createInvite(t, adminAuth, { maxUses: 3 });
    for (const [i, name] of ['user1', 'user2'].entries()) {
      later(t, MIN);
      expect((await register(t, { code: inv.code, username: name })).status).toBe(200);
      expect(inviteRow(t, inv.id)).toMatchObject({ use_count: i + 1, used_at: null, used_by: null });
      expect(await body<InviteCheckResponse>(await checkCode(t, inv.code!))).toEqual({ valid: true, expiresAt: inv.expiresAt });
    }
    later(t, MIN);
    expect((await register(t, { code: inv.code, username: 'user3' })).status).toBe(200);
    const user3 = userRow(t, 'user3')!;
    expect(inviteRow(t, inv.id)).toMatchObject({ use_count: 3, used_at: t.clock.now.toISOString(), used_by: user3.id });
    const fourth = await register(t, { code: inv.code, username: 'user4' });
    expect(fourth.status).toBe(400);
    expect((await errorOf(fourth)).code).toBe('invalid_invite');
    expect(userRow(t, 'user4')).toBeUndefined();
    expect(inviteRow(t, inv.id)!.use_count).toBe(3);
    expect(await body<InviteCheckResponse>(await checkCode(t, inv.code!))).toEqual({ valid: false, expiresAt: null });
    const dto = (await listInvites(t, adminAuth)).find((i) => i.id === inv.id)!;
    expect(dto.status).toBe('exhausted');
    expect(dto.users.map((u) => u.username)).toEqual(['user1', 'user2', 'user3']);
  });

  it('过期的码被拒（拨时钟）；长期有效的码一直能用', async () => {
    const { t, adminAuth } = await setup();
    const inv = await createInvite(t, adminAuth, { expiresInDays: 1 });
    const forever = await createInvite(t, adminAuth, { expiresInDays: null, maxUses: 2 });
    later(t, DAY - 1000);
    expect(await body<InviteCheckResponse>(await checkCode(t, inv.code!))).toEqual({ valid: true, expiresAt: inv.expiresAt });
    expect(await body<InviteCheckResponse>(await checkCode(t, forever.code!))).toEqual({ valid: true, expiresAt: null });
    later(t, 1000);
    expect(await body<InviteCheckResponse>(await checkCode(t, inv.code!))).toEqual({ valid: false, expiresAt: null });
    const res = await register(t, { code: inv.code, username: 'late' });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('invalid_invite');
    expect(userRow(t, 'late')).toBeUndefined();
    expect(inviteRow(t, inv.id)!.use_count).toBe(0);

    later(t, 3650 * DAY);
    expect((await register(t, { code: forever.code, username: 'patient' })).status).toBe(200);
    expect(userRow(t, 'patient')!.invite_id).toBe(forever.id);
  });

  it('吊销后被拒', async () => {
    const { t, adminAuth } = await setup();
    const inv = await createInvite(t, adminAuth, { maxUses: 5 });
    expect((await register(t, { code: inv.code, username: 'first' })).status).toBe(200);
    expect((await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${inv.id}/revoke`)).status).toBe(200);
    expect(await body<InviteCheckResponse>(await checkCode(t, inv.code!))).toEqual({ valid: false, expiresAt: null });
    const res = await register(t, { code: inv.code, username: 'second' });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('invalid_invite');
    expect(inviteRow(t, inv.id)!.use_count).toBe(1);
  });

  it('邀请码不区分大小写，忽略空格和连字符；旧字段名 token 也接受', async () => {
    const { t, adminAuth } = await setup();
    const inv = await createInvite(t, adminAuth, { maxUses: 3 });
    const raw = inv.code!.replace(/-/g, '');
    const lower = inv.code!.toLowerCase();
    expect(await body<InviteCheckResponse>(await checkCode(t, lower))).toMatchObject({ valid: true });
    expect(await body<InviteCheckResponse>(await checkCode(t, raw))).toMatchObject({ valid: true });
    expect(await body<InviteCheckResponse>(await checkCode(t, ` ${raw.slice(0, 6)} ${raw.slice(6).toLowerCase()} `))).toMatchObject({
      valid: true,
    });
    expect((await register(t, { code: ` ${lower.replace(/-/g, ' ')} `, username: 'spaced' })).status).toBe(200);
    expect((await register(t, { code: raw.toLowerCase(), username: 'plain' })).status).toBe(200);
    expect((await register(t, { token: inv.code, username: 'oldfield' })).status).toBe(200);
    for (const name of ['spaced', 'plain', 'oldfield']) expect(userRow(t, name)!.invite_id).toBe(inv.id);
    expect(inviteRow(t, inv.id)!.use_count).toBe(3);
  });

  it('缺邀请码 400 invalid_request；用户名、密码、邮箱不合格或用户名被占用时不扣次数', async () => {
    const { t, adminAuth } = await setup();
    await createUser(t, { username: 'taken' });
    const inv = await createInvite(t, adminAuth);
    const missing = await register(t, { username: 'nocode' });
    expect(missing.status).toBe(400);
    expect(await errorOf(missing)).toMatchObject({ code: 'invalid_request', field: 'code' });
    const cases: [Record<string, unknown>, number, string, string][] = [
      [{ username: 'ab' }, 400, 'invalid_request', 'username'],
      [{ username: 'okname', password: 'short' }, 400, 'invalid_request', 'password'],
      [{ username: 'okname', email: 'not-an-email' }, 400, 'invalid_request', 'email'],
      [{ username: 'TAKEN' }, 409, 'username_taken', 'username'],
    ];
    for (const [payload, status, code, field] of cases) {
      const res = await register(t, { code: inv.code, ...payload });
      expect(res.status, JSON.stringify(payload)).toBe(status);
      expect(await errorOf(res)).toMatchObject({ code, field });
    }
    expect(inviteRow(t, inv.id)).toMatchObject({ use_count: 0, used_at: null });
    expect(count(t, 'SELECT COUNT(*) AS n FROM users')).toBe(2);
    expect((await register(t, { code: inv.code, username: 'okname' })).status).toBe(200);
  });

  it('注册成功时删除浏览器里的旧会话和全部已过期的会话，未过期的保留', async () => {
    const { t, admin, adminAuth } = await setup();
    const u = await createUser(t, { username: 'alice' });
    const sessionCount = () => count(t, 'SELECT COUNT(*) AS n FROM sessions');
    const inv = await createInvite(t, adminAuth, { expiresInDays: 60 });
    const stale = sessionFor(t, u); // 30 天后过期
    later(t, 10 * DAY);
    const fresh = sessionFor(t, u);
    later(t, 21 * DAY); // stale、adminAuth 已过期
    const current = sessionFor(t, admin); // 浏览器里当前的会话，注册后被新会话替换
    expect(sessionCount()).toBe(4);
    const reg = await webRequest(t, current, 'POST', '/api/web/register', { code: inv.code, username: 'carol', password: PASSWORD });
    expect(reg.status).toBe(200);
    const left = t.deps.db.all<{ id: string; user_id: string }>('SELECT id, user_id FROM sessions');
    expect(left.length).toBe(2);
    expect(left.map((s) => s.id)).toContain(sha256Hex(fresh.cookie.split('=')[1]!));
    expect(left.map((s) => s.user_id)).toContain(userRow(t, 'carol')!.id);
    expect(left.map((s) => s.id)).not.toContain(sha256Hex(stale.cookie.split('=')[1]!));
    expect(left.map((s) => s.id)).not.toContain(sha256Hex(current.cookie.split('=')[1]!));
  });
});

describe('并发注册', () => {
  it('可用 3 次的码同时来 10 个注册请求：恰好 3 个成功，其余 400', async () => {
    const { t, adminAuth } = await setup({ trustProxy: true });
    const inv = await createInvite(t, adminAuth, { maxUses: 3 });
    const runSpy = vi.spyOn(t.deps.db, 'run');
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => register(t, { code: inv.code, username: `racer${i}` }, `203.0.113.${i + 1}`)),
    );
    // 10 个请求都通过了事务外的预检查、进入事务尝试扣次数，说明请求确实交错执行了
    const attempts = runSpy.mock.calls.filter(([sql]) => sql.includes('use_count = use_count + 1')).length;
    runSpy.mockRestore();
    expect(attempts).toBe(10);

    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200).length).toBe(3);
    expect(statuses.filter((s) => s === 400).length).toBe(7);
    for (const r of results.filter((r) => r.status === 400)) expect((await errorOf(r)).code).toBe('invalid_invite');

    const row = inviteRow(t, inv.id)!;
    expect(row.use_count).toBe(3);
    expect(row.used_at).not.toBeNull();
    const winners = t.deps.db.all<UserRow>("SELECT * FROM users WHERE username LIKE 'racer%' ORDER BY created_at, rowid");
    expect(winners.length).toBe(3);
    for (const w of winners) expect(w.invite_id).toBe(inv.id);
    expect(winners.map((w) => w.id)).toContain(row.used_by);
    expect(count(t, 'SELECT COUNT(*) AS n FROM users')).toBe(4);
    const dto = (await listInvites(t, adminAuth)).find((i) => i.id === inv.id)!;
    expect(dto).toMatchObject({ status: 'exhausted', useCount: 3 });
    expect(dto.users.map((u) => u.id).sort()).toEqual(winners.map((w) => w.id).sort());
  });
});

describe('猜码限速', () => {
  it(`同一 IP 拿错码 ${INVITE_GUESS_MAX_FAILS} 次后两个接口都 429（码正确也一样），别的 IP 不受影响，15 分钟后恢复`, async () => {
    const { t, adminAuth } = await setup({ trustProxy: true });
    const inv = await createInvite(t, adminAuth, { maxUses: 2 });
    const used = await createInvite(t, adminAuth);
    expect((await register(t, { code: used.code, username: 'early' }, '198.51.100.99')).status).toBe(200);
    const ip = '198.51.100.7';
    // 10 次失败：不存在的码、格式不对、已用完，GET 和 POST 都算
    const fails: (() => Promise<Response>)[] = [
      () => checkCode(t, 'ZZZZ-ZZZZ-ZZZZ', ip),
      () => checkCode(t, '2222-3333-4444', ip),
      () => checkCode(t, 'abc', ip),
      () => checkCode(t, 'O0O0-1111-IIII', ip),
      () => checkCode(t, 'x'.repeat(300), ip),
      () => checkCode(t, used.code!, ip),
      () => register(t, { code: 'ZZZZ-ZZZZ-ZZZY', username: 'guess1' }, ip),
      () => register(t, { code: 'not a code', username: 'guess2' }, ip),
      () => register(t, { code: used.code, username: 'guess3' }, ip),
      () => register(t, { token: randomToken(), username: 'guess4' }, ip),
    ];
    expect(fails.length).toBe(INVITE_GUESS_MAX_FAILS);
    for (const f of fails) {
      const res = await f();
      expect([200, 400]).toContain(res.status);
      if (res.status === 200) expect((await body<InviteCheckResponse>(res)).valid).toBe(false);
      else expect((await errorOf(res)).code).toBe('invalid_invite');
    }

    const blockedGet = await checkCode(t, inv.code!, ip);
    expect(blockedGet.status).toBe(429);
    const retry = Number(blockedGet.headers.get('retry-after'));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(INVITE_GUESS_WINDOW_MS / 1000);
    const err = await errorOf(blockedGet);
    expect(err.code).toBe('rate_limited');
    expect(err.hint).toBeTruthy();
    const blockedPost = await register(t, { code: inv.code, username: 'blocked' }, ip);
    expect(blockedPost.status).toBe(429);
    expect(blockedPost.headers.get('retry-after')).toBeTruthy();
    expect((await errorOf(blockedPost)).code).toBe('rate_limited');
    expect(userRow(t, 'blocked')).toBeUndefined();
    expect(inviteRow(t, inv.id)!.use_count).toBe(0);

    // 别的 IP 不受影响
    expect(await body<InviteCheckResponse>(await checkCode(t, inv.code!, '198.51.100.8'))).toMatchObject({ valid: true });

    later(t, INVITE_GUESS_WINDOW_MS - 2000);
    expect((await checkCode(t, inv.code!, ip)).status).toBe(429);
    later(t, 3000);
    expect(await body<InviteCheckResponse>(await checkCode(t, inv.code!, ip))).toMatchObject({ valid: true });
    expect((await register(t, { code: inv.code, username: 'patient' }, ip)).status).toBe(200);
  });

  it('并发猜码绕不过去：同一 IP 同时 20 个错码请求，恰好 10 个被处理', async () => {
    const { t } = await setup({ trustProxy: true });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => checkCode(t, `ZZZZ-ZZZZ-ZZ${INVITE_CODE_ALPHABET[i]}${INVITE_CODE_ALPHABET[i]}`, '198.51.100.30')),
    );
    expect(results.filter((r) => r.status === 200).length).toBe(INVITE_GUESS_MAX_FAILS);
    expect(results.filter((r) => r.status === 429).length).toBe(20 - INVITE_GUESS_MAX_FAILS);
  });

  it('IPv6 同一个 /64 算一个 IP，别的 /64 不受影响', async () => {
    const { t, adminAuth } = await setup({ trustProxy: true });
    const inv = await createInvite(t, adminAuth);
    for (let i = 1; i <= INVITE_GUESS_MAX_FAILS; i++) {
      expect((await checkCode(t, 'ZZZZ-ZZZZ-ZZZZ', `2001:db8:0:0::${i.toString(16)}`)).status).toBe(200);
    }
    expect((await checkCode(t, inv.code!, '2001:db8::abcd:ffff:1')).status).toBe(429);
    expect((await register(t, { code: inv.code, username: 'rotated' }, '2001:db8:0:0:9::9')).status).toBe(429);
    expect(await body<InviteCheckResponse>(await checkCode(t, inv.code!, '2001:db8:0:1::1'))).toMatchObject({ valid: true });
  });

  it('跨站的检查请求（别的网站让访客浏览器发出的）直接 403，不计猜码次数', async () => {
    const { t, adminAuth } = await setup({ trustProxy: true });
    const inv = await createInvite(t, adminAuth);
    const ip = '198.51.100.40';
    for (let i = 0; i < INVITE_GUESS_MAX_FAILS + 5; i++) {
      const res = await webRequest(t, null, 'GET', '/api/web/invites/ZZZZ-ZZZZ-ZZZZ', undefined, {
        ...ipHeader(ip),
        'sec-fetch-site': 'cross-site',
      });
      expect(res.status).toBe(403);
      expect((await errorOf(res)).code).toBe('csrf_failed');
    }
    // 同源的检查和注册照常可用
    const ok = await checkCode(t, inv.code!, ip);
    expect(ok.status).toBe(200);
    expect((await body<InviteCheckResponse>(ok)).valid).toBe(true);
    expect((await register(t, { code: inv.code, username: 'visitor' }, ip)).status).toBe(200);
  });

  it('用户名被占用、密码不合格不算猜码失败', async () => {
    const { t, adminAuth } = await setup({ trustProxy: true });
    await createUser(t, { username: 'taken' });
    const inv = await createInvite(t, adminAuth);
    const ip = '198.51.100.40';
    for (let i = 0; i < 5; i++) expect((await register(t, { code: inv.code, username: `ok${i}`, password: 'short' }, ip)).status).toBe(400);
    for (let i = 0; i < 4; i++) expect((await register(t, { code: inv.code, username: 'taken' }, ip)).status).toBe(409);
    // 上面 9 次都不算：还能再错 10 次
    for (let i = 0; i < INVITE_GUESS_MAX_FAILS; i++) {
      expect(await body<InviteCheckResponse>(await checkCode(t, 'ZZZZ-ZZZZ-ZZZZ', ip))).toEqual({ valid: false, expiresAt: null });
    }
    expect((await checkCode(t, inv.code!, ip)).status).toBe(429);
    expect(inviteRow(t, inv.id)!.use_count).toBe(0);
  });
});

describe('注册次数限速', () => {
  it(`同一 IP 每小时最多 ${REGISTER_MAX_PER_IP} 次注册请求（不论成败），别的 IP 不受影响，一小时后恢复`, async () => {
    const { t, adminAuth } = await setup({ trustProxy: true });
    const inv = await createInvite(t, adminAuth, { maxUses: 100 });
    const ip = '203.0.113.50';
    // 成功、请求体不合法、密码太短、用户名被占用，都算
    const attempts: [Record<string, unknown>, number][] = [
      [{ code: inv.code, username: 'reg1' }, 200],
      [{ code: inv.code, username: 'reg2' }, 200],
      [{ code: inv.code, username: 'reg3' }, 200],
      [{ code: inv.code }, 400],
      [{ code: inv.code, username: 'reg4', password: 'short' }, 400],
      [{ code: inv.code, username: 'reg1' }, 409],
      [{ username: 'reg5' }, 400],
      [{ code: inv.code, username: 'reg6', email: 'bad' }, 400],
      [{ code: inv.code, username: 'x' }, 400],
      [{ code: inv.code, username: 'reg7' }, 200],
    ];
    expect(attempts.length).toBe(REGISTER_MAX_PER_IP);
    for (const [payload, status] of attempts) expect((await register(t, payload, ip)).status, JSON.stringify(payload)).toBe(status);

    const blocked = await register(t, { code: inv.code, username: 'reg8' }, ip);
    expect(blocked.status).toBe(429);
    const retry = Number(blocked.headers.get('retry-after'));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(REGISTER_WINDOW_MS / 1000);
    expect(await errorOf(blocked)).toMatchObject({ code: 'rate_limited', hint: expect.any(String) });
    expect(userRow(t, 'reg8')).toBeUndefined();
    // 注册次数不影响检查接口
    expect(await body<InviteCheckResponse>(await checkCode(t, inv.code!, ip))).toMatchObject({ valid: true });

    expect((await register(t, { code: inv.code, username: 'other' }, '203.0.113.51')).status).toBe(200);

    later(t, REGISTER_WINDOW_MS - 2000);
    expect((await register(t, { code: inv.code, username: 'reg8' }, ip)).status).toBe(429);
    later(t, 3000);
    expect((await register(t, { code: inv.code, username: 'reg8' }, ip)).status).toBe(200);
    expect(inviteRow(t, inv.id)!.use_count).toBe(6);
  });
});

describe('吊销与删除', () => {
  it('吊销有效的码；已吊销、已用完、已过期的原样返回；不存在 404', async () => {
    const { t, adminAuth } = await setup();
    const inv = await createInvite(t, adminAuth, { maxUses: 2 });
    const once = await createInvite(t, adminAuth);
    const short = await createInvite(t, adminAuth, { expiresInDays: 1 });
    expect((await register(t, { code: once.code, username: 'carol' })).status).toBe(200);
    later(t, MIN);
    const revokedAt = t.clock.now.toISOString();
    const res = await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${inv.id}/revoke`);
    expect(res.status).toBe(200);
    expect((await body<InviteResponse>(res)).invite).toMatchObject({ id: inv.id, status: 'revoked', revokedAt });

    later(t, MIN);
    const again = await body<InviteResponse>(await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${inv.id}/revoke`));
    expect(again.invite).toMatchObject({ status: 'revoked', revokedAt });

    const exhausted = await body<InviteResponse>(await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${once.id}/revoke`));
    expect(exhausted.invite).toMatchObject({ status: 'exhausted', revokedAt: null });
    expect(exhausted.invite.users.map((u) => u.username)).toEqual(['carol']);

    later(t, DAY);
    const expired = await body<InviteResponse>(await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${short.id}/revoke`));
    expect(expired.invite).toMatchObject({ status: 'expired', revokedAt: null });
    expect(inviteRow(t, short.id)!.revoked_at).toBeNull();

    const missing = await webRequest(t, adminAuth, 'POST', '/api/web/admin/invites/iv_doesnotexist0000/revoke');
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).code).toBe('invite_not_found');
  });

  it('有效的码删除前要先吊销（409）；删除后用户和申请的 invite_id 置空，用户和申请本身保留', async () => {
    const { t, admin, adminAuth } = await setup();
    const inv = await createInvite(t, adminAuth, { maxUses: 3 });
    expect((await register(t, { code: inv.code, username: 'carol' })).status).toBe(200);
    const requestId = insertRequest(t, inv.id, '小红');

    const active = await webRequest(t, adminAuth, 'DELETE', `/api/web/admin/invites/${inv.id}`);
    expect(active.status).toBe(409);
    expect((await errorOf(active)).code).toBe('invite_active');
    expect(inviteRow(t, inv.id)).toBeDefined();

    expect((await webRequest(t, adminAuth, 'POST', `/api/web/admin/invites/${inv.id}/revoke`)).status).toBe(200);
    const res = await webRequest(t, adminAuth, 'DELETE', `/api/web/admin/invites/${inv.id}`);
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ ok: true });
    expect(inviteRow(t, inv.id)).toBeUndefined();
    expect(userRow(t, 'carol')!.invite_id).toBeNull();
    expect(t.deps.db.get<{ invite_id: string | null }>('SELECT invite_id FROM invite_requests WHERE id = ?', requestId)).toEqual({
      invite_id: null,
    });
    expect((await webRequest(t, adminAuth, 'DELETE', `/api/web/admin/invites/${inv.id}`)).status).toBe(404);

    // 已用完、已过期、用过的旧链接不用吊销就能删
    const once = await createInvite(t, adminAuth);
    expect((await register(t, { code: once.code, username: 'dave' })).status).toBe(200);
    const short = await createInvite(t, adminAuth, { expiresInDays: 1 });
    const legacy = insertLegacyInvite(t, admin);
    expect((await register(t, { token: legacy.token, username: 'erin' })).status).toBe(200);
    later(t, DAY);
    for (const id of [once.id, short.id, legacy.id]) {
      expect((await webRequest(t, adminAuth, 'DELETE', `/api/web/admin/invites/${id}`)).status, id).toBe(200);
      expect(inviteRow(t, id)).toBeUndefined();
    }
    expect(userRow(t, 'dave')!.invite_id).toBeNull();
    expect(userRow(t, 'erin')!.invite_id).toBeNull();
    expect(await listInvites(t, adminAuth)).toEqual([]);
  });
});

describe('越权', () => {
  it('全部 /admin/invites* 接口：未登录 401，普通用户 403，缺 CSRF 403；检查接口不泄露邀请详情', async () => {
    const { t, adminAuth } = await setup();
    const inv = await createInvite(t, adminAuth, { note: '内部备注' });
    const user = sessionFor(t, await createUser(t, { username: 'mallory' }));
    const endpoints: [string, string, unknown?][] = [
      ['GET', '/api/web/admin/invites'],
      ['POST', '/api/web/admin/invites', { note: 'x' }],
      ['POST', `/api/web/admin/invites/${inv.id}/revoke`],
      ['DELETE', `/api/web/admin/invites/${inv.id}`],
    ];
    for (const [method, path, payload] of endpoints) {
      const anon = await webRequest(t, null, method, path, payload);
      expect(anon.status, `${method} ${path}`).toBe(401);
      expect((await errorOf(anon)).code).toBe('not_logged_in');
      const normal = await webRequest(t, user, method, path, payload);
      expect(normal.status, `${method} ${path}`).toBe(403);
      expect((await errorOf(normal)).code).toBe('admin_only');
      if (method !== 'GET') {
        const noCsrf = await t.app.request(path, {
          method,
          headers: { cookie: adminAuth.cookie, 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
        });
        expect(noCsrf.status, `${method} ${path}`).toBe(403);
        expect((await errorOf(noCsrf)).code).toBe('csrf_failed');
      }
    }
    // 状态没有被改动
    expect(count(t, 'SELECT COUNT(*) AS n FROM invites')).toBe(1);
    expect(inviteRow(t, inv.id)!.revoked_at).toBeNull();

    const check = await body<Record<string, unknown>>(await checkCode(t, inv.code!));
    expect(Object.keys(check).sort()).toEqual(['expiresAt', 'valid']);
  });
});

describe('旧邀请链接兼容', () => {
  it('上一版生成的一次性链接：检查有效，用 token 或 code 字段都能注册，用过后为 exhausted、再用被拒', async () => {
    const { t, admin, adminAuth } = await setup();
    const a = insertLegacyInvite(t, admin, { note: '旧 A' });
    const b = insertLegacyInvite(t, admin, { note: '旧 B' });
    const expiresAt = inviteRow(t, a.id)!.expires_at;
    expect(await body<InviteCheckResponse>(await checkCode(t, a.token))).toEqual({ valid: true, expiresAt });

    later(t, MIN);
    expect((await register(t, { token: a.token, username: 'oldtoken' })).status).toBe(200);
    expect((await register(t, { code: b.token, username: 'oldcode' })).status).toBe(200);
    const userA = userRow(t, 'oldtoken')!;
    const userB = userRow(t, 'oldcode')!;
    expect(userA.invite_id).toBe(a.id);
    expect(userB.invite_id).toBe(b.id);
    expect(inviteRow(t, a.id)).toMatchObject({ code: null, max_uses: 1, use_count: 1, used_at: t.clock.now.toISOString(), used_by: userA.id });
    expect(inviteRow(t, b.id)).toMatchObject({ use_count: 1, used_by: userB.id });

    expect(await body<InviteCheckResponse>(await checkCode(t, a.token))).toEqual({ valid: false, expiresAt: null });
    for (const payload of [{ token: a.token }, { code: b.token }]) {
      const res = await register(t, { ...payload, username: 'again' });
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('invalid_invite');
    }
    const items = await listInvites(t, adminAuth);
    expect(items.find((i) => i.id === a.id)).toMatchObject({
      kind: 'link',
      code: null,
      registerUrl: null,
      status: 'exhausted',
      useCount: 1,
      users: [{ id: userA.id, username: 'oldtoken', createdAt: userA.created_at }],
    });
  });

  it('上一版程序标记用过的链接（只写了 used_at，use_count 仍为 0）按已用完处理', async () => {
    const { t, admin, adminAuth } = await setup();
    const old = await createUser(t, { username: 'olduser' });
    const legacy = insertLegacyInvite(t, admin, { usedBy: old });
    expect(inviteRow(t, legacy.id)!.use_count).toBe(0);
    expect(await body<InviteCheckResponse>(await checkCode(t, legacy.token))).toEqual({ valid: false, expiresAt: null });
    const res = await register(t, { token: legacy.token, username: 'second' });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('invalid_invite');
    expect(inviteRow(t, legacy.id)!.use_count).toBe(0);
    expect((await listInvites(t, adminAuth))[0]).toMatchObject({ id: legacy.id, status: 'exhausted' });
  });
});
