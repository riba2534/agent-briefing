import { describe, expect, it } from 'vitest';
import {
  createKey,
  createSpace,
  createUser,
  makeTestContext,
  sessionFor,
  webRequest,
  type TestContext,
  type WebAuth,
} from '../test/helpers';
import type { UserRow } from '../auth/rows';
import {
  agentRequest,
  annotate,
  blockIn,
  call,
  EXAMPLE_MD,
  makeActor,
  publish,
  RECOMMENDED_ANSWERS,
  revised,
  submit,
  waitForWaiters,
  withSlug,
  withoutSlug,
  type Actor,
} from '../pages/test-fixtures';
import { createInviteCode } from '../accounts/invite-codes';
import { newId, randomToken, sha256Hex } from '../lib/ids';
import { formatInviteCode } from '../../shared/invite-code';
import type { AdminUserDTO, AdminUserListResponse } from '../../shared/web-api';

const PASSWORD = 'correct horse battery';

async function admin(t: TestContext, username = 'root'): Promise<WebAuth> {
  return sessionFor(t, await createUser(t, { username, isAdmin: true }));
}

async function listUsers(t: TestContext, auth: WebAuth): Promise<AdminUserDTO[]> {
  const r = await call(webRequest(t, auth, 'GET', '/api/web/admin/users'));
  expect(r.status).toBe(200);
  return (r.body as AdminUserListResponse).items;
}

function deleteUser(t: TestContext, auth: WebAuth | null, userId: string, confirmUsername: unknown) {
  return call(webRequest(t, auth, 'DELETE', `/api/web/admin/users/${userId}`, { confirmUsername }));
}

function count(t: TestContext, sql: string, ...params: string[]): number {
  return t.deps.db.get<{ n: number }>(sql, ...params)?.n ?? 0;
}

/** 按上一版的写法插一条旧邀请链接（code 为空，库里只存令牌的 SHA-256），返回 id 和令牌原文。 */
function insertLegacyInvite(t: TestContext, createdBy: string, note: string): { id: string; token: string } {
  const id = newId('iv');
  const token = randomToken();
  const now = t.deps.now();
  t.deps.db.run(
    `INSERT INTO invites (id, token_hash, created_by, note, created_at, expires_at, used_at, used_by, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
    id,
    sha256Hex(token),
    createdBy,
    note,
    now.toISOString(),
    new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString(),
  );
  return { id, token };
}

async function register(t: TestContext, body: Record<string, string>): Promise<string> {
  const r = await call(webRequest(t, null, 'POST', '/api/web/register', { password: PASSWORD, ...body }));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.user.id as string;
}

function tick(t: TestContext, ms = 1000): void {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
}

/** 一个空间下（含级联对象）的全部行，用来确认别的用户的数据一行不变。 */
function spaceRows(t: TestContext, spaceId: string): Record<string, unknown[]> {
  const db = t.deps.db;
  return {
    spaces: db.all('SELECT * FROM spaces WHERE id = ?', spaceId),
    folders: db.all('SELECT * FROM folders WHERE space_id = ? ORDER BY rowid', spaceId),
    api_keys: db.all('SELECT * FROM api_keys WHERE space_id = ? ORDER BY rowid', spaceId),
    pages: db.all('SELECT * FROM pages WHERE space_id = ? ORDER BY rowid', spaceId),
    page_versions: db.all(
      'SELECT v.* FROM page_versions v JOIN pages p ON p.id = v.page_id WHERE p.space_id = ? ORDER BY v.rowid',
      spaceId,
    ),
    reviews: db.all('SELECT r.* FROM reviews r JOIN pages p ON p.id = r.page_id WHERE p.space_id = ? ORDER BY r.rowid', spaceId),
    annotations: db.all(
      'SELECT a.* FROM annotations a JOIN pages p ON p.id = a.page_id WHERE p.space_id = ? ORDER BY a.rowid',
      spaceId,
    ),
    idempotency_keys: db.all(
      'SELECT i.* FROM idempotency_keys i JOIN api_keys k ON k.id = i.key_id WHERE k.space_id = ? ORDER BY i.rowid',
      spaceId,
    ),
  };
}

/** 给一个人造满数据：两个页面（一个有两版）、目录、批注、已提交的批阅、幂等记录、第二个会话。 */
async function populate(t: TestContext, actor: Actor, slug: string): Promise<{ pageId: string; secondSession: WebAuth }> {
  const md = withSlug(EXAMPLE_MD, slug);
  // front matter 里的 path 会建出两级目录
  const created = await call(agentRequest(t, actor.key.secret, 'POST', '/api/v1/pages', md));
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  // 不带 slug 的页面才记幂等键
  const noSlug = await call(
    agentRequest(t, actor.key.secret, 'POST', '/api/v1/pages', withoutSlug(EXAMPLE_MD), { 'idempotency-key': `${slug}-1` }),
  );
  expect(noSlug.status, JSON.stringify(noSlug.body)).toBe(201);
  const pageId = created.body.page.id as string;
  const ann = await annotate(t, actor.auth, pageId, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: '补充恢复演练的频率' });
  expect(ann.status).toBe(201);
  const sub = await submit(t, actor.auth, pageId, { version: 1, verdict: 'revise', answers: RECOMMENDED_ANSWERS });
  expect(sub.status).toBe(200);
  const v2 = await call(agentRequest(t, actor.key.secret, 'PUT', `/api/v1/pages/${slug}`, revised(md, 'v2')));
  expect(v2.status, JSON.stringify(v2.body)).toBe(200);
  return { pageId, secondSession: sessionFor(t, actor.user) };
}

describe('用户列表', () => {
  it('按注册时间升序，带注册时用的邀请：新邀请码、旧邀请链接、管理员初始化、邀请已删除', async () => {
    const t = makeTestContext();
    const root = await admin(t);

    tick(t);
    const code = createInviteCode(t.deps, root.user.id, { note: '给 alice', maxUses: 2, expiresInDays: 7 });
    // 输入不区分大小写、带连字符，返回的是显示格式
    const aliceId = await register(t, { code: formatInviteCode(code.code!).toLowerCase(), username: 'alice', email: 'alice@briefing.example.com' });

    tick(t);
    const legacy = insertLegacyInvite(t, root.user.id, '旧链接给 bob');
    const bobId = await register(t, { token: legacy.token, username: 'Bob' });

    tick(t);
    const doomed = createInviteCode(t.deps, root.user.id, { note: '会被删掉', maxUses: 1, expiresInDays: null });
    const carolId = await register(t, { code: doomed.code!, username: 'carol' });
    t.deps.db.run('DELETE FROM invites WHERE id = ?', doomed.id);

    tick(t);
    const dave = await createUser(t, { username: 'dave' });

    const items = await listUsers(t, root);
    expect(items.map((u) => u.username)).toEqual(['root', 'alice', 'Bob', 'carol', 'dave']);
    expect(items[0]).toEqual({
      id: root.user.id,
      username: 'root',
      email: null,
      isAdmin: true,
      createdAt: root.user.created_at,
      invite: null,
    });
    expect(items[1]).toEqual({
      id: aliceId,
      username: 'alice',
      email: 'alice@briefing.example.com',
      isAdmin: false,
      createdAt: expect.any(String),
      invite: { id: code.id, code: formatInviteCode(code.code!), note: '给 alice' },
    });
    expect(items[1]!.invite!.code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(items[2]).toMatchObject({ id: bobId, isAdmin: false, invite: { id: legacy.id, code: null, note: '旧链接给 bob' } });
    // 邀请被删除后 users.invite_id 由外键置空
    expect(items[3]).toMatchObject({ id: carolId, invite: null });
    expect(t.deps.db.get<{ invite_id: string | null }>('SELECT invite_id FROM users WHERE id = ?', carolId)!.invite_id).toBeNull();
    expect(items[4]).toMatchObject({ id: dave.id, invite: null });
    // 不带密码哈希等内部字段
    for (const u of items) expect(Object.keys(u).sort()).toEqual(['createdAt', 'email', 'id', 'invite', 'isAdmin', 'username']);
  });
});

describe('删除用户', () => {
  it('删除后 key 401、会话失效、空间和页面都没了，用过的邀请保留，别的用户不受影响', async () => {
    const t = makeTestContext();
    const root = await admin(t);
    const legacy = insertLegacyInvite(t, root.user.id, '给 alice');
    // alice 用旧邀请链接注册
    const aliceId = await register(t, { token: legacy.token, username: 'alice' });
    const aliceUser = t.deps.db.get<UserRow>('SELECT * FROM users WHERE id = ?', aliceId)!;
    const aliceSpace = createSpace(t, aliceUser, 'alice 的空间');
    const alice: Actor = { user: aliceUser, auth: sessionFor(t, aliceUser), space: aliceSpace, key: createKey(t, aliceSpace) };
    const bob = await makeActor(t, 'bob');

    const a = await populate(t, alice, 'alice-page');
    const b = await populate(t, bob, 'bob-page');
    // 注册时建的会话 + 两个测试会话
    expect(count(t, 'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', alice.user.id)).toBe(3);
    expect(count(t, 'SELECT COUNT(*) AS n FROM idempotency_keys WHERE key_id = ?', alice.key.id)).toBe(1);
    // 两人的每张表都有数据，后面的「全没了」「一行不变」才有意义
    for (const [table, rows] of Object.entries(spaceRows(t, alice.space.id))) expect(rows.length, `alice ${table}`).toBeGreaterThan(0);
    const bobBefore = spaceRows(t, bob.space.id);
    for (const [table, rows] of Object.entries(bobBefore)) expect(rows.length, `bob ${table}`).toBeGreaterThan(0);
    const bobUserBefore = t.deps.db.all('SELECT * FROM users WHERE id = ?', bob.user.id);
    const bobSessionsBefore = t.deps.db.all('SELECT * FROM sessions WHERE user_id = ? ORDER BY rowid', bob.user.id);
    const unusedInvite = createInviteCode(t.deps, root.user.id, { note: '没人用', maxUses: 3, expiresInDays: 7 });

    // alice 的 Agent 正挂着 wait：删除后等到超时，返回 401 而不是 pending
    const waiting = call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/alice-page/review?wait=1'));
    await waitForWaiters(t, a.pageId);

    const del = await deleteUser(t, root, alice.user.id, '  alice  ');
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(del.body).toEqual({ ok: true });

    const waited = await waiting;
    expect(waited.status).toBe(401);
    expect(waited.body.error.code).toBe('invalid_key');

    // key 调 /api/v1 一律 401
    for (const [method, path] of [
      ['GET', '/api/v1/pages'],
      ['GET', '/api/v1/pages/alice-page'],
      ['GET', '/api/v1/pages/alice-page/review'],
    ] as const) {
      const r = await call(agentRequest(t, alice.key.secret, method, path));
      expect(r.status, `${method} ${path}`).toBe(401);
      expect(r.body.error.code).toBe('invalid_key');
    }
    const repost = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages', withSlug(EXAMPLE_MD, 'again')));
    expect(repost.status).toBe(401);

    // 两个会话都失效
    for (const auth of [alice.auth, a.secondSession]) {
      expect((await call(webRequest(t, auth, 'GET', '/api/web/spaces'))).status).toBe(401);
      const s = await call(webRequest(t, auth, 'GET', '/api/web/session'));
      expect(s.status).toBe(200);
      expect(s.body.user).toBeNull();
    }

    // 库里他的数据全没了
    expect(count(t, 'SELECT COUNT(*) AS n FROM users WHERE id = ?', alice.user.id)).toBe(0);
    expect(count(t, 'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', alice.user.id)).toBe(0);
    expect(count(t, 'SELECT COUNT(*) AS n FROM spaces WHERE owner_id = ?', alice.user.id)).toBe(0);
    expect(spaceRows(t, alice.space.id)).toEqual({
      spaces: [],
      folders: [],
      api_keys: [],
      pages: [],
      page_versions: [],
      reviews: [],
      annotations: [],
      idempotency_keys: [],
    });
    expect(count(t, 'SELECT COUNT(*) AS n FROM pages WHERE id = ?', a.pageId)).toBe(0);
    expect(count(t, 'SELECT COUNT(*) AS n FROM page_versions WHERE page_id = ?', a.pageId)).toBe(0);
    expect(count(t, 'SELECT COUNT(*) AS n FROM reviews WHERE page_id = ?', a.pageId)).toBe(0);
    expect(count(t, 'SELECT COUNT(*) AS n FROM annotations WHERE page_id = ?', a.pageId)).toBe(0);
    expect(count(t, 'SELECT COUNT(*) AS n FROM api_keys WHERE created_by = ?', alice.user.id)).toBe(0);
    expect(t.deps.db.all('PRAGMA foreign_key_check')).toEqual([]);

    // 他用过的邀请还在，仍是用完状态，used_by 置空
    expect(t.deps.db.get('SELECT used_at IS NOT NULL AS used, used_by, use_count FROM invites WHERE id = ?', legacy.id)).toEqual({
      used: 1,
      used_by: null,
      use_count: 1,
    });
    expect(count(t, 'SELECT COUNT(*) AS n FROM invites WHERE id = ?', unusedInvite.id)).toBe(1);

    // bob 的数据一行不变，key 和会话照常可用
    expect(spaceRows(t, bob.space.id)).toEqual(bobBefore);
    expect(t.deps.db.all('SELECT * FROM users WHERE id = ?', bob.user.id)).toEqual(bobUserBefore);
    expect(t.deps.db.all('SELECT * FROM sessions WHERE user_id = ? ORDER BY rowid', bob.user.id)).toEqual(bobSessionsBefore);
    expect((await call(agentRequest(t, bob.key.secret, 'GET', '/api/v1/pages/bob-page'))).status).toBe(200);
    expect((await call(webRequest(t, bob.auth, 'GET', `/api/web/pages/${b.pageId}`))).status).toBe(200);
    expect((await call(webRequest(t, b.secondSession, 'GET', '/api/web/spaces'))).status).toBe(200);

    // 列表里没有他了；同名可以重新注册
    expect((await listUsers(t, root)).map((u) => u.username)).toEqual(['root', 'bob']);
    const again = createInviteCode(t.deps, root.user.id, { note: '', maxUses: 1, expiresInDays: 7 });
    await register(t, { code: again.code!, username: 'alice' });
  });

  it('不存在 404；不能删自己、管理员；确认名不一致或缺失 400', async () => {
    const t = makeTestContext();
    const root = await admin(t);
    const other = await createUser(t, { username: 'admin2', isAdmin: true });
    const alice = await createUser(t, { username: 'Alice' });

    const missing = await deleteUser(t, root, 'us_doesnotexist0000', 'x');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('user_not_found');

    const self = await deleteUser(t, root, root.user.id, 'root');
    expect(self.status).toBe(400);
    expect(self.body.error.code).toBe('cannot_delete_self');

    const adm = await deleteUser(t, root, other.id, 'admin2');
    expect(adm.status).toBe(400);
    expect(adm.body.error.code).toBe('cannot_delete_admin');

    // trim 后精确比较：大小写不同、多字、空串都不行
    for (const wrong of ['alice', 'ALICE', 'Alice2', '', 'Al ice']) {
      const r = await deleteUser(t, root, alice.id, wrong);
      expect(r.status, wrong).toBe(400);
      expect(r.body.error).toMatchObject({ code: 'confirm_mismatch', field: 'confirmUsername' });
      expect(r.body.error.hint).toContain('Alice');
    }
    const noConfirm = await call(webRequest(t, root, 'DELETE', `/api/web/admin/users/${alice.id}`, {}));
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.body.error).toMatchObject({ code: 'invalid_request', field: 'confirmUsername' });
    const notString = await deleteUser(t, root, alice.id, 123);
    expect(notString.status).toBe(400);
    expect(notString.body.error.code).toBe('invalid_request');

    expect(count(t, 'SELECT COUNT(*) AS n FROM users')).toBe(3);
    const ok = await deleteUser(t, root, alice.id, '\tAlice\n');
    expect(ok.status).toBe(200);
    expect(count(t, 'SELECT COUNT(*) AS n FROM users')).toBe(2);
    const twice = await deleteUser(t, root, alice.id, 'Alice');
    expect(twice.status).toBe(404);
  });
});

describe('越权', () => {
  it('未登录 401、普通用户 403、缺 CSRF 403，用户都还在', async () => {
    const t = makeTestContext();
    const root = await admin(t);
    const alice = sessionFor(t, await createUser(t, { username: 'alice' }));
    const bob = await createUser(t, { username: 'bob' });

    const anonList = await call(webRequest(t, null, 'GET', '/api/web/admin/users'));
    expect(anonList.status).toBe(401);
    expect(anonList.body.error.code).toBe('not_logged_in');
    const anonDel = await deleteUser(t, null, bob.id, 'bob');
    expect(anonDel.status).toBe(401);
    expect(anonDel.body.error.code).toBe('not_logged_in');

    const userList = await call(webRequest(t, alice, 'GET', '/api/web/admin/users'));
    expect(userList.status).toBe(403);
    expect(userList.body.error.code).toBe('admin_only');
    for (const [target, name] of [
      [bob.id, 'bob'],
      [alice.user.id, 'alice'],
      [root.user.id, 'root'],
      ['us_doesnotexist0000', 'x'],
    ] as const) {
      const r = await deleteUser(t, alice, target, name);
      expect(r.status, name).toBe(403);
      expect(r.body.error.code).toBe('admin_only');
    }

    // 管理员不带 X-CSRF-Token
    const noCsrf = await call(
      t.app.request(`/api/web/admin/users/${bob.id}`, {
        method: 'DELETE',
        headers: { cookie: root.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ confirmUsername: 'bob' }),
      }),
    );
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error.code).toBe('csrf_failed');
    // CSRF 令牌不对
    const badCsrf = await call(webRequest(t, { ...root, csrf: alice.csrf }, 'DELETE', `/api/web/admin/users/${bob.id}`, { confirmUsername: 'bob' }));
    expect(badCsrf.status).toBe(403);
    expect(badCsrf.body.error.code).toBe('csrf_failed');
    // 跨站来源
    const crossSite = await call(
      webRequest(t, root, 'DELETE', `/api/web/admin/users/${bob.id}`, { confirmUsername: 'bob' }, { origin: 'https://evil.example.com' }),
    );
    expect(crossSite.status).toBe(403);

    expect(count(t, 'SELECT COUNT(*) AS n FROM users')).toBe(3);
  });
});
