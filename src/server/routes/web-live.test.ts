/**
 * 活页（事项、展示页）在网页接口上的行为：看板、活页详情（卡片字段、相关页面）、批阅页的事项条、空间卡片的计数、
 * 页面列表的筛选和 typeCounts，以及批阅、批注接口对活页一律拒绝。
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BoardResponse, PageDetailResponse, PageListResponse, SpaceDTO } from '../../shared/web-api';
import { parseBriefing } from '../../shared/briefing';
import { EXAMPLE_MD, RECOMMENDED_ANSWERS, REPORT_MD, agentRequest, call, publish, setup, submit, webRequest, withSlug, type Actor } from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

const ITEM_MD = fs.readFileSync(new URL('../../shared/briefing/fixtures/item.md', import.meta.url), 'utf8');
const DISPLAY_MD = fs.readFileSync(new URL('../../shared/briefing/fixtures/display.md', import.meta.url), 'utf8');

function itemMd(slug: string, state: string, extra: string[] = []): string {
  return ['---', `title: 事项 ${slug}`, 'type: item', `slug: ${slug}`, `summary: ${slug} 的现状`, `state: ${state}`, ...extra, '---', '', '正文'].join('\n');
}

function planOn(slug: string, item: string, md = EXAMPLE_MD): string {
  return withSlug(md, slug).replace(/^slug: .*$/m, `slug: ${slug}\nitem: ${item}`);
}

function tick(t: TestContext, ms = 60_000): void {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
}

async function webGet<T>(t: TestContext, a: Actor, path: string): Promise<T> {
  const r = await call(webRequest(t, a.auth, 'GET', path));
  expect(r.status, path).toBe(200);
  return r.body as T;
}

describe('GET /api/web/spaces/:spaceId/board', () => {
  it('事项和展示页（不含已归档），按最近更新从新到旧；待处理的份数和队首；挂在事项下还没批的页面', async () => {
    const { t, alice, bob } = await setup();
    tick(t);
    const plan = await publish(t, alice.key.secret, planOn('retention', 'db-backup'));
    tick(t);
    const report = await publish(t, alice.key.secret, withSlug(REPORT_MD, 'weekly-report'));
    tick(t);
    const item = await publish(t, alice.key.secret, ITEM_MD);
    tick(t);
    const working = await publish(t, alice.key.secret, itemMd('second', 'working'));
    tick(t);
    const display = await publish(t, alice.key.secret, DISPLAY_MD);
    const gone = await publish(t, alice.key.secret, itemMd('gone', 'done'));
    await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${gone.page.id}/archive`));

    const board = await webGet<BoardResponse>(t, alice, `/api/web/spaces/${alice.space.id}/board`);
    expect(board.items.map((c) => c.id)).toEqual([working.page.id, item.page.id]);
    expect(board.displays.map((c) => c.id)).toEqual([display.page.id]);
    expect(board.pending).toEqual({ count: 2, reports: 1, first: plan.page.id, approvals: 0, ownerActions: 0 });
    const card = board.items[1]!;
    expect(card).toMatchObject({
      slug: 'db-backup',
      type: 'item',
      title: '数据库每日备份',
      path: '/基础设施',
      state: 'needs_you',
      next: '在「备份保留多久」那份方案里选 30 天还是 90 天',
      due: '2026-12-20',
      refresh: '1d',
      stale: false,
      archived: false,
      pending: [{ id: plan.page.id, title: '数据库每日备份方案', type: 'plan', approval: null }],
      notes: null,
      project: null,
    });
    expect(card.stateSince).toBe(card.publishedAt);
    expect(card.lastUpdate).toBe(card.publishedAt);
    expect(board.displays[0]).toMatchObject({ state: null, stage: null, next: null, due: null, stateSince: null, pending: [] });
    expect(report.page.id).toBeTruthy();
    // 别人的空间看不到
    expect((await call(webRequest(t, bob.auth, 'GET', `/api/web/spaces/${alice.space.id}/board`))).status).toBe(404);
  });
});

describe('空间卡片的计数和页面列表', () => {
  it('counts 带活页数、没完结的事项数、等你的数；待处理不含活页；没有活页的空间不带这三项', async () => {
    const { t, alice } = await setup();
    let space = (await webGet<{ space: SpaceDTO }>(t, alice, `/api/web/spaces/${alice.space.id}`)).space;
    expect(space.counts).not.toHaveProperty('live');
    await publish(t, alice.key.secret, ITEM_MD);
    await publish(t, alice.key.secret, itemMd('w', 'working'));
    await publish(t, alice.key.secret, itemMd('d', 'done'));
    await publish(t, alice.key.secret, DISPLAY_MD);
    await publish(t, alice.key.secret);
    space = (await webGet<{ space: SpaceDTO }>(t, alice, `/api/web/spaces/${alice.space.id}`)).space;
    expect(space.counts).toMatchObject({ pages: 5, pending: 1, reviewed: 0, live: 4, items: 2, itemsNeedYou: 1 });
    const list = await webGet<{ items: SpaceDTO[] }>(t, alice, '/api/web/spaces');
    expect(list.items[0]!.counts).toEqual(space.counts);
  });

  it('列表：活页只在全部、已归档和按类型筛选里；counts 只算进全部；typeCounts 带 item、display；事项带 state', async () => {
    const { t, alice } = await setup();
    const plan = await publish(t, alice.key.secret);
    const item = await publish(t, alice.key.secret, ITEM_MD);
    const display = await publish(t, alice.key.secret, DISPLAY_MD);
    const base = `/api/web/spaces/${alice.space.id}/pages`;
    const all = await webGet<PageListResponse>(t, alice, base);
    expect(all.items.map((p) => p.id).sort()).toEqual([plan.page.id, item.page.id, display.page.id].sort());
    expect(all.counts).toEqual({ all: 3, pending: 1, reviewed: 0, collected: 0, archived: 0 });
    expect(all.typeCounts).toEqual({ plan: 1, report: 0, item: 1, display: 1 });
    expect(all.items.find((p) => p.id === item.page.id)).toMatchObject({ type: 'item', state: 'needs_you', status: 'collected' });
    expect(all.items.find((p) => p.id === display.page.id)).not.toHaveProperty('state');
    expect((await webGet<PageListResponse>(t, alice, `${base}?status=collected`)).items).toEqual([]);
    expect((await webGet<PageListResponse>(t, alice, `${base}?type=item`)).items.map((p) => p.id)).toEqual([item.page.id]);
    expect((await webGet<PageListResponse>(t, alice, `${base}?type=display`)).counts).toEqual({ all: 1, pending: 0, reviewed: 0, collected: 0, archived: 0 });
    await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${item.page.id}/archive`));
    const archived = await webGet<PageListResponse>(t, alice, `${base}?status=archived`);
    expect(archived.items.map((p) => p.id)).toEqual([item.page.id]);
  });
});

describe('活页详情和事项条', () => {
  it('活页详情带卡片和挂在它下面的页面（待处理的在前，带结论）；方案详情带所挂事项的卡片', async () => {
    const { t, alice } = await setup();
    const item = await publish(t, alice.key.secret, ITEM_MD);
    tick(t);
    const done = await publish(t, alice.key.secret, planOn('older', 'db-backup'));
    await submit(t, alice.auth, done.page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    tick(t);
    const waiting = await publish(t, alice.key.secret, planOn('newer', 'db-backup'));
    await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'unrelated'));

    const detail = await webGet<PageDetailResponse>(t, alice, `/api/web/pages/${item.page.id}`);
    expect(detail.page.type).toBe('item');
    expect(detail.live?.card).toMatchObject({ id: item.page.id, state: 'needs_you', pending: [{ id: waiting.page.id }] });
    expect(detail.live?.related.map((r) => [r.id, r.status, r.verdict])).toEqual([
      [waiting.page.id, 'pending', null],
      [done.page.id, 'reviewed', 'approve'],
    ]);
    expect(detail.item).toBeNull();
    expect(parseBriefing(detail.version.source).frontMatter?.type).toBe('item');

    const planDetail = await webGet<PageDetailResponse>(t, alice, `/api/web/pages/${waiting.page.id}`);
    expect(planDetail.live).toBeNull();
    expect(planDetail.item).toMatchObject({ id: item.page.id, title: '数据库每日备份', state: 'needs_you', stage: { current: '出方案' } });
    const plain = await webGet<PageDetailResponse>(t, alice, `/api/web/pages/${done.page.id}?version=1`);
    expect(plain.item?.id).toBe(item.page.id);
    expect(plain.item?.archived).toBe(false);
    // 事项被机主归档后，事项条照样给出卡片，带 archived: true（界面写「已归档」）
    await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${item.page.id}/archive`));
    expect((await webGet<PageDetailResponse>(t, alice, `/api/web/pages/${waiting.page.id}`)).item).toMatchObject({ id: item.page.id, archived: true });
  });

  it('看旧版本：版本列表照常，卡片按当前版本', async () => {
    const { t, alice } = await setup();
    const item = await publish(t, alice.key.secret, itemMd('ver', 'working'));
    tick(t);
    await call(agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/ver', itemMd('ver', 'done')));
    const old = await webGet<PageDetailResponse>(t, alice, `/api/web/pages/${item.page.id}?version=1`);
    expect(old.page.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(old.version.isCurrent).toBe(false);
    expect(old.live?.card.state).toBe('done');
  });
});

describe('批阅接口对活页一律拒绝', () => {
  it('存草稿、提交、按题提交、撤回、写批注：400 not_reviewable，状态不变', async () => {
    const { t, alice } = await setup();
    const item = await publish(t, alice.key.secret, ITEM_MD);
    const id = item.page.id;
    const block = parseBriefing(ITEM_MD).blocks[0]!.id;
    const attempts = [
      ['PUT', `/api/web/pages/${id}/review/draft`, { version: 1, answers: {}, comment: '' }],
      ['POST', `/api/web/pages/${id}/review/submit`, { version: 1, verdict: 'approve', answers: {}, comment: '' }],
      ['POST', `/api/web/pages/${id}/review/handover`, { version: 1, ids: ['x'], answers: {}, comment: '' }],
      ['POST', `/api/web/pages/${id}/review/reopen`, { version: 1 }],
      ['POST', `/api/web/pages/${id}/annotations`, { version: 1, anchor: { type: 'block', block, section: null }, kind: 'comment', body: '批注' }],
    ] as const;
    for (const [method, path, body] of attempts) {
      const r = await call(webRequest(t, alice.auth, method, path, body));
      expect(r.status, path).toBe(400);
      expect(r.body.error.code, path).toBe('not_reviewable');
    }
    const space = (await webGet<{ space: SpaceDTO }>(t, alice, `/api/web/spaces/${alice.space.id}`)).space;
    expect(space.counts).toMatchObject({ pending: 0, reviewed: 0 });
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reviews')!.n).toBe(0);
  });

  it('批注的改、删、标为已解决也拒绝活页（回滚期间在上一版程序里写下的批注）：400 not_reviewable，批注不变', async () => {
    const { t, alice } = await setup();
    const item = await publish(t, alice.key.secret, itemMd('noted-item', 'working'));
    await call(agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/noted-item', itemMd('noted-item', 'waiting')));
    const now = t.clock.now.toISOString();
    const insert = (id: string, version: number) =>
      t.deps.db.run(
        `INSERT INTO annotations (id, page_id, version, anchor, kind, body, status, agent_reply, agent_reply_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'comment', '上一版程序里写的', 'open', NULL, NULL, ?, ?)`,
        id,
        item.page.id,
        version,
        JSON.stringify({ type: 'block', block: 'b1', section: null }),
        now,
        now,
      );
    insert('an_old', 1);
    insert('an_cur', 2);
    for (const [method, path, body] of [
      ['PATCH', '/api/web/annotations/an_cur', { body: '改一下' }],
      ['DELETE', '/api/web/annotations/an_cur', undefined],
      ['POST', '/api/web/annotations/an_old/resolve', { resolved: true }],
    ] as const) {
      const r = await call(webRequest(t, alice.auth, method, path, body));
      expect(r.status, `${method} ${path}`).toBe(400);
      expect(r.body.error.code, `${method} ${path}`).toBe('not_reviewable');
    }
    expect(t.deps.db.all<{ id: string; body: string; status: string }>('SELECT id, body, status FROM annotations ORDER BY id')).toEqual([
      { id: 'an_cur', body: '上一版程序里写的', status: 'open' },
      { id: 'an_old', body: '上一版程序里写的', status: 'open' },
    ]);
  });

  it('网页列表接口的非法 type：报错里写全四种类型', async () => {
    const { t, alice } = await setup();
    const r = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?type=summary`));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: 'invalid_request', field: 'type', message: 'type 只能是 plan、report、item、display 之一' });
  });
});
