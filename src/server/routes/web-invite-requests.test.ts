import { describe, expect, it } from 'vitest';
import { createUser, makeTestContext, sessionFor, webRequest, type TestContext, type WebAuth } from '../test/helpers';
import { sha256Hex } from '../lib/ids';
import { NEVER_EXPIRES } from '../accounts/invite-codes';
import { setInviteRequestsOpen } from '../accounts/settings';
import {
  insertInviteRequest,
  INVITE_REQUEST_MAX_PENDING,
  INVITE_REQUEST_MAX_PER_BLOCK,
  INVITE_REQUEST_MAX_PER_IP,
} from '../accounts/invite-requests';
import {
  formatInviteCode,
  INVITE_NOTE_MAX,
  REQUEST_CONTACT_MAX,
  REQUEST_NAME_MAX,
  REQUEST_REASON_MAX,
  REQUEST_REJECT_REASON_MAX,
} from '../../shared/invite-code';
import type { ApiErrorBody, ApiErrorItem } from '../../shared/api-error';
import type { InviteRequestRow, InviteRow, UserRow } from '../auth/rows';
import type {
  AuthResponse,
  CreateInviteRequestResponse,
  InviteRequestListResponse,
  InviteRequestResponse,
  InviteRequestSettings,
  InviteRequestStatusResponse,
  InviteRequestSummaryResponse,
  SessionResponse,
} from '../../shared/web-api';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const PUBLIC_URL = 'https://briefing.example.com';

const FORM = { name: '林小雨', contact: 'lin@briefing.example.com', reason: '想给团队的 Agent 用，方便批阅方案。' };

async function body<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function errorOf(res: Response): Promise<ApiErrorItem> {
  return (await body<ApiErrorBody>(res)).error;
}

const ip = (last: number) => ({ 'x-forwarded-for': `203.0.113.${last}` });

interface Setup {
  t: TestContext;
  admin: UserRow;
  adminAuth: WebAuth;
}

async function setup(): Promise<Setup> {
  const t = makeTestContext({ trustProxy: true });
  const admin = await createUser(t, { username: 'admin', isAdmin: true });
  return { t, admin, adminAuth: sessionFor(t, admin) };
}

function submit(t: TestContext, form: Record<string, unknown> = FORM, headers: Record<string, string> = ip(1)) {
  return webRequest(t, null, 'POST', '/api/web/invite-requests', form, headers);
}

async function submitOk(t: TestContext, form: Record<string, unknown> = FORM, headers: Record<string, string> = ip(1)) {
  const res = await submit(t, form, headers);
  expect(res.status).toBe(201);
  return body<CreateInviteRequestResponse>(res);
}

function status(t: TestContext, token: string) {
  return webRequest(t, null, 'GET', `/api/web/invite-requests/status/${encodeURIComponent(token)}`);
}

function rowByToken(t: TestContext, token: string): InviteRequestRow | undefined {
  return t.deps.db.get<InviteRequestRow>('SELECT * FROM invite_requests WHERE status_token_hash = ?', sha256Hex(token));
}

function requestCount(t: TestContext): number {
  return t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM invite_requests')!.n;
}

function inviteCount(t: TestContext): number {
  return t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM invites')!.n;
}

function approve(t: TestContext, auth: WebAuth | null, requestId: string, payload: unknown = {}) {
  return webRequest(t, auth, 'POST', `/api/web/admin/invite-requests/${requestId}/approve`, payload);
}

function reject(t: TestContext, auth: WebAuth | null, requestId: string, payload: unknown = {}) {
  return webRequest(t, auth, 'POST', `/api/web/admin/invite-requests/${requestId}/reject`, payload);
}

function setOpen(t: TestContext, auth: WebAuth, open: unknown) {
  return webRequest(t, auth, 'PUT', '/api/web/admin/invite-requests/settings', { open });
}

/** 提交一条申请，返回令牌和申请 id。 */
async function newRequest(t: TestContext, form: Record<string, unknown> = FORM, headers: Record<string, string> = ip(1)) {
  const { token } = await submitOk(t, form, headers);
  return { token, id: rowByToken(t, token)!.id };
}

describe('提交申请', () => {
  it('201 返回查询链接和令牌，库里只存令牌的哈希，字段 trim 后保存', async () => {
    const { t } = await setup();
    const res = await submit(t, { name: '  林小雨 ', contact: ' lin@briefing.example.com\t', reason: '\n 第一行\n\t第二行 \n' });
    expect(res.status).toBe(201);
    const data = await body<CreateInviteRequestResponse>(res);
    expect(Object.keys(data).sort()).toEqual(['statusUrl', 'token']);
    expect(data.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(data.statusUrl).toBe(`${PUBLIC_URL}/apply/${data.token}`);

    const row = rowByToken(t, data.token)!;
    expect(row).toMatchObject({
      name: '林小雨',
      contact: 'lin@briefing.example.com',
      reason: '第一行\n\t第二行',
      status: 'pending',
      reject_reason: null,
      invite_id: null,
      decided_by: null,
      decided_at: null,
      created_at: t.clock.now.toISOString(),
    });
    expect(row.id).toMatch(/^rq_/);
    expect(JSON.stringify(row)).not.toContain(data.token);
  });

  it('字段缺失、超长、含控制字符返回 400 带 field，不入库、不计入限速', async () => {
    const { t } = await setup();
    const cases: [Record<string, unknown>, string][] = [
      [{ ...FORM, name: '' }, 'name'],
      [{ ...FORM, name: '   ' }, 'name'],
      [{ contact: FORM.contact, reason: FORM.reason }, 'name'],
      [{ ...FORM, name: 'x'.repeat(REQUEST_NAME_MAX + 1) }, 'name'],
      [{ ...FORM, name: '林\n小雨' }, 'name'],
      [{ ...FORM, name: 123 }, 'name'],
      [{ ...FORM, contact: 'c'.repeat(REQUEST_CONTACT_MAX + 1) }, 'contact'],
      [{ ...FORM, contact: 'lin\u0007@briefing.example.com' }, 'contact'],
      [{ ...FORM, reason: '理'.repeat(REQUEST_REASON_MAX + 1) }, 'reason'],
      [{ ...FORM, reason: '正常\u202e反转' }, 'reason'],
      [{ ...FORM, reason: '第一行\r\n第二行' }, 'reason'],
      // 原始长度在 zod 里就被挡住，不会进到后面的处理
      [{ ...FORM, name: 'x'.repeat(100_000) }, 'name'],
      [{ ...FORM, reason: 'x'.repeat(100_000) }, 'reason'],
      [{ ...FORM, website: 'x'.repeat(100_000) }, 'website'],
    ];
    for (const [form, field] of cases) {
      const res = await submit(t, form);
      expect(res.status, JSON.stringify(form).slice(0, 80)).toBe(400);
      expect(await errorOf(res)).toMatchObject({ code: 'invalid_request', field });
    }

    // 几个字段同时出错时逐条列出
    const all = await body<ApiErrorBody>(await submit(t, { name: '', contact: '', reason: '' }));
    expect(all.errors.map((e) => e.field)).toEqual(['name', 'contact', 'reason']);
    expect(all.error.message).toBe('请填写称呼');
    expect(requestCount(t)).toBe(0);

    // 刚好到上限的可以提交（按字符数计，emoji 算一个）；上面的失败不计入同一 IP 的次数
    await submitOk(t, { name: '😀'.repeat(REQUEST_NAME_MAX), contact: 'c'.repeat(REQUEST_CONTACT_MAX), reason: '理'.repeat(REQUEST_REASON_MAX) });
    await submitOk(t);
    await submitOk(t);
    expect(requestCount(t)).toBe(3);
  });

  it('机器人字段非空：返回看起来正常的 201，但不入库、查询 404，同样计入限速', async () => {
    const { t } = await setup();
    const res = await submit(t, { ...FORM, website: 'https://spam.example.com' }, ip(7));
    expect(res.status).toBe(201);
    const data = await body<CreateInviteRequestResponse>(res);
    expect(Object.keys(data).sort()).toEqual(['statusUrl', 'token']);
    expect(data.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(data.statusUrl).toBe(`${PUBLIC_URL}/apply/${data.token}`);
    expect(requestCount(t)).toBe(0);
    expect((await status(t, data.token)).status).toBe(404);

    // 机器人的字段不合格时和真人一样是 400
    expect((await submit(t, { ...FORM, name: '', website: 'x' }, ip(7))).status).toBe(400);

    for (let i = 1; i < INVITE_REQUEST_MAX_PER_IP; i++) {
      expect((await submit(t, { ...FORM, website: 'https://spam.example.com' }, ip(7))).status).toBe(201);
    }
    const blocked = await submit(t, FORM, ip(7));
    expect(blocked.status).toBe(429);
    expect((await errorOf(blocked)).code).toBe('rate_limited');
    expect(requestCount(t)).toBe(0);
  });

  it('同一 IP 每小时 3 次：第 4 次 429 带 Retry-After，一小时后恢复，别的 IP 不受影响', async () => {
    const { t } = await setup();
    for (let i = 0; i < INVITE_REQUEST_MAX_PER_IP; i++) await submitOk(t, FORM, ip(10));
    const blocked = await submit(t, FORM, ip(10));
    expect(blocked.status).toBe(429);
    const retry = Number(blocked.headers.get('retry-after'));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(3600);
    const err = await errorOf(blocked);
    expect(err.code).toBe('rate_limited');
    expect(err.hint).toBeTruthy();
    expect(requestCount(t)).toBe(3);

    await submitOk(t, FORM, ip(11));

    t.clock.now = new Date(t.clock.now.getTime() + 59 * MIN);
    expect((await submit(t, FORM, ip(10))).status).toBe(429);
    t.clock.now = new Date(t.clock.now.getTime() + 1 * MIN + 1000);
    await submitOk(t, FORM, ip(10));
    expect(requestCount(t)).toBe(5);
  });

  it(`IPv6 同一个 /48 里换 /64 也绕不过：最多 ${INVITE_REQUEST_MAX_PER_BLOCK} 次；别的 /48 和 IPv4 不受影响`, async () => {
    const { t } = await setup();
    // 同一个 /48（2001:db8:7::/48）下的不同 /64，每个 /64 先提交到上限
    let ok = 0;
    for (let sub = 1; ok < INVITE_REQUEST_MAX_PER_BLOCK; sub++) {
      for (let i = 1; i <= INVITE_REQUEST_MAX_PER_IP && ok < INVITE_REQUEST_MAX_PER_BLOCK; i++, ok++) {
        await submitOk(t, FORM, { 'x-forwarded-for': `2001:db8:7:${sub}::${i}` });
      }
    }
    const blocked = await submit(t, FORM, { 'x-forwarded-for': '2001:db8:7:ff::1' });
    expect(blocked.status).toBe(429);
    expect((await errorOf(blocked)).code).toBe('rate_limited');
    await submitOk(t, FORM, { 'x-forwarded-for': '2001:db8:8:1::1' });
    await submitOk(t, FORM, ip(77));
    expect(requestCount(t)).toBe(INVITE_REQUEST_MAX_PER_BLOCK + 2);
  });

  it('/48 到上限时被拒的请求不占用自己 /64 的额度（并发时也一样），提示说明是网段上限', async () => {
    const { t } = await setup();
    // 同一个 /48 里别的 /64 先用掉 5 次
    for (let i = 1; i <= INVITE_REQUEST_MAX_PER_BLOCK - 1; i++) await submitOk(t, FORM, { 'x-forwarded-for': `2001:db8:9:${i}::1` });
    t.clock.now = new Date(t.clock.now.getTime() + 30 * MIN);
    const a = { 'x-forwarded-for': '2001:db8:9:aa::1' };
    const results = await Promise.all([submit(t, FORM, a), submit(t, FORM, a), submit(t, FORM, a)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 429, 429]);
    const rejected = results.find((r) => r.status === 429)!;
    expect((await errorOf(rejected)).hint).toContain(`同一网段每小时最多提交 ${INVITE_REQUEST_MAX_PER_BLOCK} 次申请`);
    // /48 的窗口过了以后，A 只用过 1 次，还能再提交
    t.clock.now = new Date(t.clock.now.getTime() + 31 * MIN);
    await submitOk(t, FORM, a);
  });

  it('读请求体期间入口被关掉：拒绝，不入库', async () => {
    const { t } = await setup();
    const payload = new TextEncoder().encode(JSON.stringify(FORM));
    let closed = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        // 请求体读到一半时管理员关掉入口
        if (!closed) {
          closed = true;
          setInviteRequestsOpen(t.deps, false);
        }
        controller.enqueue(payload);
        controller.close();
      },
    }, { highWaterMark: 0 }); // 只在真正读请求体时才 pull，保证关入口发生在路由开头的检查之后
    const res = await t.app.request('/api/web/invite-requests', {
      method: 'POST',
      // 带上 content-length：bodyLimit 中间件只看这个头、不预先读流，请求体要到路由里的 readJson 才读
      headers: { 'content-type': 'application/json', 'content-length': String(payload.byteLength), ...ip(88) },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(closed).toBe(true);
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe('requests_closed');
    expect(requestCount(t)).toBe(0);
  });

  it('IPv6 同一个 /64 算一个 IP；并发提交也只放行 3 次', async () => {
    const { t } = await setup();
    for (let i = 1; i <= INVITE_REQUEST_MAX_PER_IP; i++) await submitOk(t, FORM, { 'x-forwarded-for': `2001:db8:0:5::${i}` });
    expect((await submit(t, FORM, { 'x-forwarded-for': '2001:db8:0:5:abcd::99' })).status).toBe(429);
    await submitOk(t, FORM, { 'x-forwarded-for': '2001:db8:0:6::1' });

    const results = await Promise.all(Array.from({ length: 10 }, () => submit(t, FORM, ip(20))));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201).length).toBe(INVITE_REQUEST_MAX_PER_IP);
    expect(statuses.filter((s) => s === 429).length).toBe(10 - INVITE_REQUEST_MAX_PER_IP);
    expect(requestCount(t)).toBe(4 + INVITE_REQUEST_MAX_PER_IP);
  });

  it('待处理到 50 条后 429 too_many_pending（不计入 IP 次数），已处理的不算，处理掉一条后恢复', async () => {
    const { t, adminAuth } = await setup();
    // 已处理的不占名额
    for (let i = 0; i < 5; i++) insertInviteRequest(t.deps, FORM);
    t.deps.db.run("UPDATE invite_requests SET status = 'rejected', decided_at = ?", t.clock.now.toISOString());
    for (let i = 0; i < INVITE_REQUEST_MAX_PENDING - 1; i++) insertInviteRequest(t.deps, FORM);
    await submitOk(t, FORM, ip(30));

    for (let i = 0; i < INVITE_REQUEST_MAX_PER_IP + 1; i++) {
      const res = await submit(t, FORM, ip(31));
      expect(res.status).toBe(429);
      const err = await errorOf(res);
      expect(err.code).toBe('too_many_pending');
      expect(err.message).toBe('待处理的申请太多了，请过些时候再来');
    }
    const summary = await body<InviteRequestSummaryResponse>(
      await webRequest(t, adminAuth, 'GET', '/api/web/admin/invite-requests/summary'),
    );
    expect(summary).toEqual({ pending: INVITE_REQUEST_MAX_PENDING, open: true });

    const first = t.deps.db.get<{ id: string }>("SELECT id FROM invite_requests WHERE status = 'pending' ORDER BY rowid LIMIT 1")!;
    expect((await reject(t, adminAuth, first.id)).status).toBe(200);
    // 被 too_many_pending 挡掉的几次没有占用这个 IP 的次数
    await submitOk(t, FORM, ip(31));

    // 并发冲上限也只放行到 50 条
    expect((await reject(t, adminAuth, t.deps.db.get<{ id: string }>("SELECT id FROM invite_requests WHERE status = 'pending' LIMIT 1")!.id)).status).toBe(200);
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => submit(t, FORM, ip(40 + i))));
    expect(results.filter((r) => r.status === 201).length).toBe(1);
    expect(t.deps.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM invite_requests WHERE status = 'pending'")!.n).toBe(
      INVITE_REQUEST_MAX_PENDING,
    );
  });

  it('入口关闭：提交 403，查询仍可用，session 的 inviteRequestsOpen 为 false；重新打开后恢复', async () => {
    const { t, adminAuth } = await setup();
    const { token, id } = await newRequest(t);

    const closed = await setOpen(t, adminAuth, false);
    expect(closed.status).toBe(200);
    expect(await body<InviteRequestSettings>(closed)).toEqual({ open: false });

    const res = await submit(t, FORM, ip(2));
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toMatchObject({ code: 'requests_closed' });
    expect((await submit(t, { ...FORM, website: 'x' }, ip(2))).status).toBe(403);
    expect(requestCount(t)).toBe(1);

    expect((await status(t, token)).status).toBe(200);
    const session = await body<SessionResponse>(await webRequest(t, null, 'GET', '/api/web/session'));
    expect(session.inviteRequestsOpen).toBe(false);
    const list = await body<InviteRequestListResponse>(await webRequest(t, adminAuth, 'GET', '/api/web/admin/invite-requests'));
    expect(list.open).toBe(false);
    // 关闭期间管理员照样能处理已有的申请
    expect((await approve(t, adminAuth, id)).status).toBe(200);

    // 设置值不合法
    for (const payload of [{ open: 'no' }, { open: 1 }, {}]) {
      const bad = await webRequest(t, adminAuth, 'PUT', '/api/web/admin/invite-requests/settings', payload);
      expect(bad.status).toBe(400);
      expect(await errorOf(bad)).toMatchObject({ code: 'invalid_request', field: 'open' });
    }

    expect(await body<InviteRequestSettings>(await setOpen(t, adminAuth, true))).toEqual({ open: true });
    await submitOk(t, FORM, ip(2));
    expect((await body<SessionResponse>(await webRequest(t, null, 'GET', '/api/web/session'))).inviteRequestsOpen).toBe(true);
  });
});

describe('查询进度', () => {
  it('待处理：只有称呼、状态和时间，不返回联系方式和理由', async () => {
    const { t } = await setup();
    const { token } = await newRequest(t, { name: '林小雨', contact: 'secret-contact@briefing.example.com', reason: '秘密理由' });
    const res = await status(t, token);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('secret-contact');
    expect(text).not.toContain('秘密理由');
    expect(JSON.parse(text)).toEqual({
      status: 'pending',
      name: '林小雨',
      createdAt: t.clock.now.toISOString(),
      decidedAt: null,
      rejectReason: null,
      invite: null,
    } satisfies InviteRequestStatusResponse);
  });

  it('用错的令牌只能得到 404，看不到别的申请', async () => {
    const { t } = await setup();
    const a = await newRequest(t, { ...FORM, name: '申请人甲' });
    const b = await newRequest(t, { ...FORM, name: '申请人乙' });
    const wrong = [
      'x',
      a.id,
      sha256Hex(a.token),
      a.token.slice(0, -1),
      `${a.token}x`,
      a.token.toUpperCase() === a.token ? a.token.toLowerCase() : a.token.toUpperCase(),
      'A'.repeat(201),
      'A'.repeat(5000),
      '../../admin/invite-requests',
    ];
    for (const token of wrong) {
      const res = await status(t, token);
      expect(res.status, token.slice(0, 40)).toBe(404);
      const text = await res.text();
      expect(text).not.toContain('申请人');
      expect((JSON.parse(text) as ApiErrorBody).error.code).toBe('request_not_found');
    }
    expect((await webRequest(t, null, 'GET', '/api/web/invite-requests/status/')).status).toBe(404);
    expect((await body<InviteRequestStatusResponse>(await status(t, b.token))).name).toBe('申请人乙');
    expect((await body<InviteRequestStatusResponse>(await status(t, a.token))).name).toBe('申请人甲');
  });
});

describe('管理员处理申请', () => {
  it('列表：待处理在前按提交时间升序，其余按处理时间倒序；带联系方式、理由、处理人和邀请码', async () => {
    const { t, adminAuth } = await setup();
    const t0 = t.clock.now.getTime();
    const ids: string[] = [];
    for (let i = 1; i <= 4; i++) {
      t.clock.now = new Date(t0 + i * MIN);
      ids.push((await newRequest(t, { name: `申请人${i}`, contact: `c${i}@briefing.example.com`, reason: `理由 ${i}\n第二行` }, ip(i))).id);
    }
    const [r1, r2, r3, r4] = ids as [string, string, string, string];
    t.clock.now = new Date(t0 + 10 * MIN);
    expect((await approve(t, adminAuth, r2)).status).toBe(200);
    t.clock.now = new Date(t0 + 20 * MIN);
    expect((await reject(t, adminAuth, r1, { reason: '暂时只对熟人开放' })).status).toBe(200);

    const res = await webRequest(t, adminAuth, 'GET', '/api/web/admin/invite-requests');
    expect(res.status).toBe(200);
    const list = await body<InviteRequestListResponse>(res);
    expect(list.items.map((r) => r.id)).toEqual([r3, r4, r1, r2]);
    expect(list.pending).toBe(2);
    expect(list.open).toBe(true);

    const [i3, , i1, i2] = list.items;
    expect(i3).toEqual({
      id: r3,
      name: '申请人3',
      contact: 'c3@briefing.example.com',
      reason: '理由 3\n第二行',
      status: 'pending',
      createdAt: new Date(t0 + 3 * MIN).toISOString(),
      decidedAt: null,
      decidedByUsername: null,
      rejectReason: null,
      invite: null,
    });
    expect(i1).toMatchObject({
      status: 'rejected',
      decidedAt: new Date(t0 + 20 * MIN).toISOString(),
      decidedByUsername: 'admin',
      rejectReason: '暂时只对熟人开放',
      invite: null,
    });
    expect(i2).toMatchObject({ status: 'approved', decidedAt: new Date(t0 + 10 * MIN).toISOString(), decidedByUsername: 'admin' });
    expect(i2!.invite).toEqual({ id: expect.stringMatching(/^iv_/), code: expect.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/), status: 'active', useCount: 0, maxUses: 1 });

    const summary = await body<InviteRequestSummaryResponse>(await webRequest(t, adminAuth, 'GET', '/api/web/admin/invite-requests/summary'));
    expect(summary).toEqual({ pending: 2, open: true });
  });

  it('通过：默认 1 次、30 天、备注「申请：<称呼>」；查询页拿到邀请码和 registerUrl', async () => {
    const { t, admin, adminAuth } = await setup();
    const { token, id } = await newRequest(t);
    t.clock.now = new Date(t.clock.now.getTime() + HOUR);
    const res = await approve(t, adminAuth, id);
    expect(res.status).toBe(200);
    const { request } = await body<InviteRequestResponse>(res);
    expect(request).toMatchObject({ id, status: 'approved', decidedAt: t.clock.now.toISOString(), decidedByUsername: 'admin' });

    const row = rowByToken(t, token)!;
    expect(row.invite_id).toBe(request.invite!.id);
    expect(row.decided_by).toBe(admin.id);
    const invite = t.deps.db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', row.invite_id)!;
    expect(invite).toMatchObject({
      note: '申请：林小雨',
      max_uses: 1,
      use_count: 0,
      created_by: admin.id,
      expires_at: new Date(t.clock.now.getTime() + 30 * DAY).toISOString(),
      used_at: null,
      revoked_at: null,
    });
    expect(formatInviteCode(invite.code!)).toBe(request.invite!.code);

    const s = await body<InviteRequestStatusResponse>(await status(t, token));
    expect(s).toEqual({
      status: 'approved',
      name: '林小雨',
      createdAt: row.created_at,
      decidedAt: t.clock.now.toISOString(),
      rejectReason: null,
      invite: {
        code: request.invite!.code,
        status: 'active',
        expiresAt: invite.expires_at,
        registerUrl: `${PUBLIC_URL}/register?code=${request.invite!.code}`,
      },
    } satisfies InviteRequestStatusResponse);

    // 过期后查询页显示 expired
    t.clock.now = new Date(t.clock.now.getTime() + 30 * DAY);
    expect((await body<InviteRequestStatusResponse>(await status(t, token))).invite?.status).toBe('expired');
  });

  it('通过时可以指定次数、长期有效和备注；备注为空白时用默认值，默认备注截到 100 个字符', async () => {
    const { t, adminAuth } = await setup();
    const a = await newRequest(t);
    const res = await approve(t, adminAuth, a.id, { maxUses: 5, expiresInDays: null, note: '  给小雨的团队  ' });
    expect(res.status).toBe(200);
    const { request } = await body<InviteRequestResponse>(res);
    expect(request.invite).toMatchObject({ maxUses: 5, useCount: 0, status: 'active' });
    const inv = t.deps.db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', request.invite!.id)!;
    expect(inv).toMatchObject({ max_uses: 5, expires_at: NEVER_EXPIRES, note: '给小雨的团队' });
    expect((await body<InviteRequestStatusResponse>(await status(t, a.token))).invite?.expiresAt).toBeNull();

    const b = await newRequest(t);
    const rb = await body<InviteRequestResponse>(await approve(t, adminAuth, b.id, { note: '   ', expiresInDays: 7 }));
    const invB = t.deps.db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', rb.request.invite!.id)!;
    expect(invB.note).toBe('申请：林小雨');
    expect(invB.expires_at).toBe(new Date(t.clock.now.getTime() + 7 * DAY).toISOString());

    // 库里已有的长称呼（绕过表单校验写入）：默认备注按字符截断
    const c = await newRequest(t);
    t.deps.db.run('UPDATE invite_requests SET name = ? WHERE id = ?', '名'.repeat(120), c.id);
    const rc = await body<InviteRequestResponse>(await approve(t, adminAuth, c.id));
    const invC = t.deps.db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', rc.request.invite!.id)!;
    expect(Array.from(invC.note).length).toBe(INVITE_NOTE_MAX);
    expect(invC.note.startsWith('申请：名名')).toBe(true);
  });

  it('通过的参数不合法时 400 带 field，申请仍是待处理、没有生成邀请码', async () => {
    const { t, adminAuth } = await setup();
    const { id } = await newRequest(t);
    const cases: [Record<string, unknown>, string][] = [
      [{ maxUses: 0 }, 'maxUses'],
      [{ maxUses: 1001 }, 'maxUses'],
      [{ maxUses: 1.5 }, 'maxUses'],
      [{ maxUses: '3' }, 'maxUses'],
      [{ maxUses: null }, 'maxUses'],
      [{ expiresInDays: 0 }, 'expiresInDays'],
      [{ expiresInDays: 366 }, 'expiresInDays'],
      [{ expiresInDays: 'forever' }, 'expiresInDays'],
      [{ note: '第一行\n第二行' }, 'note'],
      [{ note: 'x'.repeat(INVITE_NOTE_MAX + 1) }, 'note'],
      [{ note: 'x'.repeat(100_000) }, 'note'],
    ];
    for (const [payload, field] of cases) {
      const res = await approve(t, adminAuth, id, payload);
      expect(res.status, JSON.stringify(payload).slice(0, 60)).toBe(400);
      expect(await errorOf(res)).toMatchObject({ code: 'invalid_request', field });
    }
    expect(t.deps.db.get<InviteRequestRow>('SELECT * FROM invite_requests WHERE id = ?', id)!.status).toBe('pending');
    expect(inviteCount(t)).toBe(0);
  });

  it('拒绝：可以带原因（trim 后保存）或不带；原因超长、含换行 400', async () => {
    const { t, adminAuth } = await setup();
    const a = await newRequest(t);
    const b = await newRequest(t);
    const c = await newRequest(t);
    t.clock.now = new Date(t.clock.now.getTime() + MIN);

    const ra = await reject(t, adminAuth, a.id, { reason: '  暂时只对熟人开放  ' });
    expect(ra.status).toBe(200);
    expect((await body<InviteRequestResponse>(ra)).request).toMatchObject({
      status: 'rejected',
      rejectReason: '暂时只对熟人开放',
      decidedByUsername: 'admin',
      invite: null,
    });
    expect(await body<InviteRequestStatusResponse>(await status(t, a.token))).toMatchObject({
      status: 'rejected',
      rejectReason: '暂时只对熟人开放',
      decidedAt: t.clock.now.toISOString(),
      invite: null,
    });

    const rb = await body<InviteRequestResponse>(await reject(t, adminAuth, b.id, { reason: '   ' }));
    expect(rb.request.rejectReason).toBeNull();
    expect((await body<InviteRequestStatusResponse>(await status(t, b.token))).rejectReason).toBeNull();

    for (const reason of ['x'.repeat(REQUEST_REJECT_REASON_MAX + 1), '第一行\n第二行', 'x\u0000y']) {
      const res = await reject(t, adminAuth, c.id, { reason });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toMatchObject({ code: 'invalid_request', field: 'reason' });
    }
    expect(rowByToken(t, c.token)!.status).toBe('pending');
    expect(inviteCount(t)).toBe(0);
  });

  it('重复处理 409 request_decided（并发通过也只成功一次），不存在的申请 404', async () => {
    const { t, adminAuth } = await setup();
    const a = await newRequest(t);
    const b = await newRequest(t);
    const c = await newRequest(t);

    expect((await approve(t, adminAuth, a.id)).status).toBe(200);
    const again = await approve(t, adminAuth, a.id);
    expect(again.status).toBe(409);
    expect(await errorOf(again)).toMatchObject({ code: 'request_decided' });
    expect((await reject(t, adminAuth, a.id)).status).toBe(409);

    expect((await reject(t, adminAuth, b.id)).status).toBe(200);
    expect((await approve(t, adminAuth, b.id)).status).toBe(409);
    expect((await reject(t, adminAuth, b.id, { reason: '换个原因' })).status).toBe(409);
    expect(rowByToken(t, b.token)!.reject_reason).toBeNull();

    const results = await Promise.all([approve(t, adminAuth, c.id), approve(t, adminAuth, c.id), reject(t, adminAuth, c.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(inviteCount(t)).toBe(results[0]!.status === 200 || results[1]!.status === 200 ? 2 : 1);

    for (const res of [
      await approve(t, adminAuth, 'rq_0000000000000000'),
      await reject(t, adminAuth, 'rq_0000000000000000'),
      await webRequest(t, adminAuth, 'DELETE', '/api/web/admin/invite-requests/rq_0000000000000000'),
    ]) {
      expect(res.status).toBe(404);
      expect(await errorOf(res)).toMatchObject({ code: 'request_not_found' });
    }
  });

  it('删除：任何状态都能删，删除后查询 404，生成的邀请码还在、还能用', async () => {
    const { t, adminAuth } = await setup();
    const a = await newRequest(t);
    const b = await newRequest(t);
    const c = await newRequest(t);
    const { request } = await body<InviteRequestResponse>(await approve(t, adminAuth, a.id));
    expect((await reject(t, adminAuth, b.id)).status).toBe(200);

    for (const r of [a, b, c]) {
      const res = await webRequest(t, adminAuth, 'DELETE', `/api/web/admin/invite-requests/${r.id}`);
      expect(res.status).toBe(200);
      expect(await body(res)).toEqual({ ok: true });
      expect((await status(t, r.token)).status).toBe(404);
    }
    expect(requestCount(t)).toBe(0);
    expect((await body<InviteRequestListResponse>(await webRequest(t, adminAuth, 'GET', '/api/web/admin/invite-requests'))).items).toEqual([]);
    expect((await webRequest(t, adminAuth, 'DELETE', `/api/web/admin/invite-requests/${a.id}`)).status).toBe(404);

    const inv = t.deps.db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', request.invite!.id)!;
    expect(formatInviteCode(inv.code!)).toBe(request.invite!.code);
    const reg = await webRequest(t, null, 'POST', '/api/web/register', {
      code: request.invite!.code,
      username: 'linxiaoyu',
      password: 'a-good-password',
    });
    expect(reg.status).toBe(200);
  });

  it('申请内容原样存取，不做 HTML 处理', async () => {
    const { t, adminAuth } = await setup();
    const form = {
      name: '<script>alert(1)</script>',
      contact: '<a href="javascript:alert(1)">点我</a>',
      reason: '<img src=x onerror=alert(1)>\n&amp; &lt;b&gt; "引号" \'单引号\'',
    };
    const { token, id } = await newRequest(t, form);
    expect(rowByToken(t, token)).toMatchObject(form);

    const res = await webRequest(t, adminAuth, 'GET', '/api/web/admin/invite-requests');
    expect(res.headers.get('content-type')).toContain('application/json');
    const item = (await body<InviteRequestListResponse>(res)).items[0]!;
    expect({ name: item.name, contact: item.contact, reason: item.reason }).toEqual(form);
    expect((await body<InviteRequestStatusResponse>(await status(t, token))).name).toBe(form.name);

    const rejected = await body<InviteRequestResponse>(await reject(t, adminAuth, id, { reason: '<b>不行</b> &amp;' }));
    expect(rejected.request.rejectReason).toBe('<b>不行</b> &amp;');
    expect((await body<InviteRequestStatusResponse>(await status(t, token))).rejectReason).toBe('<b>不行</b> &amp;');
  });
});

describe('越权', () => {
  it('管理接口：未登录 401、普通用户 403、管理员缺 CSRF 403，状态都不变', async () => {
    const { t, adminAuth } = await setup();
    const user = await createUser(t, { username: 'alice' });
    const userAuth = sessionFor(t, user);
    const { id } = await newRequest(t);

    const endpoints: [string, string, unknown?][] = [
      ['GET', '/api/web/admin/invite-requests'],
      ['GET', '/api/web/admin/invite-requests/summary'],
      ['PUT', '/api/web/admin/invite-requests/settings', { open: false }],
      ['POST', `/api/web/admin/invite-requests/${id}/approve`, {}],
      ['POST', `/api/web/admin/invite-requests/${id}/reject`, { reason: '越权' }],
      ['DELETE', `/api/web/admin/invite-requests/${id}`],
    ];
    for (const [method, path, payload] of endpoints) {
      const anon = await webRequest(t, null, method, path, payload);
      expect(anon.status, `${method} ${path}`).toBe(401);
      expect((await errorOf(anon)).code).toBe('not_logged_in');

      const normal = await webRequest(t, userAuth, method, path, payload);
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

    const row = t.deps.db.get<InviteRequestRow>('SELECT * FROM invite_requests WHERE id = ?', id)!;
    expect(row.status).toBe('pending');
    expect(row.reject_reason).toBeNull();
    expect(inviteCount(t)).toBe(0);
    expect((await body<SessionResponse>(await webRequest(t, null, 'GET', '/api/web/session'))).inviteRequestsOpen).toBe(true);
  });
});

describe('完整一圈', () => {
  it('提交 → 通过 → 查询拿码 → 注册成功 → 同一个码再注册被拒', async () => {
    const { t, adminAuth } = await setup();
    const { token, statusUrl } = await submitOk(t);
    expect(statusUrl.endsWith(`/apply/${token}`)).toBe(true);
    const id = rowByToken(t, token)!.id;

    expect((await body<InviteRequestStatusResponse>(await status(t, token))).status).toBe('pending');
    expect((await approve(t, adminAuth, id)).status).toBe(200);

    const s = await body<InviteRequestStatusResponse>(await status(t, token));
    expect(s.status).toBe('approved');
    const code = s.invite!.code;
    expect(s.invite!.registerUrl).toBe(`${PUBLIC_URL}/register?code=${code}`);

    // 手输时大小写、连字符随意
    const reg = await webRequest(t, null, 'POST', '/api/web/register', {
      code: code.toLowerCase().replace(/-/g, ' '),
      username: 'linxiaoyu',
      password: 'a-good-password',
    });
    expect(reg.status).toBe(200);
    const auth = await body<AuthResponse>(reg);
    expect(auth.user.username).toBe('linxiaoyu');
    const inviteId = rowByToken(t, token)!.invite_id;
    expect(t.deps.db.get<UserRow>('SELECT * FROM users WHERE id = ?', auth.user.id)!.invite_id).toBe(inviteId);

    const after = await body<InviteRequestStatusResponse>(await status(t, token));
    expect(after.invite!.status).toBe('exhausted');
    const list = await body<InviteRequestListResponse>(await webRequest(t, adminAuth, 'GET', '/api/web/admin/invite-requests'));
    expect(list.items[0]!.invite).toMatchObject({ status: 'exhausted', useCount: 1, maxUses: 1 });

    const again = await webRequest(t, null, 'POST', '/api/web/register', { code, username: 'someone-else', password: 'a-good-password' });
    expect(again.status).toBe(400);
    expect((await errorOf(again)).code).toBe('invalid_invite');
    expect(t.deps.db.get<UserRow>('SELECT * FROM users WHERE username_lower = ?', 'someone-else')).toBeUndefined();

    // 邀请码被删除后：申请仍是 approved，invite 为 null
    t.deps.db.run('DELETE FROM invites WHERE id = ?', inviteId);
    expect(await body<InviteRequestStatusResponse>(await status(t, token))).toMatchObject({ status: 'approved', invite: null });
  });
});
