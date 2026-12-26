/**
 * 新旧发布方、新旧网站混着用：两边谁先升级都行。上一版指 56052af：不认识后加的可选字段和 verifications 这一节，照收、原样保存，但不记账。
 * 这里把库里的账改成上一版记的样子（和真的用那一版程序写出来的逐字相同，见第一条），再用现在的程序接着读写。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildModel, materialFacts } from '../../shared/dashboard/model';
import { DASHBOARD_SECTIONS, type DashboardData, type DashboardSection } from '../../shared/dashboard/types';
import { normalizeSnapshot, SECTION_MAX } from '../../shared/dashboard/validate';
import { EVENTS_PAGE_MAX, type DashboardEventsResponse } from '../../shared/dashboard/web';
import { sha256Hex } from '../lib/ids';
import { agentRequest, call, setup, webRequest, type Actor, type Json } from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';
import { SNAPSHOT_PATH, dump, publishSnapshot, put, snapshot, view, webPath } from './test-fixtures';

const clone = (v: unknown): Json => structuredClone(v);

/** 发布方先升级：后加的字段都写了。 */
const AHEAD: Json = snapshot({
  projects: [{ id: 'photos', name: '家庭照片归档', stage: '迁移' }],
  tasks: [
    { id: 'recent', project_id: 'photos', title: '归档 2020 年以后的照片', state: 'running' },
    { id: 'copy', project_id: 'photos', title: '搬照片', state: 'running', parent_id: 'recent', deliverable_id: 'recent/copy', stage: '搬到第 4 个文件夹', last_result: '2020 年的已搬完', due_at: '2026-01-31T00:00:00+08:00', due_precision: 'day', due_basis: 'stated' },
    { id: 'probe', title: '换湿度探头', state: 'waiting', waiting_kind: 'external', can_prepare: '先写好校准步骤', next_check_at: '2026-01-18T10:00:00+08:00', also: ['photos'] },
  ],
  events: [{ id: 'e1', project_id: 'photos', kind: 'progress', at: '2026-01-15T09:40:00+08:00', title: '2020 年的照片搬完' }],
  decisions: [
    { id: 'disk', project_id: 'photos', title: '清理旧硬盘', question: '旧硬盘上的照片要不要删', recommendation: '先留一个月', reason: '抽查时有 3 个文件读得很慢', previous_recommendation: '核对完就删', change_reason: '抽查发现了读得慢的文件', decision_due_at: '2026-01-19T18:00:00+08:00', decision_due_precision: 'day', decision_due_basis: 'estimated', next_check_at: '2026-01-16T10:00:00+08:00', priority_rank: 2, is_focus: true },
    { id: 'font', title: '博客字体', question: '正文用哪种字体', priority_rank: 1 },
  ],
  verifications: [
    { id: 'v-2019', project_id: 'photos', title: '2019 年以前的照片都能打开', state: 'due' },
    { id: 'v-home', title: '新首页是不是更快打开', state: 'not_due', due_at: '2026-01-21T10:00:00+08:00' },
  ],
  health: { state: 'ok', issues: [], sources: [{ id: 'list', label: '任务清单', state: 'ok', sections: ['decisions', 'verifications'] }] },
});

/** 第一版就有的键：没写也补成 null 或空列表，所以一条什么都没写的里全都有；后加的字段没写就没有键。 */
const bare = normalizeSnapshot(Object.fromEntries(DASHBOARD_SECTIONS.map((s) => [s, [{ id: 'x', name: 'x', title: 'x', state: 'waiting', at: '2026-01-15T00:00:00Z' }]])));
const firstKeys = (section: DashboardSection) => Object.keys(bare[section][0]!);
const pick = (o: object, keys: readonly string[]): Json => Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));

/** 旧发布方：同样的内容，后加的字段和 verifications 都没有。 */
const LEGACY: Json = Object.fromEntries(
  Object.entries(clone(AHEAD)).flatMap(([k, v]) => (k === 'verifications' ? [] : [[k, (DASHBOARD_SECTIONS as readonly string[]).includes(k) ? (v as Json[]).map((x) => pick(x, firstKeys(k as DashboardSection))) : v]])),
);

/** 把账改成上一版程序记的样子：没有 verifications（来源的 sections 里也不认），上次好的内容和指纹里都没有后加的字段。 */
function asPreviousVersion(t: TestContext): void {
  const { db } = t.deps;
  db.run(`DELETE FROM dashboard_parts WHERE part = 'verifications'`);
  db.run(`DELETE FROM dashboard_items WHERE section = 'verifications'`);
  const data = normalizeSnapshot(JSON.parse(db.get<{ data: string }>('SELECT data FROM dashboards')!.data));
  const sources = data.health.sources.map((x) => ({ ...x, sections: x.sections.filter((n) => n !== 'verifications') }));
  db.run(`UPDATE dashboard_parts SET hash = ?, good_data = NULL WHERE part = 'health'`, sha256Hex(JSON.stringify({ ...data.health, sources })));
  for (const section of DASHBOARD_SECTIONS) {
    if (section === 'verifications' || section === 'events') continue;
    const items = data[section].map((x) => pick(x, firstKeys(section))) as unknown as DashboardData[typeof section];
    const json = JSON.stringify(items);
    db.run('UPDATE dashboard_parts SET hash = ?, good_data = ? WHERE part = ?', sha256Hex(json), json, section);
    for (const x of items) db.run('UPDATE dashboard_items SET facts = ? WHERE section = ? AND item_id = ?', sha256Hex(materialFacts(section, x)), section, x.id);
  }
}

const book = (t: TestContext) => [
  t.deps.db.all('SELECT part, hash, changed_revision, good_checked_at, good_data FROM dashboard_parts ORDER BY part'),
  t.deps.db.all('SELECT section, item_id, facts, changed_revision, at, project_id, kind, data FROM dashboard_items ORDER BY section, item_id'),
];

/** 账上记的：按哪版规则、记到第几次变化、哪次核对。 */
type Mark = { rules: string; revision: number; checked_at: string };

const markRead = (t: TestContext, actor: Actor, revision: number) => call(webRequest(t, actor.auth, 'POST', webPath(actor, '/read'), { revision }));

/** 上一版网站发过两次、本人都看过了，然后升级到现在的程序。 */
async function upgraded(raw: Json) {
  const { t, alice } = await setup();
  await publishSnapshot(t, alice, 0, '02:00', snapshot());
  await publishSnapshot(t, alice, 1, '02:10', clone(raw));
  await markRead(t, alice, 2);
  asPreviousVersion(t);
  return { t, alice };
}

/** 改一条的几个字段。 */
function edited(raw: Json, section: DashboardSection, id: string, patch: Json): Json {
  const next = clone(raw);
  Object.assign(
    next[section].find((x: Json) => x.id === id),
    patch,
  );
  return next;
}

const BOTH: [string, Json][] = [
  ['旧发布方', LEGACY],
  ['发布方先升级', AHEAD],
];

describe('网站升级：库里的账是上一版程序记的', () => {
  it('这里造的账和 56052af 真的写出来的逐字相同', async () => {
    // 用那个提交的源码跑同样的两次发布得到的：它不认识后加的字段，两份记出来的账一样
    for (const [, raw] of BOTH) expect(sha256Hex(JSON.stringify(book((await upgraded(raw)).t)))).toBe('e4b76bc385b61f891e6eecbb657c46a5f89fc0f281d14f604040717138f6e26b');
  });

  it.each(BOTH)('%s：读得出，已读不变，没有多出没看过的；同一份再发只更新检查时间', async (_who, raw) => {
    const { t, alice } = await upgraded(raw);
    const before = await view(t, alice);
    expect(before).toMatchObject({ revision: 2, read: { revision: 2 }, unread: {}, fallback: {} });
    // 库里早就有的新字段，升级完不用等下一份就能显示
    expect(before.parts).toEqual(normalizeSnapshot(raw));
    expect((await call(agentRequest(t, alice.key.secret, 'GET', SNAPSHOT_PATH))).body.data).toEqual(raw);

    const again = await put(t, alice, 2, '02:15', clone(raw));
    expect(again.body).toMatchObject({ changed: false, revision: 2, checked_at: '2026-01-15T02:15:00.000Z' });
    expect(await view(t, alice)).toMatchObject({ revision: 2, unread: {} });
  });

  it.each(BOTH)('%s：下一次只改了先后、重点、复查时间、在等谁，不算没看过；改了问题的只有那一条', async (_who, raw) => {
    const quiet: [DashboardSection, string, Json][] = [
      ['decisions', 'disk', { priority_rank: 9 }],
      ['decisions', 'disk', { is_focus: false }],
      ['decisions', 'font', { next_check_at: '2026-01-17T10:00:00+08:00' }],
      ['tasks', 'probe', { next_check_at: '2026-01-19T10:00:00+08:00' }],
      ['tasks', 'probe', { waiting_kind: 'date' }],
    ];
    for (const [section, id, patch] of quiet) {
      const { t, alice } = await upgraded(raw);
      await publishSnapshot(t, alice, 2, '02:20', edited(raw, section, id, patch));
      const v = await view(t, alice, '?since=2');
      expect(v.unread, JSON.stringify(patch)).toEqual({});
      expect(v.parts[section]!.find((x) => x.id === id), JSON.stringify(patch)).toMatchObject(normalizeSnapshot({ [section]: [{ ...raw[section].find((x: Json) => x.id === id), ...patch }] })[section][0]!);
    }
    const { t, alice } = await upgraded(raw);
    await publishSnapshot(t, alice, 2, '02:20', edited(raw, 'decisions', 'font', { question: '正文换不换字体' }));
    expect((await view(t, alice)).unread).toEqual({ decisions: ['font'] });
  });

  it('第一次记效果验证：不算一批新变化，开着的页面照样拿得到；之后变了、新加的照常算没看过', async () => {
    const { t, alice } = await upgraded(LEGACY);
    await publishSnapshot(t, alice, 2, '02:20', { ...clone(LEGACY), verifications: AHEAD.verifications });
    const v = await view(t, alice, '?since=2');
    expect(v.unread).toEqual({});
    expect(v.parts.verifications!.map((x) => x.id)).toEqual(['v-2019', 'v-home']);

    const next = edited({ ...clone(LEGACY), verifications: AHEAD.verifications }, 'verifications', 'v-2019', { state: 'effective' });
    next.verifications.push({ id: 'v-new', title: '备份能不能恢复', state: 'due' });
    await publishSnapshot(t, alice, 3, '02:30', next);
    expect((await view(t, alice)).unread).toEqual({ verifications: ['v-2019', 'v-new'] });
  });

  it('网站升级后旧发布方又发了几次，才开始写效果验证：同样不算一批新变化', async () => {
    const { t, alice } = await upgraded(LEGACY);
    await publishSnapshot(t, alice, 2, '02:20', edited(LEGACY, 'tasks', 'copy', { state: 'done' }));
    expect((await view(t, alice)).unread).toEqual({ tasks: ['copy'] });
    await publishSnapshot(t, alice, 3, '02:30', clone(LEGACY));
    await markRead(t, alice, 4);
    await publishSnapshot(t, alice, 4, '02:40', { ...clone(LEGACY), verifications: AHEAD.verifications });
    const v = await view(t, alice, '?since=4');
    expect([v.unread, v.parts.verifications!.length]).toEqual([{}, 2]);
  });

  it('只核对、内容没变时账也跟着走：之后有变化不用重记', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', clone(AHEAD));
    expect((await put(t, alice, 1, '02:10', clone(AHEAD))).body).toMatchObject({ changed: false, checked_at: '2026-01-15T02:10:00.000Z' });
    // 上一份原文弄坏：要是去翻它就会报错
    t.deps.db.run(`UPDATE dashboards SET data = '坏的'`);
    await publishSnapshot(t, alice, 1, '02:20', edited(AHEAD, 'tasks', 'copy', { state: 'done' }));
    expect((await view(t, alice)).revision).toBe(2);
  });

  it('升级后先来一次内容没变的核对，再来真的变化：照样先重记再比', async () => {
    const { t, alice } = await upgraded(AHEAD);
    expect((await put(t, alice, 2, '02:15', clone(AHEAD))).body).toMatchObject({ changed: false });
    await publishSnapshot(t, alice, 2, '02:20', edited(AHEAD, 'tasks', 'copy', { state: 'done' }));
    expect((await view(t, alice)).unread).toEqual({ tasks: ['copy'] });
  });

  it('旧发布方一直不写效果验证：只在升级后第一次重记，之后不再把上一份整个翻出来', async () => {
    const { t, alice } = await upgraded(LEGACY);
    await publishSnapshot(t, alice, 2, '02:20', edited(LEGACY, 'tasks', 'copy', { state: 'done' }));
    // 上一份原文弄坏：再去翻它就会报错
    t.deps.db.run(`UPDATE dashboards SET data = '坏的'`);
    await publishSnapshot(t, alice, 3, '02:30', clone(LEGACY));
    expect((await view(t, alice)).unread).toEqual({ tasks: ['copy'] });
  });

  it.each([
    ['回滚到上一版、又升级回来', (now: Mark) => ({ ...now, revision: now.revision - 1 })],
    ['换了一版指纹规则', (now: Mark) => ({ ...now, rules: 'old' })],
  ])('%s：账接不上，先重记再比，没变的不算新，变了的照常', async (_how, stale) => {
    const { t, alice } = await upgraded(AHEAD);
    // 本人只看到第 2 次：第 3 次变的那条还没看，别的早就看过，重记时不能都算成刚变过
    await publishSnapshot(t, alice, 2, '02:20', edited(AHEAD, 'tasks', 'copy', { state: 'done' }));
    const mark = () => JSON.parse(t.deps.db.get<{ good_data: string }>(`SELECT good_data FROM dashboard_parts WHERE part = 'health'`)!.good_data) as Mark;
    const now = mark();
    expect(now.revision).toBe(3);
    t.deps.db.run(`UPDATE dashboard_parts SET good_data = ? WHERE part = 'health'`, JSON.stringify(stale(now)));
    t.deps.db.run(`UPDATE dashboard_items SET facts = 'old:' || facts WHERE section <> 'events'`);
    await publishSnapshot(t, alice, 3, '02:30', edited(edited(AHEAD, 'tasks', 'copy', { state: 'done' }), 'decisions', 'font', { question: '正文换不换字体' }));
    expect((await view(t, alice)).unread).toEqual({ decisions: ['font'], tasks: ['copy'] });
    expect(mark()).toMatchObject({ rules: now.rules, revision: 4 });
  });

  it.each([
    ['整节是空的', () => []],
    ['只读到一部分', () => clone(AHEAD).tasks.slice(0, 1)],
  ])('升级前最后一份正好有来源取不到（%s）：恢复后没变的条目不算新', async (_how, tasks) => {
    const { t, alice } = await setup();
    const sources = [{ id: 'list', label: '任务清单', state: 'error', sections: ['tasks'] }];
    await publishSnapshot(t, alice, 0, '02:00', clone(AHEAD));
    await publishSnapshot(t, alice, 1, '02:10', { ...clone(AHEAD), tasks: tasks(), health: { state: 'warn', issues: [], sources } });
    await markRead(t, alice, 2);
    asPreviousVersion(t);
    // 上一版记的账里，取不到的那些条目还在，指纹里没有后加的字段
    for (const x of normalizeSnapshot(AHEAD).tasks) t.deps.db.run(`UPDATE dashboard_items SET facts = ? WHERE section = 'tasks' AND item_id = ?`, sha256Hex(materialFacts('tasks', pick(x, firstKeys('tasks')) as unknown as DashboardData['tasks'][number])), x.id);
    await publishSnapshot(t, alice, 2, '02:20', clone(AHEAD));
    expect((await view(t, alice)).unread).toEqual({});
    await publishSnapshot(t, alice, 3, '02:30', edited(AHEAD, 'tasks', 'copy', { state: 'done' }));
    expect((await view(t, alice)).unread).toEqual({ tasks: ['copy'] });
  });

  it('升级时本人还没看到最新一次：早就在的效果验证对谁都不算新', async () => {
    for (const raw of [AHEAD, LEGACY]) {
      const { t, alice } = await upgraded(raw);
      t.deps.db.run('UPDATE dashboard_reads SET revision = 1');
      await publishSnapshot(t, alice, 2, '02:20', edited({ ...clone(AHEAD) }, 'tasks', 'copy', { state: 'done' }));
      expect((await view(t, alice)).unread).not.toHaveProperty('verifications');
    }
  });

  it.each([
    ['内容变过', 4],
    ['只核对过、内容没变', 3],
  ])('回滚期间核对过的时间算数（%s）：换回来以后来源取不到，写的是最近一次核对，不是回滚以前的', async (_how, revision) => {
    const { t, alice } = await upgraded(AHEAD);
    await publishSnapshot(t, alice, 2, '02:20', edited(AHEAD, 'tasks', 'copy', { state: 'done' }));
    // 上一版不认识效果验证：别的节的时间往前走，它的停在 02:20
    t.deps.db.run(`UPDATE dashboards SET revision = ?, checked_at = '2026-01-15T02:50:00.000Z'`, revision);
    t.deps.db.run(`UPDATE dashboard_parts SET good_checked_at = '2026-01-15T02:50:00.000Z' WHERE part <> 'verifications' AND good_checked_at IS NOT NULL`);
    const broken = { ...edited(AHEAD, 'tasks', 'copy', { state: 'done' }), decisions: [], verifications: [] };
    broken.health.sources[0].state = 'error';
    await publishSnapshot(t, alice, revision, '02:55', broken);
    const { fallback } = await view(t, alice);
    expect([fallback.decisions?.checkedAt, fallback.verifications?.checkedAt]).toEqual(['2026-01-15T02:50:00.000Z', '2026-01-15T02:50:00.000Z']);
  });

  it('升级后的第一份里效果验证真的变了、新加了一条：照常算没看过，没变的不算', async () => {
    const { t, alice } = await upgraded(AHEAD);
    const next = edited(AHEAD, 'verifications', 'v-2019', { state: 'effective' });
    next.verifications.push({ id: 'v-new', title: '备份能不能恢复', state: 'due' });
    await publishSnapshot(t, alice, 2, '02:20', next);
    expect((await view(t, alice)).unread).toEqual({ verifications: ['v-2019', 'v-new'] });
  });

  it('升级后的第一份把效果验证清空了：页面跟着变空，不是留着上一份的', async () => {
    const { t, alice } = await upgraded(AHEAD);
    await publishSnapshot(t, alice, 2, '02:20', { ...clone(AHEAD), verifications: [] });
    expect((await view(t, alice, '?since=2')).parts.verifications).toEqual([]);
    const broken = { ...clone(AHEAD), verifications: [] };
    broken.health.sources[0].state = 'error';
    await publishSnapshot(t, alice, 3, '02:30', broken);
    expect(await view(t, alice)).toMatchObject({ parts: { verifications: [] }, fallback: {} });
  });

  it('全新的工作台照旧：第一份就带着的看过以后不算新，之后才出现的算', async () => {
    const { t, alice } = await setup();
    await publishSnapshot(t, alice, 0, '02:00', snapshot());
    await markRead(t, alice, 1);
    await publishSnapshot(t, alice, 1, '02:10', snapshot({ verifications: AHEAD.verifications }));
    expect((await view(t, alice)).unread).toEqual({ verifications: ['v-2019', 'v-home'] });
    // 只存过自定义视图、还没有快照的工作台，第一份也是全新的
    t.deps.db.run('UPDATE dashboards SET revision = 0, content_hash = NULL, checked_at = NULL, data = NULL');
    for (const table of ['dashboard_parts', 'dashboard_items', 'dashboard_reads']) t.deps.db.run(`DELETE FROM ${table}`);
    await markRead(t, alice, 0);
    await publishSnapshot(t, alice, 0, '02:00', snapshot({ verifications: AHEAD.verifications }));
    expect((await view(t, alice)).unread).toEqual({ verifications: ['v-2019', 'v-home'] });
  });

  it('升级后的第一份就碰上来源取不到：待决定、效果验证沿用上一份的，后加的字段都在；恢复后照旧的不算新', async () => {
    const { t, alice } = await upgraded(AHEAD);
    const broken = { ...clone(AHEAD), decisions: [], verifications: [] };
    broken.health.sources[0].state = 'error';
    await publishSnapshot(t, alice, 2, '02:20', broken);
    const down = await view(t, alice, '?since=2');
    const { decisions, verifications } = normalizeSnapshot(AHEAD);
    expect(down.parts).toMatchObject({ decisions, verifications });
    expect(down.fallback).toEqual({
      decisions: { checkedAt: '2026-01-15T02:10:00.000Z', source: '任务清单' },
      verifications: { checkedAt: '2026-01-15T02:10:00.000Z', source: '任务清单' },
    });
    await publishSnapshot(t, alice, 3, '02:30', clone(AHEAD));
    expect(await view(t, alice)).toMatchObject({ fallback: {}, unread: {} });
  });

  it('dry_run 什么都不写；冲突、检查时间倒退、两个请求同时来，和升级前一样', async () => {
    const { t, alice } = await upgraded(AHEAD);
    const next = edited(AHEAD, 'decisions', 'font', { question: '正文换不换字体' });
    const before = dump(t);
    expect((await put(t, alice, 2, '02:20', next, '?dry_run=true')).body).toMatchObject({ dry_run: true, changed: true, revision: 3, warnings: [] });
    const conflict = await put(t, alice, 1, '02:20', next);
    expect([conflict.status, conflict.body.error.code, conflict.body.current.revision]).toEqual([409, 'revision_conflict', 2]);
    const late = await put(t, alice, 2, '02:09', next);
    expect([late.status, late.body.error.code]).toEqual([409, 'checked_at_regressed']);
    expect(dump(t)).toEqual(before);

    const both = await Promise.all([put(t, alice, 2, '02:20', next), put(t, alice, 2, '02:20', edited(AHEAD, 'tasks', 'copy', { stage: '搬完了' }))]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await view(t, alice)).revision).toBe(3);
  });
});

describe('发布方来回换', () => {
  it('旧快照、新快照、再回到旧快照：都能发、原样读回；等你定的件数不变，没写的字段就没有', async () => {
    const { t, alice } = await setup();
    const asks: (string | undefined)[][] = [];
    for (const [i, raw] of [LEGACY, AHEAD, LEGACY].entries()) {
      const r = await publishSnapshot(t, alice, i, `02:0${i}`, clone(raw));
      expect([r.changed, r.warnings, r.data]).toEqual([true, [], raw]);
      const { parts, refs, pending } = await view(t, alice);
      expect(parts).toEqual(normalizeSnapshot(raw));
      asks.push(buildModel(parts as DashboardData, refs, pending).asks.map(({ ask }) => (ask.kind === 'decision' ? (ask.entry.question ?? ask.entry.title) : ask.id)));
    }
    expect(asks).toEqual([['清理旧硬盘', '博客字体'], ['正文用哪种字体', '旧硬盘上的照片要不要删'], ['清理旧硬盘', '博客字体']]);
  });

  it('后加的字段写错了照样发得出去，提醒写明哪一个没用上', async () => {
    const { t, alice } = await setup();
    const raw = edited(AHEAD, 'decisions', 'disk', { priority_rank: '1', decision_due_at: '明天' });
    raw.verifications.push({ id: 'v-2019', title: '重复的' });
    const r = await publishSnapshot(t, alice, 0, '02:00', raw);
    expect(r.warnings.map((w: Json) => [w.code, w.field])).toEqual([
      ['ignored_value', 'data.decisions[0].decision_due_at'],
      ['ignored_value', 'data.decisions[0].priority_rank'],
      ['ignored_value', 'data.verifications[2]'],
    ]);
    expect(r.data).toEqual(raw);
    expect((await view(t, alice)).parts.decisions![0]).not.toHaveProperty('priority_rank');
  });
});

describe('来源取不到', () => {
  it('待决定、效果验证用上次好的内容顶上，后加的字段都在；整节不写也一样', async () => {
    for (const gone of [{ decisions: [], verifications: [] }, { decisions: [], verifications: undefined }]) {
      const { t, alice } = await setup();
      await publishSnapshot(t, alice, 0, '02:00', clone(AHEAD));
      await markRead(t, alice, 1);
      const broken = { ...clone(AHEAD), ...gone };
      broken.health.sources[0].state = 'error';
      await publishSnapshot(t, alice, 1, '02:10', broken);
      const down = await view(t, alice);
      const { decisions, verifications } = normalizeSnapshot(AHEAD);
      expect(down.parts).toMatchObject({ decisions, verifications });
      expect(Object.keys(down.fallback)).toEqual(['decisions', 'verifications']);
      expect(down.unread).toEqual({});
    }
  });
});

describe('条数', () => {
  it(`每一节都正好到上限：收下、全都显示；动态按 ${EVENTS_PAGE_MAX} 条一页翻完不漏不重。多一条时老的节拒收，效果验证只丢多出来的`, async () => {
    const { t, alice } = await setup();
    const fill = (section: DashboardSection, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${section[0]}${i}`,
        [section === 'projects' ? 'name' : 'title']: '例',
        ...(section === 'tasks' ? { state: 'done' } : section === 'events' ? { at: new Date(Date.UTC(2026, 0, 1) + Math.floor(i / 7) * 1000).toISOString() } : {}),
      }));
    const full = snapshot(Object.fromEntries(DASHBOARD_SECTIONS.map((s) => [s, fill(s, SECTION_MAX[s])])));
    const r = await publishSnapshot(t, alice, 0, '02:00', full);
    expect(r.warnings).toEqual([]);
    const first = await view(t, alice);
    for (const s of DASHBOARD_SECTIONS) expect(first.parts[s], s).toHaveLength(s === 'events' ? EVENTS_PAGE_MAX : SECTION_MAX[s]);

    const seen = first.parts.events!.map((e) => e.id);
    for (let cursor = first.eventsCursor; cursor !== null; ) {
      const page = (await call(webRequest(t, alice.auth, 'GET', webPath(alice, `/events?limit=${EVENTS_PAGE_MAX}&before=${cursor}`)))).body as DashboardEventsResponse;
      seen.push(...page.events.map((e) => e.id));
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(SECTION_MAX.events);
    expect(new Set(seen)).toEqual(new Set(full.events.map((e: Json) => e.id)));

    expect((await put(t, alice, 1, '02:10', { ...full, decisions: fill('decisions', SECTION_MAX.decisions + 1) })).body.error).toMatchObject({ code: 'invalid_snapshot', field: 'data.decisions' });
    const over = await publishSnapshot(t, alice, 1, '02:10', { ...full, verifications: fill('verifications', SECTION_MAX.verifications + 1) });
    expect(over.warnings.map((w: Json) => [w.code, w.field])).toEqual([['ignored_value', 'data.verifications']]);
    expect((await view(t, alice)).parts.verifications).toHaveLength(SECTION_MAX.verifications);
  });
});

describe('演练脚本 scripts/dashboard-contract.mjs', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  /** 用一份快照文件跑一遍；临时目录单独给，跑完看有没有删干净。 */
  function rehearse(file: Json, env: Record<string, string> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-test-'));
    try {
      fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(file));
      const r = spawnSync(process.execPath, ['scripts/dashboard-contract.mjs', path.join(dir, 'snapshot.json')], { cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: dir, ...env }, encoding: 'utf8' });
      return { status: r.status, out: r.stdout + r.stderr, left: fs.readdirSync(dir).filter((n) => n.startsWith('dashboard-contract-')) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it('自己的快照：列出提醒、认出的可选字段、等你定的先后，旧写法和新写法来回换；跑完删干净，退出码 0', () => {
    const raw = clone(AHEAD);
    raw.tasks[1].stage = 7;
    // 刚核对完的快照：各步往后排的检查时间不能超出服务器的时间太多
    const { status, out, left } = rehearse({ expected_revision: 41, checked_at: new Date().toISOString(), data: raw });
    expect([status, left], out).toEqual([0, []]);
    expect(out).not.toContain('失败');
    for (const text of ['提醒 1 条\n      - ignored_value：data.tasks[1].stage', 'tasks.parent_id 1、', '、verifications 2\n', '等你定 2 件\n      1. 正文用哪种字体（', '\n      2. 旧硬盘上的照片要不要删（', '等你定依次是 2、2、2 件\n全部通过']) expect(out).toContain(text);
    expect(out).not.toContain('tasks.stage');
  }, 60_000);

  it('没写可选字段的旧快照照样走完；不合格的列出原因，BUILD 写错也直说，退出码 1', () => {
    const old = rehearse(LEGACY);
    expect([old.status, old.left], old.out).toEqual([0, []]);
    expect(old.out).toContain('认出的可选字段：没有写');
    expect(old.out).toContain('跳过  旧写法和新写法来回换');
    const bad = rehearse(edited(AHEAD, 'tasks', 'copy', { state: 'flying' }));
    expect([bad.status, bad.left], bad.out).toEqual([1, []]);
    expect(bad.out).toContain('data.tasks[1].state');
    const nowhere = rehearse(AHEAD, { BUILD: os.tmpdir() });
    expect([nowhere.status, nowhere.left, nowhere.out.includes('src/server/main.ts')]).toEqual([1, [], true]);
  }, 60_000);
});
