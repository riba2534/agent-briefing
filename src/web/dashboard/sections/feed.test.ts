/** 动态翻页：接口地址、并进新来的、接不上时重来、丢掉晚到的旧响应。 */
import { describe, expect, it } from 'vitest';
import { buildModel } from '../../../shared/dashboard/model';
import type { DashboardEvent } from '../../../shared/dashboard/types';
import type { DashboardPageRef } from '../../../shared/dashboard/web';
import { emptyFeed, eventsPath, feedReducer, matchEvent, mergeEvents, refreshHead, type EventPage, type FeedState } from './feed';
import { EMPTY, snapshot } from './test-fixtures';

const ref = (id: string): DashboardPageRef => ({ id, slug: null, title: id, type: 'plan', status: 'pending' });
/** 第 n 分钟的一条。 */
const ev = (n: number, title = `第 ${n} 条`): DashboardEvent =>
  snapshot({ ...EMPTY, events: [{ id: `e${n}`, title, at: new Date(Date.UTC(2026, 0, 15, 0, n)).toISOString() }] }).events[0]!;
const page = (ns: number[], cursor: string | null, refs: EventPage['refs'] = {}): EventPage => ({ events: ns.map((n) => ev(n)), cursor, refs });
const ids = (p: EventPage | null) => p?.events.map((e) => e.id);

it('接口地址只带写了的条件；第一页取满 200 条，往下每页 50 条', () => {
  expect(eventsPath('sp/1', 'work-progress', { project: '-', kind: null, q: ' 100% ' })).toBe('/api/web/spaces/sp%2F1/dashboards/work-progress/events?project=-&q=100%25&limit=200');
  expect(eventsPath('sp_1', 'w', { project: null, kind: 'result', q: '' }, 'c=1')).toBe('/api/web/spaces/sp_1/dashboards/w/events?before=c%3D1&kind=result&limit=50');
});

it('先在手上的动态里找：条件和接口一致，项目不在清单里的算独立事项', () => {
  const d = snapshot({
    ...EMPTY,
    projects: [{ id: 'p', name: '项目' }],
    events: [
      { id: '1', project_id: 'p', kind: 'result', title: 'Preview ready', at: '2026-01-15T09:00:00+08:00' },
      { id: '2', project_id: 'gone', kind: 'progress', title: '别的', detail: '说明里有 preview', at: '2026-01-15T08:00:00+08:00' },
    ],
  });
  const find = (f: object) => d.events.filter((e) => matchEvent(e, { project: null, kind: null, q: '', ...f }, buildModel(d))).map((e) => e.id);
  expect(find({ q: 'PREVIEW' })).toEqual(['1', '2']);
  expect(find({ project: 'p' })).toEqual(['1']);
  expect(find({ project: '-' })).toEqual(['2']);
  expect(find({ kind: 'progress' })).toEqual(['2']);
});

describe('并进新来的', () => {
  it('同一个 id 用新的内容，不重复，新的在前', () => {
    const r = mergeEvents([ev(3), ev(2, '更正过')], [ev(2, '原来的'), ev(1)]);
    expect(r.map((e) => e.title)).toEqual(['第 3 条', '更正过', '第 1 条']);
  });

  it('接得上：翻出来的留着，游标不变，页面解析合在一起', () => {
    const r = refreshHead(page([3, 2, 1], 'c1', { old: ref('pg_old') }), page([4, 3], 'c3', { fresh: ref('pg_new') }));
    expect(ids(r)).toEqual(['e4', 'e3', 'e2', 'e1']);
    expect(r.cursor).toBe('c1');
    expect(Object.keys(r.refs).sort()).toEqual(['fresh', 'old']);
  });

  it('只有一条因为更正了时间、从旧处挪上来的不算接上：中间漏的那一截要重新翻', () => {
    const moved = { ...ev(2), at: ev(9).at };
    const head = { ...page([8, 7], 'c7'), events: [moved, ev(8), ev(7)] };
    expect(refreshHead(page([3, 2, 1], 'c1'), head)).toBe(head);
  });

  it('更正之后不再符合条件的去掉：新的一段覆盖到的时间里没有它；比那一段更早的留着', () => {
    expect(ids(refreshHead(page([5, 4, 3, 2, 1], 'c1'), page([5, 3], 'c3')))).toEqual(['e5', 'e3', 'e2', 'e1']);
    // 新的一段已经到底了：手上多出来的都是不再符合的
    const all = refreshHead(page([5, 4, 3], 'c3'), page([5, 3], null));
    expect(ids(all)).toEqual(['e5', 'e3']);
    expect(all.cursor).toBeNull();
  });

  it('接不上（中间漏了一截）：只留新的一段，从它往下重新翻', () => {
    const head = page([9, 8], 'c8');
    expect(refreshHead(page([3, 2], 'c2'), head)).toBe(head);
  });
});

describe('翻页的状态', () => {
  const open: FeedState = { ...emptyFeed('A'), page: page([5, 4], 'c4', { a: ref('pg_a') }) };

  it('换了筛选以后，上一个筛选晚到的响应、错误都丢掉', () => {
    const b = feedReducer(open, { type: 'open', key: 'B' });
    expect(b).toEqual(emptyFeed('B'));
    expect(feedReducer(b, { type: 'head', key: 'A', page: page([1], null) })).toBe(b);
    expect(feedReducer(b, { type: 'more', key: 'A', before: 'c4', page: page([1], null) })).toBe(b);
    expect(feedReducer(b, { type: 'fail', key: 'A', at: 'head', text: '坏了' })).toBe(b);
  });

  it('往下翻回来的里面有手上已有的一条：用刚取回的（可能更正过）', () => {
    const s = feedReducer(open, { type: 'start', key: 'A', at: 'more', base: open.page! });
    const r = feedReducer(s, { type: 'more', key: 'A', before: 'c4', page: { ...page([3], null), events: [ev(4, '更正过'), ev(3)] } });
    expect(r.page!.events.map((e) => e.title)).toEqual(['第 5 条', '更正过', '第 3 条']);
  });

  it('往下翻一页：接在后面，游标往前走，页面解析攒着', () => {
    const s = feedReducer(open, { type: 'start', key: 'A', at: 'more', base: open.page! });
    expect(s.busy).toBe('more');
    const r = feedReducer(s, { type: 'more', key: 'A', before: 'c4', page: page([3, 2], null, { b: ref('pg_b') }) });
    expect(ids(r.page)).toEqual(['e5', 'e4', 'e3', 'e2']);
    expect(r.page!.cursor).toBeNull();
    expect(Object.keys(r.page!.refs).sort()).toEqual(['a', 'b']);
    expect(r.busy).toBeNull();
  });

  it('等的时候最前一段换过、游标对不上：这一页不要，免得中间缺一截', () => {
    const moved = feedReducer({ ...open, busy: 'more' }, { type: 'sync', key: 'A', page: page([20, 19], 'c19') });
    const r = feedReducer(moved, { type: 'more', key: 'A', before: 'c4', page: page([3, 2], null) });
    expect(ids(r.page)).toEqual(['e20', 'e19']);
    expect(r.busy).toBeNull();
  });

  it('没取到：第一页和往下翻的都报出来；已经有内容时悄悄刷新失败不打扰', () => {
    expect(feedReducer(emptyFeed('A'), { type: 'fail', key: 'A', at: 'head', text: '坏了' }).error).toEqual({ at: 'head', text: '坏了' });
    expect(feedReducer(open, { type: 'fail', key: 'A', at: 'more', text: '坏了' }).error).toEqual({ at: 'more', text: '坏了' });
    expect(feedReducer(open, { type: 'fail', key: 'A', at: 'head', text: '坏了' })).toBe(open);
  });

  it('悄悄刷新不碰正在翻的那一页', () => {
    const s = feedReducer({ ...open, busy: 'more' }, { type: 'start', key: 'A', at: 'head' });
    expect(feedReducer(s, { type: 'head', key: 'A', page: page([6, 5], 'c5') })).toMatchObject({ busy: 'more', page: { cursor: 'c4' } });
  });
});
