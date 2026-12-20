/**
 * 活页（事项、展示页）在 Agent API 上的行为：发布存 collected、page 对象、类型不能在方案 / 汇报和活页之间互换、
 * 归档后 409、取结果立即返回 live、进展、列表的 status / type、item 挂事项和 item_not_found、GET /api/v1/board 及其派生字段。
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import type { PageRow } from '../auth/rows';
import {
  EXAMPLE_MD,
  REPORT_MD,
  RECOMMENDED_ANSWERS,
  agentRequest,
  call,
  publish,
  setup,
  submit,
  webRequest,
  withSlug,
  type Actor,
} from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

const ITEM_MD = fs.readFileSync(new URL('../../shared/briefing/fixtures/item.md', import.meta.url), 'utf8');
const DISPLAY_MD = fs.readFileSync(new URL('../../shared/briefing/fixtures/display.md', import.meta.url), 'utf8');

/** 一件事项：slug、state，以及额外的 front matter 行和正文。 */
function itemMd(slug: string, state: string, extra: string[] = [], body = '正文'): string {
  return ['---', `title: 事项 ${slug}`, 'type: item', `slug: ${slug}`, `summary: ${slug} 的现状`, `state: ${state}`, ...extra, '---', '', body].join('\n');
}

/** 方案（示例页面）挂到事项上。 */
function planOn(slug: string, item: string): string {
  return withSlug(EXAMPLE_MD, slug).replace(/^slug: .*$/m, `slug: ${slug}\nitem: ${item}`);
}

function tick(t: TestContext, ms = 60_000): string {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
  return t.clock.now.toISOString();
}

const get = (t: TestContext, a: Actor, path: string) => call(agentRequest(t, a.key.secret, 'GET', path));
const put = (t: TestContext, a: Actor, ref: string, md: string, query = '') => call(agentRequest(t, a.key.secret, 'PUT', `/api/v1/pages/${ref}${query}`, md));
const status = (t: TestContext, id: string) => t.deps.db.get<PageRow>('SELECT * FROM pages WHERE id = ?', id)!.status;

describe('发布活页', () => {
  it('事项：201，库里存 collected，page 对象 status 是 live、带 type 和卡片字段；没有警告', async () => {
    const { t, alice } = await setup();
    const r = await publish(t, alice.key.secret, ITEM_MD);
    expect(r.warnings).toEqual([]);
    expect(r.page).toEqual({
      id: r.page.id,
      slug: 'db-backup',
      title: '数据库每日备份',
      type: 'item',
      path: '/基础设施',
      status: 'live',
      version: 1,
      url: `https://briefing.example.com/p/${r.page.id}`,
      state: 'needs_you',
      stage: { steps: ['调研', '出方案', '实施', '验收'], current: '出方案' },
      next: '在「备份保留多久」那份方案里选 30 天还是 90 天',
      due: '2026-12-20',
      project: null,
    });
    expect(r.next).toContain('PUT /api/v1/pages/db-backup');
    expect(status(t, r.page.id)).toBe('collected');
    // GET 单个页面：同样的 page 对象，没有批阅
    const one = await get(t, alice, '/api/v1/pages/db-backup');
    expect(one.body.page).toMatchObject({ type: 'item', status: 'live', state: 'needs_you' });
    expect(one.body.review).toBeNull();
  });

  it('展示页：page 对象不带事项的卡片字段', async () => {
    const { t, alice } = await setup();
    const r = await publish(t, alice.key.secret, DISPLAY_MD);
    expect(r.warnings).toEqual([]);
    expect(r.page).toMatchObject({ slug: 'feishu-digest', type: 'display', status: 'live' });
    expect(r.page).not.toHaveProperty('state');
  });

  it('活页没写 slug：警告 missing_slug，照常发布', async () => {
    const { t, alice } = await setup();
    const r = await publish(t, alice.key.secret, ITEM_MD.replace(/^slug: .*\n/m, ''));
    expect(r.warnings.map((w: { code: string }) => w.code)).toEqual(['missing_slug']);
  });

  it('方案的响应不变：不带 type，status 是 pending', async () => {
    const { t, alice } = await setup();
    const r = await publish(t, alice.key.secret);
    expect(Object.keys(r.page)).toEqual(['id', 'slug', 'title', 'path', 'status', 'version', 'url']);
    expect(r.page.status).toBe('pending');
  });
});

describe('更新活页', () => {
  it('PUT 新版本仍存 collected；事项和展示页之间可以互换', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret, itemMd('weekly', 'working'));
    const r = await put(t, alice, 'weekly', itemMd('weekly', 'waiting'));
    expect(r.status).toBe(200);
    expect(r.body.page).toMatchObject({ status: 'live', version: 2, state: 'waiting' });
    expect(r.body.uncollected_review).toBeNull();
    expect(status(t, page.id)).toBe('collected');
    const d = await put(t, alice, 'weekly', DISPLAY_MD.replace('slug: feishu-digest', 'slug: weekly'));
    expect(d.status).toBe(200);
    expect(d.body.page).toMatchObject({ type: 'display', version: 3 });
    expect(status(t, page.id)).toBe('collected');
  });

  it('方案、汇报和活页之间不能互换：400 type_change（dry_run 也一样）', async () => {
    const { t, alice } = await setup();
    await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'a-plan'));
    await publish(t, alice.key.secret, withSlug(REPORT_MD, 'a-report'));
    await publish(t, alice.key.secret, itemMd('an-item', 'working'));
    for (const [ref, md] of [
      ['a-plan', itemMd('a-plan', 'working')],
      ['a-report', itemMd('a-report', 'working')],
      ['an-item', withSlug(EXAMPLE_MD, 'an-item')],
      ['an-item', withSlug(REPORT_MD, 'an-item')],
    ] as const) {
      for (const q of ['', '?dry_run=true']) {
        const r = await put(t, alice, ref, md, q);
        expect(r.status, `${ref}${q}`).toBe(400);
        expect(r.body.error).toMatchObject({ code: 'type_change', field: 'type' });
      }
    }
  });

  it('机主归档了活页：PUT 返回 409 page_archived，不自动恢复（内容相同也一样）；方案照旧自动取消归档', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret, itemMd('done-thing', 'working'));
    expect((await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/archive`))).status).toBe(200);
    for (const md of [itemMd('done-thing', 'working'), itemMd('done-thing', 'done')]) {
      const r = await put(t, alice, 'done-thing', md);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('page_archived');
    }
    expect(t.deps.db.get<PageRow>('SELECT * FROM pages WHERE id = ?', page.id)!.archived_at).not.toBeNull();
    const one = await get(t, alice, '/api/v1/pages/done-thing');
    expect(one.body.page.status).toBe('archived');
    expect(one.body.next).toContain('归档');

    const plan = await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'plan-x'));
    await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${plan.page.id}/archive`));
    const r = await put(t, alice, 'plan-x', withSlug(EXAMPLE_MD, 'plan-x').replace('## 背景', '## 背景\n新的一段'));
    expect(r.status).toBe(200);
    expect(r.body.warnings.map((w: { code: string }) => w.code)).toContain('unarchived');
  });
});

describe('取结果和进展', () => {
  it('GET …/review：立即返回 status live（带 wait 也不等），不改状态', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret, itemMd('quick', 'working'));
    const started = Date.now();
    const r = await get(t, alice, '/api/v1/pages/quick/review?wait=50');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'live', version: 1, review: null, waited_seconds: 0 });
    expect(r.body.next).toContain('PUT /api/v1/pages/quick');
    expect(status(t, page.id)).toBe('collected');
  });

  it('POST …/notes：进展照常能写；回复总评按现有错误处理', async () => {
    const { t, alice } = await setup();
    await publish(t, alice.key.secret, itemMd('noted', 'working'));
    const ok = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/noted/notes', { text: '跑完了第一轮' }));
    expect(ok.status).toBe(201);
    const reply = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/noted/notes', { text: '好的', reply_to: 'comment' }));
    expect(reply.status).toBeGreaterThanOrEqual(400);
  });
});

describe('GET /api/v1/pages', () => {
  it('status=live 只有活页；pending、reviewed、collected 不含活页；不带 status 时包含；type=item、display 筛选', async () => {
    const { t, alice } = await setup();
    const plan = await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'p1'));
    const done = await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'p2'));
    await submit(t, alice.auth, done.page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    await get(t, alice, '/api/v1/pages/p2/review');
    const item = await publish(t, alice.key.secret, itemMd('i1', 'working'));
    const display = await publish(t, alice.key.secret, DISPLAY_MD);
    const ids = async (q: string) => ((await get(t, alice, `/api/v1/pages${q}`)).body.items as { id: string }[]).map((x) => x.id).sort();
    expect(await ids('')).toEqual([plan.page.id, done.page.id, item.page.id, display.page.id].sort());
    expect(await ids('?status=live')).toEqual([item.page.id, display.page.id].sort());
    expect(await ids('?status=collected')).toEqual([done.page.id]);
    expect(await ids('?status=pending')).toEqual([plan.page.id]);
    expect(await ids('?type=item')).toEqual([item.page.id]);
    expect(await ids('?type=display&status=live')).toEqual([display.page.id]);
    expect(await ids('?type=item&status=collected')).toEqual([]);
    const list = (await get(t, alice, '/api/v1/pages?status=live')).body.items as Record<string, unknown>[];
    expect(list.find((x) => x.id === item.page.id)).toMatchObject({ type: 'item', status: 'live', state: 'working' });
    expect(list.find((x) => x.id === display.page.id)).toMatchObject({ type: 'display', status: 'live' });
    // 方案的列表项和以前一样，不带 type
    const planItem = ((await get(t, alice, '/api/v1/pages?status=pending')).body.items as Record<string, unknown>[])[0]!;
    expect(Object.keys(planItem)).toEqual(['id', 'slug', 'title', 'path', 'status', 'version', 'updated_at', 'url']);
    expect((await get(t, alice, '/api/v1/pages?status=bogus')).status).toBe(400);
  });
});

describe('item 挂到事项上', () => {
  it('找不到事项（或那个 slug 不是事项）：警告 item_not_found，照常发布；找到了不警告', async () => {
    const { t, alice } = await setup();
    const missing = await publish(t, alice.key.secret, planOn('p-missing', 'no-such-item'));
    expect(missing.warnings).toEqual([expect.objectContaining({ code: 'item_not_found', field: 'item', line: 6 })]);
    await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'not-an-item'));
    const wrong = await publish(t, alice.key.secret, planOn('p-wrong', 'not-an-item'));
    expect(wrong.warnings.map((w: { code: string }) => w.code)).toEqual(['item_not_found']);
    await publish(t, alice.key.secret, itemMd('real-item', 'needs_you'));
    const ok = await publish(t, alice.key.secret, planOn('p-ok', 'real-item'));
    expect(ok.warnings).toEqual([]);
    // dry_run 也给
    const dry = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages?dry_run=true', planOn('p-dry', 'nope')));
    expect(dry.body.warnings.map((w: { code: string }) => w.code)).toEqual(['item_not_found']);
  });
});

describe('GET /api/v1/board', () => {
  it('事项带卡片字段、state_since、updated_at、stale、挂在下面还没批的页面；展示页；已归档的不在里面', async () => {
    const { t, alice } = await setup();
    const t0 = t.clock.now.toISOString();
    const item = await publish(t, alice.key.secret, itemMd('backup', 'working', ['refresh: 1d']));
    const t1 = tick(t);
    await put(t, alice, 'backup', itemMd('backup', 'working', ['refresh: 1d'], '改了正文'));
    const t2 = tick(t);
    await put(t, alice, 'backup', itemMd('backup', 'needs_you', ['refresh: 1d', 'next: 选保留天数']));
    tick(t);
    await put(t, alice, 'backup', itemMd('backup', 'needs_you', ['refresh: 1d', 'next: 选保留天数（30 或 90）']));
    const plan = await publish(t, alice.key.secret, planOn('retention', 'backup'));
    const reviewed = await publish(t, alice.key.secret, planOn('retention-2', 'backup'));
    await submit(t, alice.auth, reviewed.page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    await publish(t, alice.key.secret, DISPLAY_MD);
    const gone = await publish(t, alice.key.secret, itemMd('gone', 'working'));
    await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${gone.page.id}/archive`));

    const r = await get(t, alice, '/api/v1/board');
    expect(r.status).toBe(200);
    expect(r.body.space).toEqual({ id: alice.space.id, name: alice.space.name });
    expect(r.body.items).toHaveLength(1);
    const card = r.body.items[0];
    expect(card).toMatchObject({
      id: item.page.id,
      slug: 'backup',
      type: 'item',
      state: 'needs_you',
      next: '选保留天数（30 或 90）',
      version: 4,
      refresh: '1d',
      stale: false,
      state_since: t2,
      pending_pages: [{ id: plan.page.id, slug: 'retention', title: '数据库每日备份方案', approval: null, url: `https://briefing.example.com/p/${plan.page.id}` }],
    });
    expect(card.project).toBeNull();
    expect(card.updated_at > t2).toBe(true);
    expect(t0 < t1).toBe(true);
    expect(r.body.displays).toEqual([expect.objectContaining({ slug: 'feishu-digest', type: 'display', refresh: '4h', stale: false })]);
    expect(r.body.displays[0]).not.toHaveProperty('state');
    expect(r.body.displays[0]).not.toHaveProperty('project');
    expect(r.body.pending).toEqual({ count: 1, reports: 0, approvals: 0, owner_actions: 0 });
    expect(r.body.next).toContain('在等用户');
  });

  it('最近更新取版本和进展里较晚的；超过 1.5 倍 refresh 算可能过时，写一条进展就不过时', async () => {
    const { t, alice } = await setup();
    await publish(t, alice.key.secret, DISPLAY_MD);
    tick(t, 6 * 3_600_000 + 60_000);
    let d = (await get(t, alice, '/api/v1/board')).body.displays[0];
    expect(d.stale).toBe(true);
    const at = t.clock.now.toISOString();
    await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/feishu-digest/notes', { text: '这一轮没有新消息' }));
    d = (await get(t, alice, '/api/v1/board')).body.displays[0];
    expect(d).toMatchObject({ stale: false, updated_at: at });
  });

  it('事项没写 refresh：在做超过 72 小时算可能过时，先放着不算', async () => {
    const { t, alice } = await setup();
    await publish(t, alice.key.secret, itemMd('slow', 'working'));
    await publish(t, alice.key.secret, itemMd('parked', 'on_hold'));
    tick(t, 73 * 3_600_000);
    const items = (await get(t, alice, '/api/v1/board')).body.items as { slug: string; stale: boolean }[];
    expect(Object.fromEntries(items.map((i) => [i.slug, i.stale]))).toEqual({ slow: true, parked: false });
  });
});

describe('回滚兼容', () => {
  it('回滚期间被上一版程序改回 pending、reviewed 的活页：重启后放回 collected，不进待处理队列和计数', async () => {
    const { t, alice } = await setup();
    const a = await publish(t, alice.key.secret, itemMd('rolled-a', 'working'));
    const b = await publish(t, alice.key.secret, DISPLAY_MD);
    const plan = await publish(t, alice.key.secret);
    // 上一版程序不认识活页：Agent 发新版本时把它改回 pending，机主在上一版程序里批过的变成 reviewed
    t.deps.db.run(`UPDATE pages SET status = 'pending' WHERE id = ?`, a.page.id);
    t.deps.db.run(`UPDATE pages SET status = 'reviewed' WHERE id = ?`, b.page.id);
    const pendingCount = async () => (await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}`))).body.space.counts.pending;
    expect(await pendingCount()).toBe(2);
    // 升级回来：重新启动（createApp）时补一次
    t.app = createApp(t.deps);
    expect(status(t, a.page.id)).toBe('collected');
    expect(status(t, b.page.id)).toBe('collected');
    expect(status(t, plan.page.id)).toBe('pending');
    expect(await pendingCount()).toBe(1);
    const web = (await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?status=pending`))).body;
    expect(web.items.map((x: { id: string }) => x.id)).toEqual([plan.page.id]);
    expect(web.counts).toMatchObject({ all: 3, pending: 1, reviewed: 0, collected: 0 });
  });
});
