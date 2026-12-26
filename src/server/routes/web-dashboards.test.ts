/**
 * 工作台的网页接口：归属和登录、来源取不到时沿用上次好的内容、累积的动态和翻页、个人已读、增量更新、关联的页面。
 * 快照的发布规则在 agent-dashboards.test.ts。
 */
import { describe, expect, it } from 'vitest';
import { FULL_SNAPSHOT, MINIMAL_SNAPSHOT } from '../../shared/dashboard/fixture';
import { DASHBOARD_PARTS } from '../../shared/dashboard/types';
import { normalizeSnapshot } from '../../shared/dashboard/validate';
import { EVENTS_PAGE_MAX, type DashboardEventsResponse } from '../../shared/dashboard/web';
import type { SpaceDTO } from '../../shared/web-api';
import { EVENTS_KEEP_MAX, EVENTS_PAGE_BYTES } from '../dashboards/events';
import { SLUG, dump, publishSnapshot, put, snapshot, view, webPath } from '../dashboards/test-fixtures';
import { EXAMPLE_MD, REPORT_MD, REPORT_SLUG, agentRequest, call, publish, setup, webRequest, withSlug, type Actor, type Json } from '../pages/test-fixtures';
import { sessionFor, type TestContext } from '../test/helpers';

const clone = (v: unknown): Json => structuredClone(v);
const task = (id: string, over: Json = {}) => ({ id, project_id: null, title: id, state: 'running', ...over });
const event = (id: string, at: string, over: Json = {}) => ({ id, project_id: null, kind: 'progress', at, title: id, ...over });
const entry = (id: string, over: Json = {}) => ({ id, title: id, ...over });
/** 只有一个来源、负责这几节的 health。 */
const source = (state: string, sections: string[], label = '日历') => ({ state: 'ok', issues: [], sources: [{ id: 'src', label, state, sections }] });

const tick = (t: TestContext, ms = 60_000) => {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
};

function markRead(t: TestContext, actor: Actor, revision: unknown, auth = actor.auth) {
  return call(webRequest(t, auth, 'POST', webPath(actor, '/read'), { revision }));
}

async function events(t: TestContext, actor: Actor, query = ''): Promise<DashboardEventsResponse> {
  const r = await call(webRequest(t, actor.auth, 'GET', webPath(actor, `/events${query}`)));
  expect(r.status, query).toBe(200);
  return r.body;
}

describe('归属和登录', () => {
  it('未登录 401，别人的空间 404（和不存在一样），缺 CSRF 403，停用的用户 401', async () => {
    const { t, alice, bob } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    const all = [['GET', ''], ['GET', '/events'], ['POST', '/read']] as const;
    const ask = async (auth: Actor['auth'] | null, path: (rest: string) => string) =>
      Promise.all(all.map(async ([method, rest]) => call(webRequest(t, auth, method, path(rest), { revision: 1 })))).then((rs) => rs.map((r) => [r.status, r.body.error]));

    expect((await ask(null, (rest) => webPath(alice, rest))).map(([s, e]) => [s, e.code])).toEqual(Array(3).fill([401, 'not_logged_in']));
    const others = await ask(bob.auth, (rest) => webPath(alice, rest));
    expect(others.map(([s]) => s)).toEqual([404, 404, 404]);
    expect(others).toEqual(await ask(bob.auth, (rest) => `/api/web/spaces/sp_0000000000000000/dashboards/${SLUG}${rest}`));

    const noCsrf = await call(t.app.request(webPath(alice, '/read'), { method: 'POST', headers: { cookie: alice.auth.cookie, 'content-type': 'application/json' }, body: '{"revision":1}' }));
    expect([noCsrf.status, noCsrf.body.error.code]).toEqual([403, 'csrf_failed']);
    expect(dump(t).dashboard_reads).toEqual([]);

    t.deps.db.run('UPDATE users SET disabled_at = ? WHERE id = ?', t.clock.now.toISOString(), alice.user.id);
    expect((await ask(alice.auth, (rest) => webPath(alice, rest))).map(([s]) => s)).toEqual([401, 401, 401]);
  });

  it('自己的空间里没有这个工作台：404 dashboard_not_found', async () => {
    const { t, alice } = await setup();
    const r = await call(webRequest(t, alice.auth, 'GET', webPath(alice)));
    expect([r.status, r.body.error.code]).toEqual([404, 'dashboard_not_found']);
  });

  it('两个空间里同名的工作台：数据、动态、已读互不影响', async () => {
    const { t, alice, bob } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ events: [event('same', '2026-01-15T01:00:00Z', { title: '甲的' })] }));
    await publishSnapshot(t, bob, 0, '02:00', snapshot({ events: [event('same', '2026-01-15T01:00:00Z', { title: '乙的' })] }));
    await markRead(t, alice, 1);
    expect((await events(t, alice)).events.map((e) => e.title)).toEqual(['甲的']);
    expect((await events(t, bob)).events.map((e) => e.title)).toEqual(['乙的']);
    expect((await view(t, bob)).read).toBeNull();
  });

  it('空间对象带上工作台和发没发过快照，先建的在前；没有工作台的空间和以前一样', async () => {
    const { t, alice } = await setup();
    const space = async () => (await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}`))).body.space as SpaceDTO;
    expect(await space()).not.toHaveProperty('dashboards');
    // 只存了模板：打开是空页
    const made = await call(webRequest(t, alice.auth, 'POST', `/api/web/spaces/${alice.space.id}/dashboards/home/templates`, { html: '<p>照片</p>', css: '', js: '' }));
    expect(made.status).toBe(201);
    expect((await space()).dashboards).toEqual([{ slug: 'home', hasSnapshot: false }]);
    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    const both = [{ slug: 'home', hasSnapshot: false }, { slug: SLUG, hasSnapshot: true }];
    expect((await space()).dashboards).toEqual(both);
    const list = (await call(webRequest(t, alice.auth, 'GET', '/api/web/spaces'))).body.items as SpaceDTO[];
    expect(list.map((s) => s.dashboards)).toEqual([both]);
  });

  it('空间对象：只有自己的工作台；别人的空间和不存在的空间、未登录，响应分不出那里有没有工作台', async () => {
    const { t, alice, bob } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', clone(MINIMAL_SNAPSHOT));
    const ask = async (auth: Actor['auth'] | null, id: string) => {
      const res = await webRequest(t, auth, 'GET', `/api/web/spaces/${id}`);
      return [res.status, await res.text()];
    };
    const theirs = await ask(bob.auth, alice.space.id);
    expect(theirs[0]).toBe(404);
    expect(theirs).toEqual(await ask(bob.auth, 'sp_0000000000000000'));
    expect(await ask(null, alice.space.id)).toEqual(await ask(null, 'sp_0000000000000000'));
    const mine = (await call(webRequest(t, bob.auth, 'GET', '/api/web/spaces'))).body.items as SpaceDTO[];
    expect(mine.map((s) => [s.id, s.dashboards])).toEqual([[bob.space.id, undefined]]);
  });
});

describe('网页数据', () => {
  it('规范化后的各节、服务器时间、检查时间；不认识的字段不出现', async () => {
    const { t, alice } = await setup();
    const data = clone(FULL_SNAPSHOT);
    data.tasks[0].secret = 'x';
    await publishSnapshot(t, alice, 0, '02:00', data);
    const { parts, ...rest } = await view(t, alice);
    expect(rest).toEqual({
      slug: SLUG,
      serverNow: t.clock.now.toISOString(),
      revision: 1,
      checkedAt: '2026-01-15T02:00:00.000Z',
      updatedAt: t.clock.now.toISOString(),
      fallback: {},
      unread: {},
      read: null,
      refs: {},
      pending: [],
      eventsCursor: null,
      hashes: expect.any(Object),
      template: null,
    });
    expect(parts).toEqual(normalizeSnapshot(FULL_SNAPSHOT));
  });

  it('refs：本空间的页面按 slug 或 id，和项目 id 同名的事项也给；归档的照给；别的空间的、找不到的不列', async () => {
    const { t, alice, bob } = await setup();
    const key = alice.key.secret;
    const item = (slug: string) => ['---', `title: 事项 ${slug}`, 'type: item', `slug: ${slug}`, 'summary: s', 'state: working', '---', ''].join('\n');
    const storage = (await publish(t, key, withSlug(EXAMPLE_MD, 'photo-storage'))).page;
    const blog = (await publish(t, key, item('blog-redesign'))).page;
    const report = (await publish(t, key, REPORT_MD)).page;
    tick(t);
    // 和项目 id 同名、但不是事项的页面：不算这个项目的
    await publish(t, key, withSlug(EXAMPLE_MD, 'garden-sensor'));
    const theirs = (await publish(t, bob.key.secret, withSlug(EXAMPLE_MD, 'bob-plan'))).page;
    await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${report.id}/archive`));

    const data = clone(FULL_SNAPSHOT);
    data.tasks[0].evidence = [{ label: '汇报', page: report.id }, { label: '别人的', page: theirs.id }, { label: '别人的', page: 'bob-plan' }];
    data.events[0].links = [{ label: '没有的', page: 'nowhere' }];
    await publishSnapshot(t, alice, 0, '02:00', data);
    const v = await view(t, alice);
    expect(v.refs).toEqual({
      'photo-storage': { id: storage.id, slug: 'photo-storage', title: storage.title, type: 'plan', status: 'pending' },
      'blog-redesign': { id: blog.id, slug: 'blog-redesign', title: blog.title, type: 'item', status: 'collected' },
      [report.id]: { id: report.id, slug: REPORT_SLUG, title: report.title, type: 'report', status: 'archived' },
    });
    // 从快照里消失的旧动态：翻到它的那一页自己带着页面解析，别的空间的照样不给
    data.events = [event('old', '2026-01-01T01:00:00Z', { links: [{ label: '方案', page: 'photo-storage' }, { label: '别人的', page: 'bob-plan' }] })];
    await publishSnapshot(t, alice, 1, '02:10', data);
    expect((await events(t, alice, '?q=old')).refs).toEqual({ 'photo-storage': v.refs['photo-storage'] });
    // 待处理的方案和汇报原样列出来；归档的汇报不在里面
    expect(v.pending.map((p) => [p.slug, p.type, p.item])).toEqual([
      ['photo-storage', 'plan', null],
      ['garden-sensor', 'plan', null],
    ]);
    expect(REPORT_SLUG in v.refs).toBe(false);
  });

  it('refs：效果验证的链接也算，照样只给本空间的', async () => {
    const { t, alice, bob } = await setup();
    const mine = (await publish(t, alice.key.secret, REPORT_MD)).page;
    const theirs = (await publish(t, bob.key.secret, withSlug(EXAMPLE_MD, 'bob-plan'))).page;
    const verifications = [entry('v', { links: [{ label: '汇报', page: REPORT_SLUG }], evidence: [{ label: '别人的', page: 'bob-plan' }, { label: '别人的', page: theirs.id }] })];
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ verifications }));
    expect((await view(t, alice)).refs).toEqual({ [REPORT_SLUG]: { id: mine.id, slug: REPORT_SLUG, title: mine.title, type: 'report', status: 'pending' } });
  });

  it('发快照不动模板，换模板不动快照的 revision 和更新时间，标已读两样都不动', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', FULL_SNAPSHOT);
    const path = `/api/v1/dashboards/${SLUG}`;
    expect((await call(agentRequest(t, alice.key.secret, 'POST', `${path}/templates`, { html: '<p>甲</p>', css: '', js: '' }))).status).toBe(201);
    tick(t);
    expect((await call(agentRequest(t, alice.key.secret, 'PUT', `${path}/template`, { version: 1, expected_version: null }))).status).toBe(200);
    const published = await view(t, alice);
    expect(published).toMatchObject({ revision: 1, template: { version: 1 } });
    await publishSnapshot(t, alice, 1, '02:10', { ...FULL_SNAPSHOT, agenda: [] });
    await call(webRequest(t, alice.auth, 'POST', webPath(alice, '/read'), { revision: 2 }));
    const after = await view(t, alice);
    expect(after).toMatchObject({ revision: 2, template: { version: 1 }, read: { revision: 2 } });
    expect((await call(agentRequest(t, alice.key.secret, 'GET', `${path}/templates`))).body.templates).toHaveLength(1);
    expect((await call(agentRequest(t, alice.key.secret, 'PUT', `${path}/template`, { version: null, expected_version: 1 }))).status).toBe(200);
    expect(await view(t, alice)).toMatchObject({ revision: 2, updatedAt: after.updatedAt, read: after.read, template: null });
  });

  it('有自定义视图时给版本和地址；还没发过快照时 revision 为 0、各节是空的', async () => {
    const { t, alice } = await setup();
    t.deps.db.run(`INSERT INTO dashboards (id, space_id, slug, created_at, template_version) VALUES ('db_1', ?, ?, ?, 2)`, alice.space.id, SLUG, t.clock.now.toISOString());
    const v = await view(t, alice);
    expect(v).toMatchObject({ revision: 0, checkedAt: null, updatedAt: null, template: { version: 2, url: expect.any(String) } });
    expect(v.parts).toEqual(normalizeSnapshot(null));
  });
});

describe('来源取不到', () => {
  const agenda = [entry('ag-1', { title: '一起看新首页' })];
  /** 日程显示哪几条、有没有标成「上次好的内容」。 */
  const shown = async (t: TestContext, actor: Actor) => {
    const v = await view(t, actor);
    return [v.parts.agenda!.map((x) => x.id), v.fallback];
  };

  it('这一节是空的就沿用上次好的，标明时间和来源；恢复后换回来，照旧的条目不算新的；真的清空了就显示空', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ agenda, health: source('ok', ['agenda']) }));
    // 内容没变又核对了一次：上次好的时间跟着往后走
    await put(t, alice, 1, '02:05', snapshot({ agenda, health: source('ok', ['agenda']) }));
    await markRead(t, alice, 1);

    const broken = await publishSnapshot(t, alice, 1, '02:10', snapshot({ health: source('error', ['agenda']) }));
    const down = await view(t, alice);
    expect(down.parts.agenda).toEqual(normalizeSnapshot({ agenda }).agenda);
    expect(down.fallback).toEqual({ agenda: { checkedAt: '2026-01-15T02:05:00.000Z', source: '日历' } });
    // Agent 读回的还是它自己发的原文
    expect(broken.data.agenda).toEqual([]);
    // 一直取不到时再核对、再发别的变化，都还是上次好的那一份
    await put(t, alice, 2, '02:12', snapshot({ health: source('error', ['agenda']) }));
    await publishSnapshot(t, alice, 2, '02:15', snapshot({ tasks: [task('a')], health: source('unknown', ['agenda']) }));
    const still = await view(t, alice);
    expect([still.parts.agenda, still.fallback]).toEqual([down.parts.agenda, down.fallback]);

    await publishSnapshot(t, alice, 3, '02:20', snapshot({ agenda, health: source('ok', ['agenda']) }));
    const back = await view(t, alice);
    expect(back.parts.agenda).toEqual(down.parts.agenda);
    expect(back.fallback).toEqual({});
    expect(back.unread).toEqual({});

    await publishSnapshot(t, alice, 4, '02:25', snapshot({ health: source('ok', ['agenda']) }));
    expect((await view(t, alice)).parts.agenda).toEqual([]);
    // 清空以后来源又坏了：最近一次好的内容就是空的，不翻出更早的
    await publishSnapshot(t, alice, 5, '02:30', snapshot({ health: source('error', ['agenda']) }));
    expect(await shown(t, alice)).toEqual([[], {}]);
  });

  it('每次都带各节的指纹：增量合并到手上那份之后，和整份的一致；换了内容指纹就变', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ agenda, health: source('ok', ['agenda']) }));
    const one = await view(t, alice);
    expect(Object.keys(one.hashes).sort()).toEqual([...DASHBOARD_PARTS].sort());
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ agenda, tasks: [task('a')], health: source('ok', ['agenda']) }));
    const two = await view(t, alice, '?since=1');
    expect(two.hashes).toEqual({ ...one.hashes, tasks: two.hashes.tasks });
    expect(two.hashes.tasks).not.toBe(one.hashes.tasks);
  });

  it('since：顶上来的内容没变就不重发；恢复后确实是空的，要把空的发下去', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ agenda, health: source('ok', ['agenda']) }));
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ health: source('error', ['agenda']) }));
    const down = await view(t, alice, '?since=1');
    expect(Object.keys(down.parts)).toEqual(['health']);
    expect(down.fallback).toHaveProperty('agenda');
    await publishSnapshot(t, alice, 2, '02:20', snapshot({ health: source('ok', ['agenda']) }));
    const cleared = await view(t, alice, '?since=2');
    expect(cleared.parts.agenda).toEqual([]);
    expect(cleared.fallback).toEqual({});
  });

  it('来源坏了但这一节还有内容：按快照里写的显示；之后一条都取不到时用这一份，不退回更早的内容', async () => {
    const { t, alice } = await setup();
    const two = [entry('ag-1'), entry('ag-2')];
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ agenda: two, health: source('ok', ['agenda']) }));
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ agenda: [entry('ag-1')], health: source('error', ['agenda']) }));
    expect(await shown(t, alice)).toEqual([['ag-1'], {}]);
    await publishSnapshot(t, alice, 2, '02:20', snapshot({ health: source('error', ['agenda']) }));
    expect(await shown(t, alice)).toEqual([['ag-1'], { agenda: { checkedAt: '2026-01-15T02:10:00.000Z', source: '日历' } }]);
    // 还是只读到这一部分：不算又核对过一次，时间不往后走
    await publishSnapshot(t, alice, 3, '02:25', snapshot({ agenda: [entry('ag-1')], health: source('error', ['agenda']) }));
    await publishSnapshot(t, alice, 4, '02:27', snapshot({ health: source('error', ['agenda']) }));
    expect((await shown(t, alice))[1]).toEqual({ agenda: { checkedAt: '2026-01-15T02:10:00.000Z', source: '日历' } });
    // 恢复后 ag-2 回来了：它一直没变过，不算新的
    await markRead(t, alice, 5);
    await publishSnapshot(t, alice, 5, '02:30', snapshot({ agenda: two, health: source('ok', ['agenda']) }));
    expect((await view(t, alice)).unread).toEqual({});
  });

  it('从来没有好过、或者坏的来源不管这一节：显示空，不标', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ health: source('error', ['agenda']) }));
    expect(await shown(t, alice)).toEqual([[], {}]);
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ tasks: [task('a')], health: source('ok', ['agenda']) }));
    await publishSnapshot(t, alice, 2, '02:20', snapshot({ health: source('error', ['agenda']) }));
    const v = await view(t, alice);
    expect([v.parts.tasks, v.fallback]).toEqual([[], {}]);
  });

  it('动态的来源取不到时，累积的动态照样在，也标出来', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ events: [event('e1', '2026-01-15T01:00:00Z')], health: source('ok', ['events'], '任务清单') }));
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ health: source('error', ['events'], '任务清单') }));
    const v = await view(t, alice);
    expect(v.parts.events!.map((e) => e.id)).toEqual(['e1']);
    expect(v.fallback).toEqual({ events: { checkedAt: '2026-01-15T02:00:00.000Z', source: '任务清单' } });
  });
});

describe('动态', () => {
  it('按 id 累积：从快照里消失的仍在历史里，同一个 id 改了就更新那一条', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ events: [event('e1', '2026-01-15T01:00:00Z'), event('e2', '2026-01-15T01:10:00Z')] }));
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ events: [event('e3', '2026-01-15T02:00:00Z')] }));
    await markRead(t, alice, 2);
    await publishSnapshot(t, alice, 2, '02:20', snapshot({ events: [event('e1', '2026-01-15T01:20:00Z', { kind: 'correction', title: '更正', detail: '少算了一个' })] }));
    const v = await view(t, alice);
    expect(v.parts.events!.map((e) => [e.id, e.kind, e.title])).toEqual([
      ['e3', 'progress', 'e3'],
      ['e1', 'correction', '更正'],
      ['e2', 'progress', 'e2'],
    ]);
    expect(v.unread).toEqual({ events: ['e1'] });
    expect((await events(t, alice, '?kind=correction')).events.map((e) => e.id)).toEqual(['e1']);
  });

  it('只补了材料链接：内容换成新的、发给页面，但不算没看过', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ events: [event('e1', '2026-01-15T01:00:00Z')] }));
    await markRead(t, alice, 1);
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ events: [event('e1', '2026-01-15T01:00:00Z', { links: [{ label: '截图', url: 'https://example.com/a' }] })] }));
    const v = await view(t, alice, '?since=1');
    expect(v.parts.events![0]!.links).toEqual([{ label: '截图', url: 'https://example.com/a', page: null }]);
    expect(v.unread).toEqual({});
  });

  it(`最多留 ${EVENTS_KEEP_MAX} 条，删的是最早的；首屏带最近 ${EVENTS_PAGE_MAX} 条，接着游标翻完不漏不重`, async () => {
    const { t, alice } = await setup();
    // 三批共 6000 条，每 7 条是同一时刻，id 的先后和时间无关
    const id = (n: number) => `e${(n * 7919) % 6000}`;
    const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + Math.floor(n / 7) * 1000).toISOString();
    for (let batch = 0; batch < 3; batch++) {
      const list = Array.from({ length: 2000 }, (_, i) => event(id(batch * 2000 + i), at(batch * 2000 + i)));
      await publishSnapshot(t, alice, batch, `02:0${batch}`, snapshot({ events: list }));
    }
    const first = await view(t, alice);
    expect(first.parts.events).toHaveLength(EVENTS_PAGE_MAX);
    const seen = [...first.parts.events!];
    for (let cursor = first.eventsCursor; cursor !== null; ) {
      const page = await events(t, alice, `?limit=${EVENTS_PAGE_MAX}&before=${cursor}`);
      seen.push(...page.events);
      cursor = page.nextCursor;
    }
    const key = (e: { at: string; id: string }) => `${e.at}|${e.id}`;
    const newest = Array.from({ length: 6000 }, (_, n) => key({ at: at(n), id: id(n) })).sort().reverse().slice(0, EVENTS_KEEP_MAX);
    expect(seen.map(key)).toEqual(newest);
  });

  it('按项目、种类、文字筛；- 是不属于任何项目的，项目不在了的也算；LIKE 通配符按字面找', async () => {
    const { t, alice } = await setup();
    const at = '2026-01-15T01:00:00Z';
    const list = [
      event('a', at, { project_id: 'p', title: 'Backup 完成 100%', kind: 'result' }),
      event('b', at, { project_id: 'p', title: '搬照片', detail: '共 100 张，见 file_name' }),
      event('c', at, { project_id: 'gone', title: '旧项目的' }),
      event('d', at, { title: '没有项目', detail: 'C:\\photos' }),
    ];
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ projects: [{ id: 'p', name: '项目' }], events: list }));
    const ids = async (query: string) => (await events(t, alice, query)).events.map((e) => e.id).sort();
    expect(await ids('')).toEqual(['a', 'b', 'c', 'd']);
    expect(await ids('?project=p')).toEqual(['a', 'b']);
    expect(await ids('?project=-')).toEqual(['c', 'd']);
    expect(await ids('?project=p&kind=result')).toEqual(['a']);
    expect(await ids('?q=backup')).toEqual(['a']);
    expect(await ids(`?q=${encodeURIComponent('100%')}`)).toEqual(['a']);
    expect(await ids('?q=e_n')).toEqual(['b']);
    expect(await ids('?q=_')).toEqual(['b']);
    expect(await ids(`?q=${encodeURIComponent(':\\p')}`)).toEqual(['d']);
    expect(await ids('?q=progress')).toEqual([]);
    // 筛过以后也能翻页
    const page = await events(t, alice, '?project=-&limit=1');
    expect(page.events.map((e) => e.id)).toEqual(['d']);
    expect(await events(t, alice, `?project=-&limit=1&before=${page.nextCursor}`)).toMatchObject({ events: [{ id: 'c' }], nextCursor: null });
  });

  it('每条都很长时一页按总大小截断，接着游标翻完不漏不重', async () => {
    const { t, alice } = await setup();
    const link = { label: 'x', url: `https://example.com/${'a'.repeat(1900)}` };
    const long = (i: number) => event(`e${i}`, new Date(Date.UTC(2026, 0, 15, 0, 0, i)).toISOString(), { detail: '长'.repeat(4000), links: Array(20).fill(link), evidence: Array(20).fill(link) });
    for (let batch = 0; batch < 4; batch++) await publishSnapshot(t, alice, batch, `02:0${batch}`, snapshot({ events: Array.from({ length: 10 }, (_, i) => long(batch * 10 + i)) }));
    const first = await view(t, alice);
    expect(JSON.stringify(first.parts.events).length).toBeLessThan(EVENTS_PAGE_BYTES + 100_000);
    const seen = first.parts.events!.map((e) => e.id);
    expect(seen.length).toBeLessThan(40);
    for (let cursor = first.eventsCursor; cursor !== null; ) {
      const page = await events(t, alice, `?limit=${EVENTS_PAGE_MAX}&before=${cursor}`);
      expect(page.events.length).toBeGreaterThan(0);
      seen.push(...page.events.map((e) => e.id));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(Array.from({ length: 40 }, (_, i) => `e${39 - i}`));
  });

  it('搜索大段重复的文字也很快：不会一次卡住整个服务', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ events: [event('e', '2026-01-15T01:00:00Z')] }));
    const dashboard = t.deps.db.get<{ id: string }>('SELECT id FROM dashboards')!.id;
    const data = JSON.stringify(event('x', '2026-01-15T01:00:00.000Z', { title: 'a'.repeat(300), detail: 'a'.repeat(4000) }));
    t.deps.db.tx(() => {
      for (let i = 0; i < EVENTS_KEEP_MAX; i++) {
        t.deps.db.run(`INSERT INTO dashboard_items (dashboard_id, section, item_id, facts, changed_revision, at, data) VALUES (?, 'events', ?, 'h', 1, '2026-01-15T01:00:00.000Z', ?)`, dashboard, `x${i}`, data);
      }
    });
    const started = performance.now();
    expect((await events(t, alice, `?q=${'a'.repeat(199)}b`)).events).toEqual([]);
    // 原来要八秒多；放宽到两秒，免得机器忙时误报
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('参数写错 400；游标不认识也是 400', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot());
    for (const [query, field] of [['?limit=0', 'limit'], ['?limit=201', 'limit'], ['?limit=x', 'limit'], ['?before=abc', 'before'], [`?before=${Buffer.from('soon|e1').toString('base64url')}`, 'before'], [`?q=${'x'.repeat(201)}`, 'q']]) {
      const r = await call(webRequest(t, alice.auth, 'GET', webPath(alice, `/events${query}`)));
      expect([r.status, r.body.error.field], query).toEqual([400, field]);
    }
  });
});

describe('已读', () => {
  it('只增不减，不超过现在的 revision；取数据不改已读；同一个人的两台设备共用', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ tasks: [task('a')] }));
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ tasks: [task('a'), task('b')] }));
    const phone = sessionFor(t, alice.user);
    await view(t, alice);
    await events(t, alice);
    expect(dump(t).dashboard_reads).toEqual([]);

    const at = t.clock.now.toISOString();
    expect((await markRead(t, alice, 1, phone)).body).toEqual({ read: { revision: 1, at } });
    expect(await view(t, alice)).toMatchObject({ read: { revision: 1, at }, unread: { tasks: ['b'] } });
    tick(t);
    const later = t.clock.now.toISOString();
    expect((await markRead(t, alice, 99)).body).toEqual({ read: { revision: 2, at: later } });
    tick(t);
    expect((await markRead(t, alice, 1, phone)).body).toEqual({ read: { revision: 2, at: later } });
    // 点到 99 只算到当时的第 2 次：之后来的仍是没看过
    await publishSnapshot(t, alice, 2, '02:20', snapshot({ tasks: [task('a'), task('b'), task('c')] }));
    expect((await view(t, alice)).unread).toEqual({ tasks: ['c'] });
  });

  it('看过之后又变的重新算没看过；只改更新时间不算；消失的不再列', async () => {
    const { t, alice } = await setup();
    const rest = { decisions: [entry('d1')], projects: [{ id: 'p', name: '项目' }] };
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ ...rest, tasks: [task('a'), task('b')] }));
    await markRead(t, alice, 1);
    expect((await view(t, alice)).unread).toEqual({});
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ ...rest, tasks: [task('a', { state: 'done' }), task('b', { updated_at: '2026-01-15T02:09:00Z' })] }));
    expect((await view(t, alice)).unread).toEqual({ tasks: ['a'] });
    await markRead(t, alice, 2);
    await publishSnapshot(t, alice, 2, '02:20', snapshot({ ...rest, tasks: [task('a'), task('c')], decisions: [entry('d1', { recommendation: '先留着' })] }));
    expect((await view(t, alice)).unread).toEqual({ decisions: ['d1'], tasks: ['a', 'c'] });
    await publishSnapshot(t, alice, 3, '02:30', snapshot({ ...rest, tasks: [task('a')] }));
    expect((await view(t, alice)).unread).toEqual({ decisions: ['d1'], tasks: ['a'] });
  });

  it('截止的时间没变，从估的变成写明的、从有钟点变成只有日期：重新算没看过；把默认的说法补写出来不算', async () => {
    const { t, alice } = await setup();
    const due = { due_at: '2026-01-31T00:00:00+08:00' };
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ tasks: [task('a', { ...due, due_basis: 'estimated' }), task('b', due), task('c', due)], decisions: [entry('d', due)] }));
    await markRead(t, alice, 1);
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ tasks: [task('a', { ...due, due_basis: 'stated' }), task('b', { ...due, due_precision: 'day' }), task('c', { ...due, due_precision: 'minute', due_basis: 'stated' })], decisions: [entry('d', { ...due, due_precision: 'day' })] }));
    expect((await view(t, alice)).unread).toEqual({ decisions: ['d'], tasks: ['a', 'b'] });
  });

  it('标已读不影响任何页面的批阅状态', async () => {
    const { t, alice } = await setup();
    await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'photo-storage'));
    tick(t);
    await publish(t, alice.key.secret, REPORT_MD);
    await publishSnapshot(t, alice, 0, '02:00', clone(FULL_SNAPSHOT));
    const pages = () => ['pages', 'reviews', 'review_batches', 'agent_notes'].map((n) => t.deps.db.all(`SELECT * FROM ${n}`));
    const before = pages();
    await markRead(t, alice, 1);
    expect(pages()).toEqual(before);
    expect((await view(t, alice)).pending.map((p) => p.slug)).toEqual(['photo-storage', REPORT_SLUG]);
  });

  it('revision 写错 400', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot());
    for (const bad of [-1, 1.5, '1', null]) expect((await markRead(t, alice, bad)).status, String(bad)).toBe(400);
  });
});

describe('since', () => {
  it('只带之后变过的节，其余字段照样是最新的；比现在还大时全带；写错 400', async () => {
    const { t, alice } = await setup();
    const base = { projects: [{ id: 'p', name: '项目' }], events: [event('e1', '2026-01-15T01:00:00Z')] };
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ ...base, tasks: [task('a')] }));
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ ...base, tasks: [task('a', { updated_at: '2026-01-15T02:09:00Z' })] }));
    // e1 不在快照里了，但累积的动态没变
    await publishSnapshot(t, alice, 2, '02:20', snapshot({ ...base, tasks: [task('a', { updated_at: '2026-01-15T02:09:00Z' })], events: [], agenda: [entry('ag')] }));
    await put(t, alice, 3, '02:30', snapshot({ ...base, tasks: [task('a', { updated_at: '2026-01-15T02:09:00Z' })], events: [], agenda: [entry('ag')] }));
    const keys = async (query: string) => Object.keys((await view(t, alice, query)).parts).sort();
    expect(await keys('?since=1')).toEqual(['agenda', 'tasks']);
    expect(await keys('?since=2')).toEqual(['agenda']);
    expect(await keys('?since=3')).toEqual([]);
    expect(await view(t, alice, '?since=3')).toMatchObject({ revision: 3, checkedAt: '2026-01-15T02:30:00.000Z' });
    for (const all of ['', '?since=0', '?since=4']) expect(await keys(all), all).toEqual([...DASHBOARD_PARTS].sort());
    for (const bad of ['?since=-1', '?since=x']) expect((await call(webRequest(t, alice.auth, 'GET', webPath(alice, bad)))).status, bad).toBe(400);
  });
});
