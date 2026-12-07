import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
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
import { API_KEY_RE, requireApiKey } from '../auth/api-keys';
import type { FolderRow, PageStatus } from '../auth/rows';
import type { AppEnv } from '../context';
import { newId, sha256Hex } from '../lib/ids';
import type { ApiErrorBody } from '../../shared/api-error';
import type {
  ApiKeyDTO,
  CreateApiKeyResponse,
  FolderNodeDTO,
  FolderTreeResponse,
  SpaceDTO,
} from '../../shared/web-api';

async function body<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function errorOf(res: Response) {
  return (await body<ApiErrorBody>(res)).error;
}

async function setupUser(t: TestContext, username: string): Promise<WebAuth> {
  return sessionFor(t, await createUser(t, { username }));
}

/** 直接在库里插一个页面（B2 的建页接口不在本子项里）。 */
function insertPage(
  t: TestContext,
  spaceId: string,
  opts: { folderId?: string | null; status?: PageStatus; archived?: boolean } = {},
): string {
  const id = newId('pg');
  const now = t.deps.now().toISOString();
  t.deps.db.run(
    `INSERT INTO pages (id, space_id, folder_id, slug, title, summary, status, archived_at, current_version, created_by_key_id, created_at, updated_at)
     VALUES (?, ?, ?, NULL, '标题', '摘要', ?, ?, 1, NULL, ?, ?)`,
    id,
    spaceId,
    opts.folderId ?? null,
    opts.status ?? 'pending',
    opts.archived ? now : null,
    now,
    now,
  );
  return id;
}

function count(t: TestContext, sql: string, ...params: string[]): number {
  return t.deps.db.get<{ n: number }>(sql, ...params)?.n ?? 0;
}

async function mkdir(t: TestContext, auth: WebAuth, spaceId: string, name: string, parentId: string | null = null): Promise<FolderNodeDTO> {
  const res = await webRequest(t, auth, 'POST', `/api/web/spaces/${spaceId}/folders`, { parentId, name });
  expect(res.status, `mkdir ${name}`).toBe(201);
  return (await body<{ folder: FolderNodeDTO }>(res)).folder;
}

function folderRow(t: TestContext, id: string): FolderRow {
  return t.deps.db.get<FolderRow>('SELECT * FROM folders WHERE id = ?', id)!;
}

async function tree(t: TestContext, auth: WebAuth, spaceId: string): Promise<FolderTreeResponse> {
  const res = await webRequest(t, auth, 'GET', `/api/web/spaces/${spaceId}/folders`);
  expect(res.status).toBe(200);
  return body<FolderTreeResponse>(res);
}

/** 树 → 便于比较的 [path, pageCount, pendingCount] 列表（先序）。 */
function flatten(nodes: FolderNodeDTO[]): [string, number, number][] {
  return nodes.flatMap((n) => [[n.path, n.pageCount, n.pendingCount] as [string, number, number], ...flatten(n.children)]);
}

/** 不带 X-CSRF-Token 的已登录写请求。 */
function withoutCsrf(t: TestContext, auth: WebAuth, method: string, path: string, payload: unknown = {}) {
  return t.app.request(path, {
    method,
    headers: { cookie: auth.cookie, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

describe('空间', () => {
  it('新建、列表、读取、修改', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const created = await webRequest(t, a, 'POST', '/api/web/spaces', { name: '  基础设施  ', description: '备份与监控' });
    expect(created.status).toBe(201);
    const s1 = (await body<{ space: SpaceDTO }>(created)).space;
    expect(s1).toMatchObject({
      name: '基础设施',
      description: '备份与监控',
      counts: { pages: 0, pending: 0, reviewed: 0, archived: 0, folders: 0, keys: 0 },
    });
    expect(s1.id).toMatch(/^sp_/);

    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    const s2 = (await body<{ space: SpaceDTO }>(await webRequest(t, a, 'POST', '/api/web/spaces', { name: '产品' }))).space;
    expect(s2.description).toBe('');

    let list = (await body<{ items: SpaceDTO[] }>(await webRequest(t, a, 'GET', '/api/web/spaces'))).items;
    expect(list.map((s) => s.id)).toEqual([s2.id, s1.id]);

    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    const patched = await webRequest(t, a, 'PATCH', `/api/web/spaces/${s1.id}`, { description: '新的描述' });
    expect(patched.status).toBe(200);
    const s1b = (await body<{ space: SpaceDTO }>(patched)).space;
    expect(s1b).toMatchObject({ name: '基础设施', description: '新的描述', updatedAt: t.clock.now.toISOString() });
    list = (await body<{ items: SpaceDTO[] }>(await webRequest(t, a, 'GET', '/api/web/spaces'))).items;
    expect(list.map((s) => s.id)).toEqual([s1.id, s2.id]);

    const got = await webRequest(t, a, 'GET', `/api/web/spaces/${s1.id}`);
    expect((await body<{ space: SpaceDTO }>(got)).space).toEqual(s1b);
    const missing = await webRequest(t, a, 'GET', '/api/web/spaces/sp_0000000000000000');
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).code).toBe('space_not_found');
  });

  it('名称和描述的长度校验', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    for (const payload of [{ name: '   ' }, { name: 'x'.repeat(61) }, { name: 'ok', description: 'd'.repeat(201) }, {}]) {
      const res = await webRequest(t, a, 'POST', '/api/web/spaces', payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect((await errorOf(res)).code).toBe('invalid_request');
    }
    expect((await webRequest(t, a, 'POST', '/api/web/spaces', { name: 'x'.repeat(60), description: 'd'.repeat(200) })).status).toBe(201);
    const sp = createSpace(t, a.user);
    const res = await webRequest(t, a, 'PATCH', `/api/web/spaces/${sp.id}`, { name: '' });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).field).toBe('name');
  });

  it('counts 直接按库里的页面、目录、key 计算', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    const other = createSpace(t, a.user, '另一个');
    const f = await mkdir(t, a, sp.id, 'Infra');
    await mkdir(t, a, sp.id, '备份', f.id);
    insertPage(t, sp.id, { status: 'pending' });
    insertPage(t, sp.id, { status: 'pending', folderId: f.id });
    insertPage(t, sp.id, { status: 'reviewed' });
    insertPage(t, sp.id, { status: 'collected' });
    insertPage(t, sp.id, { status: 'pending', archived: true });
    insertPage(t, other.id, { status: 'pending' });
    createKey(t, sp, 'k1');
    const revoked = createKey(t, sp, 'k2');
    t.deps.db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ?', t.deps.now().toISOString(), revoked.id);

    const s = (await body<{ space: SpaceDTO }>(await webRequest(t, a, 'GET', `/api/web/spaces/${sp.id}`))).space;
    expect(s.counts).toEqual({ pages: 4, pending: 2, pendingReports: 0, reviewed: 1, archived: 1, folders: 2, keys: 1, unseenNotes: 0 });
    const list = (await body<{ items: SpaceDTO[] }>(await webRequest(t, a, 'GET', '/api/web/spaces'))).items;
    expect(list.find((x) => x.id === sp.id)?.counts).toEqual(s.counts);
    expect(list.find((x) => x.id === other.id)?.counts).toEqual({ pages: 1, pending: 1, pendingReports: 0, reviewed: 0, archived: 0, folders: 0, keys: 0, unseenNotes: 0 });
  });

  it('删除要 confirmName，并级联删除全部内容', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user, '要删的空间');
    const keep = createSpace(t, a.user, '保留');
    const f = await mkdir(t, a, sp.id, 'Infra');
    const pageId = insertPage(t, sp.id, { folderId: f.id });
    const key = createKey(t, sp);
    const now = t.deps.now().toISOString();
    t.deps.db.run(
      `INSERT INTO page_versions (page_id, version, source_md, content_hash, title, summary, decision_count, required_count, key_id, key_name, created_at)
       VALUES (?, 1, '# x', 'h', '标题', '摘要', 0, 0, ?, 'test-agent', ?)`,
      pageId,
      key.id,
      now,
    );
    t.deps.db.run(
      `INSERT INTO reviews (id, page_id, version, state, updated_at) VALUES (?, ?, 1, 'draft', ?)`,
      newId('rv'),
      pageId,
      now,
    );
    t.deps.db.run(
      `INSERT INTO annotations (id, page_id, version, anchor, kind, body, created_at, updated_at) VALUES (?, ?, 1, '{}', 'comment', 'x', ?, ?)`,
      newId('an'),
      pageId,
      now,
      now,
    );
    const keepPage = insertPage(t, keep.id);

    const noConfirm = await webRequest(t, a, 'DELETE', `/api/web/spaces/${sp.id}`, {});
    expect(noConfirm.status).toBe(400);
    expect((await errorOf(noConfirm)).code).toBe('invalid_request');
    const mismatch = await webRequest(t, a, 'DELETE', `/api/web/spaces/${sp.id}`, { confirmName: '要删的' });
    expect(mismatch.status).toBe(400);
    expect((await errorOf(mismatch)).code).toBe('confirm_mismatch');
    expect(count(t, 'SELECT COUNT(*) AS n FROM spaces WHERE id = ?', sp.id)).toBe(1);

    const ok = await webRequest(t, a, 'DELETE', `/api/web/spaces/${sp.id}`, { confirmName: '要删的空间' });
    expect(ok.status).toBe(200);
    expect(await body(ok)).toEqual({ ok: true });
    for (const table of ['folders', 'pages', 'api_keys']) {
      expect(count(t, `SELECT COUNT(*) AS n FROM ${table} WHERE space_id = ?`, sp.id), table).toBe(0);
    }
    for (const table of ['page_versions', 'reviews', 'annotations']) {
      expect(count(t, `SELECT COUNT(*) AS n FROM ${table} WHERE page_id = ?`, pageId), table).toBe(0);
    }
    expect(count(t, 'SELECT COUNT(*) AS n FROM pages WHERE id = ?', keepPage)).toBe(1);
    expect((await webRequest(t, a, 'GET', `/api/web/spaces/${sp.id}`)).status).toBe(404);
  });
});

describe('目录', () => {
  it('建树：排序、路径、pageCount 和 pendingCount', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    const infra = await mkdir(t, a, sp.id, ' Infra ');
    expect(infra).toEqual({ id: infra.id, name: 'Infra', path: '/Infra', parentId: null, pageCount: 0, pendingCount: 0, children: [] });
    const backup = await mkdir(t, a, sp.id, '备份', infra.id);
    const monitor = await mkdir(t, a, sp.id, 'alerts', infra.id);
    const deep = await mkdir(t, a, sp.id, 'db', backup.id);
    await mkdir(t, a, sp.id, 'Apps');
    insertPage(t, sp.id); // 根下
    insertPage(t, sp.id, { status: 'reviewed' }); // 根下
    insertPage(t, sp.id, { folderId: infra.id, status: 'reviewed' });
    insertPage(t, sp.id, { folderId: backup.id }); // pending
    insertPage(t, sp.id, { folderId: deep.id }); // pending
    insertPage(t, sp.id, { folderId: deep.id, archived: true }); // 已归档不计
    insertPage(t, sp.id, { folderId: monitor.id, status: 'collected' });

    const res = await tree(t, a, sp.id);
    expect(res.rootPageCount).toBe(2);
    expect(flatten(res.folders)).toEqual([
      ['/Apps', 0, 0],
      ['/Infra', 1, 2],
      ['/Infra/alerts', 1, 0],
      ['/Infra/备份', 1, 2],
      ['/Infra/备份/db', 1, 1],
    ]);
    expect(res.folders[1]!.children[1]!.parentId).toBe(infra.id);
  });

  it('同级重名（不区分大小写）409，不同上级可以同名，非法名称 400', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    const infra = await mkdir(t, a, sp.id, 'Infra');
    const dup = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/folders`, { parentId: null, name: 'infra' });
    expect(dup.status).toBe(409);
    expect((await errorOf(dup)).code).toBe('folder_exists');
    await mkdir(t, a, sp.id, 'infra', infra.id);
    const dup2 = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/folders`, { parentId: infra.id, name: 'INFRA' });
    expect(dup2.status).toBe(409);

    for (const name of ['', '   ', 'a/b', '..', 'x'.repeat(65), 'a\u0001b']) {
      const res = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/folders`, { parentId: null, name });
      expect(res.status, JSON.stringify(name)).toBe(400);
      expect(await errorOf(res)).toMatchObject({ code: 'invalid_request', field: 'name' });
    }
    const noParent = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/folders`, { parentId: 'fd_0000000000000000', name: 'x' });
    expect(noParent.status).toBe(404);
    // 自己另一个空间的目录不能当上级
    const sp2 = createSpace(t, a.user, '空间二');
    const elsewhere = await mkdir(t, a, sp2.id, 'Elsewhere');
    const cross = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/folders`, { parentId: elsewhere.id, name: 'x' });
    expect(cross.status).toBe(404);
    const crossMove = await webRequest(t, a, 'PATCH', `/api/web/folders/${infra.id}`, { parentId: elsewhere.id });
    expect(crossMove.status).toBe(404);
    expect(folderRow(t, infra.id)).toMatchObject({ path: '/Infra', parent_id: null, space_id: sp.id });
    expect(count(t, 'SELECT COUNT(*) AS n FROM folders WHERE space_id = ?', sp.id)).toBe(2);
  });

  it('重命名后自己和全部子孙的 path / path_lower 都刷新', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    const infra = await mkdir(t, a, sp.id, 'Infra');
    const backup = await mkdir(t, a, sp.id, 'Backup', infra.id);
    const db = await mkdir(t, a, sp.id, 'DB', backup.id);
    const res = await webRequest(t, a, 'PATCH', `/api/web/folders/${infra.id}`, { name: 'Platform' });
    expect(res.status).toBe(200);
    const node = (await body<{ folder: FolderNodeDTO }>(res)).folder;
    expect(flatten([node]).map((x) => x[0])).toEqual(['/Platform', '/Platform/Backup', '/Platform/Backup/DB']);
    expect(folderRow(t, db.id)).toMatchObject({ path: '/Platform/Backup/DB', path_lower: '/platform/backup/db', parent_id: backup.id });
    expect(folderRow(t, backup.id)).toMatchObject({ path: '/Platform/Backup', path_lower: '/platform/backup' });

    // 只改大小写也可以
    const caseOnly = await webRequest(t, a, 'PATCH', `/api/web/folders/${infra.id}`, { name: 'PLATFORM' });
    expect(caseOnly.status).toBe(200);
    expect(folderRow(t, db.id)).toMatchObject({ path: '/PLATFORM/Backup/DB', path_lower: '/platform/backup/db' });

    // 和同级重名 409，库里不变
    await mkdir(t, a, sp.id, 'Apps');
    const dup = await webRequest(t, a, 'PATCH', `/api/web/folders/${infra.id}`, { name: 'apps' });
    expect(dup.status).toBe(409);
    expect((await errorOf(dup)).code).toBe('folder_exists');
    expect(folderRow(t, db.id).path).toBe('/PLATFORM/Backup/DB');
  });

  it('移动后子孙路径刷新；移到自己或子孙下 400 invalid_move', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    const infra = await mkdir(t, a, sp.id, 'Infra');
    const backup = await mkdir(t, a, sp.id, 'Backup', infra.id);
    const db = await mkdir(t, a, sp.id, 'DB', backup.id);
    const apps = await mkdir(t, a, sp.id, 'Apps');
    const pageId = insertPage(t, sp.id, { folderId: db.id });

    const moved = await webRequest(t, a, 'PATCH', `/api/web/folders/${backup.id}`, { parentId: apps.id });
    expect(moved.status).toBe(200);
    expect((await body<{ folder: FolderNodeDTO }>(moved)).folder).toMatchObject({ path: '/Apps/Backup', parentId: apps.id, pendingCount: 1 });
    expect(folderRow(t, db.id)).toMatchObject({ path: '/Apps/Backup/DB', path_lower: '/apps/backup/db' });
    expect(t.deps.db.get<{ folder_id: string }>('SELECT folder_id FROM pages WHERE id = ?', pageId)?.folder_id).toBe(db.id);

    // 移到根下，同时改名
    const toRoot = await webRequest(t, a, 'PATCH', `/api/web/folders/${backup.id}`, { parentId: null, name: '备份' });
    expect(toRoot.status).toBe(200);
    expect(folderRow(t, backup.id)).toMatchObject({ path: '/备份', parent_id: null });
    expect(folderRow(t, db.id).path).toBe('/备份/DB');
    const res = await tree(t, a, sp.id);
    expect(flatten(res.folders).map((x) => x[0])).toEqual(['/Apps', '/Infra', '/备份', '/备份/DB']);

    for (const target of [backup.id, db.id]) {
      const bad = await webRequest(t, a, 'PATCH', `/api/web/folders/${backup.id}`, { parentId: target });
      expect(bad.status).toBe(400);
      expect((await errorOf(bad)).code).toBe('invalid_move');
    }
    expect(folderRow(t, backup.id)).toMatchObject({ path: '/备份', parent_id: null });

    // 移到已有同名目录的位置 409
    await mkdir(t, a, sp.id, 'db', infra.id);
    const dup = await webRequest(t, a, 'PATCH', `/api/web/folders/${db.id}`, { parentId: infra.id });
    expect(dup.status).toBe(409);
    expect(folderRow(t, db.id).path).toBe('/备份/DB');
  });

  it('最多 8 层：新建和移动超深都 400 too_deep', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    const chain: FolderNodeDTO[] = [];
    for (let i = 1; i <= 8; i++) chain.push(await mkdir(t, a, sp.id, `L${i}`, chain.at(-1)?.id ?? null));
    expect(chain[7]!.path).toBe('/L1/L2/L3/L4/L5/L6/L7/L8');
    const ninth = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/folders`, { parentId: chain[7]!.id, name: 'L9' });
    expect(ninth.status).toBe(400);
    expect((await errorOf(ninth)).code).toBe('too_deep');

    // 两层的子树移到第 7 层下面会变成第 9 层
    const x = await mkdir(t, a, sp.id, 'X');
    await mkdir(t, a, sp.id, 'Y', x.id);
    const deep = await webRequest(t, a, 'PATCH', `/api/web/folders/${x.id}`, { parentId: chain[6]!.id });
    expect(deep.status).toBe(400);
    expect((await errorOf(deep)).code).toBe('too_deep');
    expect(folderRow(t, x.id)).toMatchObject({ path: '/X', parent_id: null });
    // 移到第 6 层下面正好 8 层
    const ok = await webRequest(t, a, 'PATCH', `/api/web/folders/${x.id}`, { parentId: chain[5]!.id });
    expect(ok.status).toBe(200);
  });

  it('只能删除空目录（已归档的页面也算）', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    const infra = await mkdir(t, a, sp.id, 'Infra');
    const backup = await mkdir(t, a, sp.id, 'Backup', infra.id);
    const withChild = await webRequest(t, a, 'DELETE', `/api/web/folders/${infra.id}`);
    expect(withChild.status).toBe(409);
    expect((await errorOf(withChild)).code).toBe('folder_not_empty');
    const pageId = insertPage(t, sp.id, { folderId: backup.id, archived: true });
    const withPage = await webRequest(t, a, 'DELETE', `/api/web/folders/${backup.id}`);
    expect(withPage.status).toBe(409);
    t.deps.db.run('DELETE FROM pages WHERE id = ?', pageId);
    expect((await webRequest(t, a, 'DELETE', `/api/web/folders/${backup.id}`)).status).toBe(200);
    expect((await webRequest(t, a, 'DELETE', `/api/web/folders/${infra.id}`)).status).toBe(200);
    expect(count(t, 'SELECT COUNT(*) AS n FROM folders WHERE space_id = ?', sp.id)).toBe(0);
    expect((await webRequest(t, a, 'DELETE', `/api/web/folders/${infra.id}`)).status).toBe(404);
  });
});

describe('API key', () => {
  /** 用真实的 requireApiKey 中间件验证 key（Agent API 的路由不在本子项里）。 */
  function probe(t: TestContext) {
    const app = new Hono<AppEnv>();
    app.onError((err, c) => c.json({ code: (err as { code?: string }).code }, ((err as { status?: number }).status ?? 500) as 401));
    app.use('*', requireApiKey(t.deps));
    app.get('/me', (c) => c.json(c.get('apiKey')));
    return (secret: string) => app.request('/me', { headers: { authorization: `Bearer ${secret}` } });
  }

  it('创建返回一次 secret，能通过 requireApiKey；列表不含 secret；吊销幂等且立即生效', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    const res = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/keys`, { name: ' 构建机 ' });
    expect(res.status).toBe(201);
    const created = await body<CreateApiKeyResponse>(res);
    expect(created.key).toMatchObject({ name: '构建机', lastUsedAt: null, revokedAt: null });
    expect(created.secret).toMatch(API_KEY_RE);
    expect(created.secret.startsWith(`${created.key.prefix}_`)).toBe(true);
    const row = t.deps.db.get<{ secret_hash: string; space_id: string; created_by: string }>(
      'SELECT secret_hash, space_id, created_by FROM api_keys WHERE id = ?',
      created.key.id,
    );
    expect(row).toEqual({ secret_hash: sha256Hex(created.secret), space_id: sp.id, created_by: a.user.id });

    const check = probe(t);
    const ok = await check(created.secret);
    expect(ok.status).toBe(200);
    expect(await body(ok)).toMatchObject({ id: created.key.id, spaceId: sp.id });

    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    const second = await body<CreateApiKeyResponse>(await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/keys`, { name: 'second' }));
    const listRes = await webRequest(t, a, 'GET', `/api/web/spaces/${sp.id}/keys`);
    const raw = await listRes.text();
    expect(raw).not.toContain(created.secret);
    expect(raw).not.toContain(second.secret);
    expect(raw).not.toContain('secret');
    expect((JSON.parse(raw) as { items: ApiKeyDTO[] }).items.map((k) => k.id)).toEqual([second.key.id, created.key.id]);

    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    const r1 = await webRequest(t, a, 'POST', `/api/web/keys/${second.key.id}/revoke`);
    expect(r1.status).toBe(200);
    const revoked = (await body<{ key: ApiKeyDTO }>(r1)).key;
    expect(revoked.revokedAt).toBe(t.clock.now.toISOString());
    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    const r2 = await webRequest(t, a, 'POST', `/api/web/keys/${second.key.id}/revoke`);
    expect(r2.status).toBe(200);
    expect((await body<{ key: ApiKeyDTO }>(r2)).key).toEqual(revoked);
    expect(await body(await check(second.secret))).toEqual({ code: 'key_revoked' });

    // 有效的在前，各自按创建时间倒序
    const list = (await body<{ items: ApiKeyDTO[] }>(await webRequest(t, a, 'GET', `/api/web/spaces/${sp.id}/keys`))).items;
    expect(list.map((k) => k.id)).toEqual([created.key.id, second.key.id]);
  });

  it('每个空间最多 20 个有效 key，吊销后可以再建', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    const other = createSpace(t, a.user, '另一个');
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const res = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/keys`, { name: `k${i}` });
      expect(res.status).toBe(201);
      ids.push((await body<CreateApiKeyResponse>(res)).key.id);
    }
    const over = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/keys`, { name: 'k20' });
    expect(over.status).toBe(409);
    expect((await errorOf(over)).code).toBe('key_limit');
    expect(count(t, 'SELECT COUNT(*) AS n FROM api_keys WHERE space_id = ?', sp.id)).toBe(20);
    // 别的空间不受影响
    expect((await webRequest(t, a, 'POST', `/api/web/spaces/${other.id}/keys`, { name: 'x' })).status).toBe(201);
    await webRequest(t, a, 'POST', `/api/web/keys/${ids[0]}/revoke`);
    expect((await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/keys`, { name: 'k20' })).status).toBe(201);
  });

  it('名称校验', async () => {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const sp = createSpace(t, a.user);
    for (const name of ['', '  ', 'x'.repeat(61)]) {
      const res = await webRequest(t, a, 'POST', `/api/web/spaces/${sp.id}/keys`, { name });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toMatchObject({ code: 'invalid_request', field: 'name' });
    }
  });
});

describe('越权', () => {
  async function setup() {
    const t = makeTestContext();
    const a = await setupUser(t, 'alice');
    const b = await setupUser(t, 'bob');
    const spA = createSpace(t, a.user, 'A 的空间');
    const fA = await mkdir(t, a, spA.id, 'Infra');
    const fA2 = await mkdir(t, a, spA.id, 'Backup', fA.id);
    const kA = createKey(t, spA, 'a-key');
    insertPage(t, spA.id, { folderId: fA2.id });
    const spB = createSpace(t, b.user, 'B 的空间');
    const fB = await mkdir(t, b, spB.id, 'Mine');
    const snapshot = () =>
      JSON.stringify([
        t.deps.db.all('SELECT * FROM spaces ORDER BY id'),
        t.deps.db.all('SELECT * FROM folders ORDER BY id'),
        t.deps.db.all('SELECT * FROM api_keys ORDER BY id'),
        t.deps.db.all('SELECT * FROM pages ORDER BY id'),
      ]);
    return { t, a, b, spA, fA, fA2, kA, spB, fB, snapshot };
  }

  it('B 的会话访问 A 的空间、目录、key 全部 404，A 的数据不变', async () => {
    const { t, a, b, spA, fA, fA2, kA, spB, fB, snapshot } = await setup();
    const before = snapshot();
    const cases: [string, string, unknown, string][] = [
      ['GET', `/api/web/spaces/${spA.id}`, undefined, 'space_not_found'],
      ['PATCH', `/api/web/spaces/${spA.id}`, { name: '被改了', description: 'x' }, 'space_not_found'],
      ['DELETE', `/api/web/spaces/${spA.id}`, { confirmName: spA.name }, 'space_not_found'],
      ['GET', `/api/web/spaces/${spA.id}/folders`, undefined, 'space_not_found'],
      ['POST', `/api/web/spaces/${spA.id}/folders`, { parentId: null, name: '入侵' }, 'space_not_found'],
      ['POST', `/api/web/spaces/${spA.id}/folders`, { parentId: fA.id, name: '入侵' }, 'space_not_found'],
      ['POST', `/api/web/spaces/${spB.id}/folders`, { parentId: fA.id, name: '入侵' }, 'folder_not_found'],
      ['PATCH', `/api/web/folders/${fA.id}`, { name: '被改了' }, 'folder_not_found'],
      ['PATCH', `/api/web/folders/${fA2.id}`, { parentId: null }, 'folder_not_found'],
      ['PATCH', `/api/web/folders/${fB.id}`, { parentId: fA.id }, 'folder_not_found'],
      ['DELETE', `/api/web/folders/${fA2.id}`, {}, 'folder_not_found'],
      ['GET', `/api/web/spaces/${spA.id}/keys`, undefined, 'space_not_found'],
      ['POST', `/api/web/spaces/${spA.id}/keys`, { name: '偷来的' }, 'space_not_found'],
      ['POST', `/api/web/keys/${kA.id}/revoke`, {}, 'key_not_found'],
    ];
    for (const [method, path, payload, code] of cases) {
      const res = await webRequest(t, b, method, path, payload);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect((await errorOf(res)).code, `${method} ${path}`).toBe(code);
    }
    expect(snapshot()).toBe(before);

    // 和真正不存在的对象返回同样的响应体
    const foreign = await body(await webRequest(t, b, 'GET', `/api/web/spaces/${spA.id}`));
    const missing = await body(await webRequest(t, b, 'GET', '/api/web/spaces/sp_0000000000000000'));
    expect(foreign).toEqual(missing);
    const foreignKey = await body(await webRequest(t, b, 'POST', `/api/web/keys/${kA.id}/revoke`));
    const missingKey = await body(await webRequest(t, b, 'POST', '/api/web/keys/ak_0000000000000000/revoke'));
    expect(foreignKey).toEqual(missingKey);

    // B 的列表里没有 A 的空间；A 自己仍能正常访问
    const listB = (await body<{ items: SpaceDTO[] }>(await webRequest(t, b, 'GET', '/api/web/spaces'))).items;
    expect(listB.map((s) => s.id)).toEqual([spB.id]);
    expect((await webRequest(t, a, 'GET', `/api/web/spaces/${spA.id}`)).status).toBe(200);
    expect((await webRequest(t, a, 'GET', `/api/web/spaces/${spA.id}/keys`)).status).toBe(200);
  });

  it('未登录访问全部 401；已登录但缺 CSRF 的写请求 403', async () => {
    const { t, a, spA, fA, fA2, kA, snapshot } = await setup();
    const before = snapshot();
    const reads: string[] = ['/api/web/spaces', `/api/web/spaces/${spA.id}`, `/api/web/spaces/${spA.id}/folders`, `/api/web/spaces/${spA.id}/keys`];
    const writes: [string, string, unknown][] = [
      ['POST', '/api/web/spaces', { name: '新空间' }],
      ['PATCH', `/api/web/spaces/${spA.id}`, { name: '被改了' }],
      ['DELETE', `/api/web/spaces/${spA.id}`, { confirmName: spA.name }],
      ['POST', `/api/web/spaces/${spA.id}/folders`, { parentId: null, name: '新目录' }],
      ['PATCH', `/api/web/folders/${fA.id}`, { name: '被改了' }],
      ['DELETE', `/api/web/folders/${fA2.id}`, {}],
      ['POST', `/api/web/spaces/${spA.id}/keys`, { name: 'k' }],
      ['POST', `/api/web/keys/${kA.id}/revoke`, {}],
    ];
    for (const path of reads) {
      const res = await webRequest(t, null, 'GET', path);
      expect(res.status, path).toBe(401);
      expect((await errorOf(res)).code).toBe('not_logged_in');
    }
    for (const [method, path, payload] of writes) {
      const anon = await webRequest(t, null, method, path, payload);
      expect(anon.status, `${method} ${path}`).toBe(401);
      const noCsrf = await withoutCsrf(t, a, method, path, payload);
      expect(noCsrf.status, `${method} ${path}`).toBe(403);
      expect((await errorOf(noCsrf)).code).toBe('csrf_failed');
    }
    expect(snapshot()).toBe(before);
  });
});
