/**
 * 快照的发布和读回（/api/v1/dashboards）：协议的判断顺序、重试、并发、旧的不能盖新的、dry_run 不落盘、
 * 请求体的各种坏法，以及 key 的权限。网页看到的样子在 web-dashboards.test.ts。
 */
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { FULL_SNAPSHOT, MINIMAL_SNAPSHOT } from '../../shared/dashboard/fixture';
import { SNAPSHOT_MAX_BYTES } from '../dashboards/snapshot';
import { DASHBOARDS_PER_SPACE_MAX } from '../dashboards/store';
import { SLUG, SNAPSHOT_PATH, dump, publishSnapshot, put, snapshot } from '../dashboards/test-fixtures';
import { agentRequest, call, setup, type Json } from '../pages/test-fixtures';
import { WRITE_LIMIT_PER_MINUTE } from './agent-api';

/** MINIMAL_SNAPSHOT 的内容哈希，用 Python 的 json.dumps(sort_keys=True, separators=(",", ":")) 算出来的。 */
const MINIMAL_HASH = 'c303cb3364c54410d2723ded5ade8397c349161a4e136a35404a48a606d2d400';

const clone = (v: unknown): Json => structuredClone(v);
const minimalBody = () => ({ expected_revision: 0, checked_at: '2026-01-15T10:00:00+08:00', data: clone(MINIMAL_SNAPSHOT) });
const read = (t: Parameters<typeof agentRequest>[0], secret: string | null, path = SNAPSHOT_PATH) => call(agentRequest(t, secret, 'GET', path));

describe('发布和读回', () => {
  it('最小示例：先 404，发布后读回一样的内容；列表里有它', async () => {
    const { t, alice } = await setup();
    const none = await read(t, alice.key.secret);
    expect([none.status, none.body.error.code]).toEqual([404, 'dashboard_not_found']);
    expect((await read(t, alice.key.secret, '/api/v1/dashboards')).body).toEqual({ dashboards: [], next: expect.stringContaining('work-progress') });

    const r = await call(agentRequest(t, alice.key.secret, 'PUT', SNAPSHOT_PATH, minimalBody()));
    const stored = {
      revision: 1,
      content_hash: MINIMAL_HASH,
      checked_at: '2026-01-15T02:00:00.000Z',
      updated_at: t.clock.now.toISOString(),
      data: MINIMAL_SNAPSHOT,
      url: `https://briefing.example.com/s/${alice.space.id}/dashboard/${SLUG}`,
    };
    expect([r.status, r.body]).toEqual([200, { ...stored, changed: true, warnings: [], next: expect.stringContaining('expected_revision: 1') }]);
    expect((await read(t, alice.key.secret)).body).toEqual({ ...stored, next: expect.stringContaining('expected_revision: 1') });
    expect((await read(t, alice.key.secret, '/api/v1/dashboards')).body.dashboards).toEqual([
      { slug: SLUG, url: stored.url, revision: 1, checked_at: stored.checked_at, updated_at: stored.updated_at, template_version: null },
    ]);
  });

  it('重试：同样的请求再来一次，不看 expected_revision，什么都不变；键的先后不同也算同样的内容', async () => {
    const { t, alice } = await setup();
    const first = await put(t, alice, 0, '02:00', clone(FULL_SNAPSHOT));
    const before = dump(t);
    t.clock.now = new Date(t.clock.now.getTime() + 60_000);
    for (const data of [clone(FULL_SNAPSHOT), Object.fromEntries(Object.entries(FULL_SNAPSHOT).reverse())]) {
      const again = await put(t, alice, 0, '02:00', data);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ changed: false, revision: 1, content_hash: first.body.content_hash, updated_at: first.body.updated_at });
    }
    expect(dump(t)).toEqual(before);
  });

  it('内容没变只更新检查时间；变了 revision 加一、更新时间是现在', async () => {
    const { t, alice } = await setup();
    const first = await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    t.clock.now = new Date(t.clock.now.getTime() + 60_000);
    const checked = await put(t, alice, 1, '02:10', clone(MINIMAL_SNAPSHOT));
    expect(checked.body).toMatchObject({ changed: false, revision: 1, checked_at: '2026-01-15T02:10:00.000Z', updated_at: first.updated_at });
    expect((await read(t, alice.key.secret)).body).toMatchObject({ revision: 1, checked_at: '2026-01-15T02:10:00.000Z', updated_at: first.updated_at });
    const data = clone(MINIMAL_SNAPSHOT);
    data.tasks[0].state = 'done';
    expect((await put(t, alice, 1, '02:20', data)).body).toMatchObject({ changed: true, revision: 2, updated_at: t.clock.now.toISOString(), data });
  });

  it('并发：两个请求用同一个 expected_revision，只有一个成功，另一个 409 并带上现在的那一份', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    const results = await Promise.all(['甲', '乙'].map((name) => put(t, alice, 1, '02:10', snapshot({ projects: [{ id: 'p', name }] }))));
    const [ok, lost] = results[0]!.status === 200 ? results : [results[1]!, results[0]!];
    expect([ok!.status, lost!.status]).toEqual([200, 409]);
    const { revision, content_hash, checked_at, updated_at } = ok!.body;
    expect(lost!.body).toMatchObject({ error: { code: 'revision_conflict', field: 'expected_revision' }, current: { revision: 2, content_hash, checked_at, updated_at } });
    expect(revision).toBe(2);
    expect((await read(t, alice.key.secret)).body.data).toEqual(ok!.body.data);
  });

  it('旧快照晚到：检查时间更早的一律 409，内容和现在一样、expected_revision 对得上也不行', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    const latest = await publishSnapshot(t, alice, 1, '02:10', clone(FULL_SNAPSHOT));
    const before = dump(t);
    for (const [rev, data] of [[1, MINIMAL_SNAPSHOT], [2, MINIMAL_SNAPSHOT], [2, FULL_SNAPSHOT]] as const) {
      const late = await put(t, alice, rev, '02:09', clone(data));
      expect([late.status, late.body.error.code, late.body.current.revision]).toEqual([409, 'checked_at_regressed', 2]);
      expect(late.body.current.content_hash).toBe(latest.content_hash);
    }
    // 检查时间没倒退、但还停在旧 revision 上：也不能盖
    expect((await put(t, alice, 1, '02:11', clone(MINIMAL_SNAPSHOT))).body.error.code).toBe('revision_conflict');
    expect(dump(t)).toEqual(before);
  });

  it('还没有快照时 expected_revision 只能是 0；失败的请求不留下空的工作台', async () => {
    const { t, alice } = await setup();
    const r = await put(t, alice, 3, '02:00', clone(MINIMAL_SNAPSHOT));
    expect([r.status, r.body.error.code]).toEqual([409, 'revision_conflict']);
    expect(r.body.current).toEqual({ revision: 0, content_hash: null, checked_at: null, updated_at: null });
    expect(dump(t).dashboards).toEqual([]);
  });

  it('检查时间最多比服务器晚 5 分钟', async () => {
    const { t, alice } = await setup();
    const send = (ms: number) =>
      call(agentRequest(t, alice.key.secret, 'PUT', SNAPSHOT_PATH, { ...minimalBody(), checked_at: new Date(t.clock.now.getTime() + ms).toISOString() }));
    const late = await send(5 * 60_000 + 1);
    expect([late.status, late.body.error.code, late.body.error.field]).toEqual([400, 'checked_at_in_future', 'checked_at']);
    expect(dump(t).dashboards).toEqual([]);
    expect((await send(5 * 60_000)).status).toBe(200);
  });

  it('不认识的字段原样读回；指向不存在的项目只提醒', async () => {
    const { t, alice } = await setup();
    const data = JSON.parse('{"__proto__":{"x":1},"future":{"b":[1,null,{"c":"中"}],"a":0.5}}') as Json;
    Object.assign(data, clone(MINIMAL_SNAPSHOT));
    data.tasks[0] = { ...data.tasks[0], project_id: 'gone', 自定义: ['x'] };
    const r = await put(t, alice, 0, '02:00', data);
    expect(r.body.warnings).toEqual([{ code: 'unknown_project', field: 'data.tasks[0].project_id', message: expect.stringContaining('gone') }]);
    const got = await agentRequest(t, alice.key.secret, 'GET', SNAPSHOT_PATH);
    expect(await got.text()).toContain(`"data":${JSON.stringify(data)}`);
  });

  it('只有自定义视图、还没发过快照：读快照 404，列表里 revision 是 0；第一次发 expected_revision 仍是 0，不动视图的版本', async () => {
    const { t, alice } = await setup();
    t.deps.db.run(`INSERT INTO dashboards (id, space_id, slug, created_at, template_version) VALUES ('db_1', ?, ?, ?, 3)`, alice.space.id, SLUG, t.clock.now.toISOString());
    expect((await read(t, alice.key.secret)).body.error.code).toBe('dashboard_not_found');
    const list = async () => (await read(t, alice.key.secret, '/api/v1/dashboards')).body.dashboards;
    expect(await list()).toMatchObject([{ revision: 0, checked_at: null, updated_at: null, template_version: 3 }]);
    await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    await publishSnapshot(t, alice, 1, '02:10', clone(FULL_SNAPSHOT));
    expect(await list()).toMatchObject([{ revision: 2, template_version: 3 }]);
  });
});

describe('dry_run', () => {
  it('走完全部判断，但什么都不写：第一次、内容变了、没变、冲突、不合格都一样', async () => {
    const { t, alice } = await setup();
    const dry = (rev: number, at: string, data: Json) => put(t, alice, rev, at, data, '?dry_run=true');
    const first = await dry(0, '02:00', clone(MINIMAL_SNAPSHOT));
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ dry_run: true, changed: true, revision: 1, content_hash: MINIMAL_HASH, data: MINIMAL_SNAPSHOT, warnings: [] });
    expect(dump(t).dashboards).toEqual([]);

    await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    const before = dump(t);
    expect((await dry(1, '02:10', clone(FULL_SNAPSHOT))).body).toMatchObject({ dry_run: true, changed: true, revision: 2 });
    expect((await dry(1, '02:10', clone(MINIMAL_SNAPSHOT))).body).toMatchObject({ dry_run: true, changed: false, revision: 1, checked_at: '2026-01-15T02:10:00.000Z' });
    expect((await dry(0, '02:10', clone(FULL_SNAPSHOT))).body.error.code).toBe('revision_conflict');
    expect((await dry(1, '01:00', clone(FULL_SNAPSHOT))).body.error.code).toBe('checked_at_regressed');
    expect((await dry(1, '02:10', snapshot({ tasks: null }))).status).toBe(400);
    expect(dump(t)).toEqual(before);
  });

  it('工作台个数到上限时，dry_run 和真发都说不行；已有的照常更新', async () => {
    const { t, alice } = await setup();
    for (let i = 0; i < DASHBOARDS_PER_SPACE_MAX; i++) {
      expect((await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/dashboards/d${i}/snapshot`, minimalBody()))).status).toBe(200);
    }
    for (const query of ['?dry_run=true', '']) {
      const r = await put(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT), query);
      expect([r.status, r.body.error.code]).toEqual([409, 'too_many_dashboards']);
    }
    expect((await call(agentRequest(t, alice.key.secret, 'PUT', '/api/v1/dashboards/d0/snapshot', minimalBody()))).body.changed).toBe(false);
  });
});

describe('请求体', () => {
  async function send(body: string | Uint8Array, headers: Record<string, string> = {}) {
    const { t, alice } = await setup();
    const r = await call(
      t.app.request(SNAPSHOT_PATH, { method: 'PUT', headers: { authorization: `Bearer ${alice.key.secret}`, 'content-type': 'application/json', ...headers }, body: body as BodyInit }),
    );
    if (r.status !== 200) expect(dump(t).dashboards).toEqual([]);
    return r;
  }

  it('gzip 压缩的照收；不是 gzip、解压后超过上限、别的压缩方式都有明确的错误', async () => {
    const text = JSON.stringify(minimalBody());
    expect((await send(gzipSync(text), { 'content-encoding': 'gzip' })).body).toMatchObject({ revision: 1, content_hash: MINIMAL_HASH });
    expect((await send(text, { 'content-encoding': 'gzip' })).body.error.code).toBe('invalid_request');
    const bomb = await send(gzipSync(' '.repeat(SNAPSHOT_MAX_BYTES + 1)), { 'content-encoding': 'gzip' });
    expect([bomb.status, bomb.body.error.code]).toEqual([413, 'too_large']);
    expect((await send(text, { 'content-encoding': 'br' })).status).toBe(415);
  });

  it('正好 1 MiB 收，多一个字节 413', async () => {
    const text = JSON.stringify(minimalBody());
    const pad = SNAPSHOT_MAX_BYTES - Buffer.byteLength(text);
    expect((await send(text + ' '.repeat(pad))).status).toBe(200);
    const r = await send(text + ' '.repeat(pad + 1));
    expect([r.status, r.body.error.code]).toEqual([413, 'too_large']);
  });

  it('Content-Type 先判断；坏 JSON、不是 UTF-8 的不收', async () => {
    for (const type of ['text/markdown', '']) expect((await send('{', { 'content-type': type })).status, type).toBe(415);
    const bad = await send('{"expected_revision": 0,');
    expect([bad.status, bad.body.error.code]).toEqual([400, 'invalid_json']);
    expect((await send(new Uint8Array([0x22, 0xff, 0x22]))).body.error.code).toBe('invalid_request');
  });

  it('一次列出全部错误，字段带路径', async () => {
    const { t, alice } = await setup();
    const data = clone(FULL_SNAPSHOT);
    data.tasks[0].state = 'flying';
    data.events[0].links = [{ label: 'x', url: 'javascript:alert(1)' }];
    delete data.agenda;
    const r = await call(agentRequest(t, alice.key.secret, 'PUT', SNAPSHOT_PATH, { expected_revision: -1, checked_at: '2026-01-15 10:00', data }));
    expect(r.status).toBe(400);
    expect(r.body.errors.map((e: Json) => [e.code, e.field])).toEqual([
      ['invalid_snapshot', 'expected_revision'],
      ['invalid_snapshot', 'checked_at'],
      ['invalid_snapshot', 'data.tasks[0].state'],
      ['unsafe_link', 'data.events[0].links[0].url'],
      ['invalid_snapshot', 'data.agenda'],
    ]);
    expect(r.body.error).toEqual(r.body.errors[0]);
    for (const body of ['null', '[]', '{}']) {
      expect((await send(body)).body.errors.map((e: Json) => e.field), body).toEqual(['expected_revision', 'checked_at', 'data']);
    }
  });

  it('slug 不合格 400，dry_run 写错 400', async () => {
    const { t, alice } = await setup();
    const slug = await call(agentRequest(t, alice.key.secret, 'PUT', '/api/v1/dashboards/Work_Progress/snapshot', minimalBody()));
    expect([slug.status, slug.body.error.field]).toEqual([400, 'slug']);
    expect((await put(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT), '?dry_run=maybe')).body.error.field).toBe('dry_run');
    expect(dump(t).dashboards).toEqual([]);
  });
});

describe('权限', () => {
  it('不带 key、吊销的 key、所有者停用后的 key 都是 401', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    const codes = async (secret: string | null) => {
      const rs = [read(t, secret), read(t, secret, '/api/v1/dashboards'), call(agentRequest(t, secret, 'PUT', SNAPSHOT_PATH, minimalBody()))];
      return (await Promise.all(rs)).map((r) => `${r.status} ${r.body.error?.code}`);
    };
    expect(await codes(null)).toEqual(Array(3).fill('401 missing_key'));
    t.deps.db.run('UPDATE users SET disabled_at = ? WHERE id = ?', t.clock.now.toISOString(), alice.user.id);
    expect(await codes(alice.key.secret)).toEqual(Array(3).fill('401 invalid_key'));
    t.deps.db.run('UPDATE users SET disabled_at = NULL');
    t.deps.db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ?', t.clock.now.toISOString(), alice.key.id);
    expect(await codes(alice.key.secret)).toEqual(Array(3).fill('401 key_revoked'));
  });

  it('请求体读到一半时 key 被吊销：不写库', async () => {
    const { t, alice } = await setup();
    const bytes = new TextEncoder().encode(JSON.stringify(minimalBody()));
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) return controller.close();
        sent = true;
        t.deps.db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ?', t.clock.now.toISOString(), alice.key.id);
        controller.enqueue(bytes);
      },
    }, { highWaterMark: 0 });
    const init = { method: 'PUT', headers: { authorization: `Bearer ${alice.key.secret}`, 'content-type': 'application/json' }, body, duplex: 'half' };
    const r = await call(t.app.request(SNAPSHOT_PATH, init as RequestInit));
    expect([r.status, r.body.error.code]).toEqual([401, 'key_revoked']);
    expect(dump(t).dashboards).toEqual([]);
  });

  it('别的空间的 key 看不到；两个空间里同名的工作台互不影响', async () => {
    const { t, alice, bob } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    expect((await read(t, bob.key.secret)).status).toBe(404);
    expect((await read(t, bob.key.secret, '/api/v1/dashboards')).body.dashboards).toEqual([]);
    // bob 这边是第一次发：expected_revision 是 0，检查时间比 alice 的早也没关系
    await publishSnapshot(t, bob, 0, '01:00', clone(FULL_SNAPSHOT));
    expect((await read(t, alice.key.secret)).body).toMatchObject({ revision: 1, checked_at: '2026-01-15T02:00:00.000Z', data: MINIMAL_SNAPSHOT });
    expect((await read(t, bob.key.secret)).body.data).toEqual(FULL_SNAPSHOT);
  });

  it('和别的写操作共用每分钟的次数', async () => {
    const { t, alice } = await setup();
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) await put(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    expect((await put(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT))).status).toBe(429);
  });
});
