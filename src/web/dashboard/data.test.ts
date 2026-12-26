import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FULL_SNAPSHOT } from '../../shared/dashboard/fixture';
import { DASHBOARD_PARTS, type DashboardData } from '../../shared/dashboard/types';
import { normalizeSnapshot } from '../../shared/dashboard/validate';
import type { DashboardResponse } from '../../shared/dashboard/web';
import { ApiRequestError } from '../api';
import type { DashboardState } from './context';
import { applyRead, createFeed, mergeResponse, nextDelay, POLL_MS, serverTime, sinceQuery, TIMEOUT_MS, TimeoutError, type Feed } from './data';

const DATA = normalizeSnapshot(FULL_SNAPSHOT) as DashboardData;
const clone = <T,>(v: T): T => structuredClone(v);

/** hashes 按 DATA 加上这次带的节算：没带的节和 DATA 一样。 */
function response(over: Partial<DashboardResponse> = {}): DashboardResponse {
  const now = { ...DATA, ...over.parts };
  return {
    hashes: Object.fromEntries(DASHBOARD_PARTS.map((k) => [k, JSON.stringify(now[k])])),
    slug: 'work-progress',
    serverNow: '2026-01-15T02:03:00.000Z',
    revision: 3,
    checkedAt: '2026-01-15T02:00:00.000Z',
    updatedAt: '2026-01-15T01:55:00.000Z',
    parts: clone(DATA),
    fallback: {},
    unread: { tasks: ['blog-toc'] },
    read: { revision: 2, at: '2026-01-15T00:00:00.000Z' },
    refs: { 'photo-storage': { id: 'pg_1', slug: null, title: '旧硬盘', type: 'plan', status: 'pending' } },
    pending: [],
    eventsCursor: null,
    template: null,
    ...over,
  };
}

/** 接得上的合并。 */
const merge = (prev: DashboardState | null, res: DashboardResponse): DashboardState => mergeResponse(prev, res)!;

describe('合并响应', () => {
  it('第一份整份用上；没带的节补成空列表', () => {
    const s = merge(null, response({ parts: { projects: clone(DATA.projects) }, hashes: { projects: 'x' } }));
    expect(s.data.projects).toEqual(DATA.projects);
    expect(s.data.tasks).toEqual([]);
    expect(s.data.health.state).toBe('unknown');
    expect(s.revision).toBe(3);
  });

  it('只换变过的节，没变的节、refs、待处理、未读都保持同一个对象', () => {
    const a = merge(null, response());
    const tasks = clone(DATA.tasks);
    tasks[0]!.state = 'done';
    const b = merge(a, response({ revision: 4, parts: { tasks, events: clone(DATA.events) } }));
    expect(b.data).not.toBe(a.data);
    expect(b.data.tasks[0]!.state).toBe('done');
    // 带了、但内容一样的节也不换
    expect(b.data.events).toBe(a.data.events);
    for (const k of ['projects', 'decisions', 'commitments', 'agenda', 'actions', 'health'] as const) expect(b.data[k]).toBe(a.data[k]);
    for (const k of ['refs', 'pending', 'unread', 'fallback', 'read'] as const) expect(b[k]).toBe(a[k]);
  });

  it('只有核对时间变了：data 是同一个对象，界面不重算', () => {
    const a = merge(null, response());
    const b = merge(a, response({ checkedAt: '2026-01-15T02:05:00.000Z', parts: {} }));
    expect(b.checkedAt).toBe('2026-01-15T02:05:00.000Z');
    expect(b.data).toBe(a.data);
  });

  it('什么都没变：返回同一个对象', () => {
    const a = merge(null, response());
    expect(merge(a, clone(response({ parts: {} })))).toBe(a);
  });

  it('服务器恢复了更早的备份（revision 变小）：整份换成服务器上的，已读也按它的', () => {
    const a = applyRead(merge(null, response({ revision: 5 })), { revision: 5, at: '2026-01-15T02:03:00.000Z' });
    const b = merge(a, response({ revision: 4 }));
    expect(b).toEqual(merge(null, response({ revision: 4 })));
    expect(b.read!.revision).toBe(2);
  });

  it('整份里就没有某一节（网站回滚到不认识它的版本，库里却留着它的指纹）：照样用上，那一节留空', () => {
    const { verifications: _gone, ...parts } = clone(DATA);
    const old = response({ parts });
    expect(mergeResponse(null, old)?.data.verifications).toEqual([]);
    // 手上有它的旧内容：服务器现在不给了，不接着显示
    const had = merge(null, response({ revision: 2 }));
    expect(had.data.verifications.length).toBeGreaterThan(0);
    const now = mergeResponse(had, { ...old, revision: 4, hashes: { ...old.hashes, verifications: '别的' } }, true)!;
    expect([now.data.verifications, now.data.tasks]).toEqual([[], had.data.tasks]);
    // 没拿到的那一节不记指纹：换回认得它的版本以后对不上，会重新取整份，不会一直空着
    const poll = { ...old, revision: 4, hashes: { ...old.hashes, verifications: '别的' } };
    expect(mergeResponse(now, { ...poll, parts: {} })).toBeNull();
    expect(mergeResponse(now, { ...poll, parts: clone(DATA) }, true)!.data.verifications).toEqual(DATA.verifications);
  });

  it('没带的节和手上的对不上：不合并，要重新取整份', () => {
    const a = merge(null, response());
    const other = response({ revision: 3, parts: {} });
    other.hashes.tasks = '别的内容';
    expect(mergeResponse(a, other)).toBeNull();
    expect(mergeResponse(null, response({ parts: {} }))).toBeNull();
    // 因为对不上才重新取的整份：已读、未读照服务器的，哪怕比手上的旧
    const marked = applyRead(a, { revision: 9, at: '2026-01-15T02:03:00.000Z' });
    expect(mergeResponse(marked, response({ revision: 9 }), true)).toMatchObject({ read: { revision: 2 }, unread: { tasks: ['blog-toc'] } });
    // 带上了那一节就接得上
    expect(mergeResponse(a, { ...other, parts: { tasks: [] } })!.data.tasks).toEqual([]);
  });

  it('已读只增不减：带着旧游标晚到的响应不会让看过的又变成没看过', () => {
    const marked = applyRead(merge(null, response()), { revision: 3, at: '2026-01-15T02:03:00.000Z' });
    expect(marked.unread).toEqual({});
    const late = merge(marked, response({ parts: {} }));
    expect(late.read!.revision).toBe(3);
    expect(late.unread).toEqual({});
  });

  it('标已读期间又来了新的：没看过的先留着，等下一次取数', () => {
    const s = merge(null, response({ revision: 4 }));
    expect(applyRead(s, { revision: 3, at: '2026-01-15T02:03:00.000Z' }).unread).toEqual({ tasks: ['blog-toc'] });
  });
});

describe('since、退避、服务器时间', () => {
  it('手上没有数据、或还没有快照（revision 0）时取整份，否则带 since', () => {
    expect(sinceQuery(null)).toBe('');
    expect(sinceQuery(merge(null, response({ revision: 0, parts: {}, hashes: {} })))).toBe('');
    expect(sinceQuery(merge(null, response({ revision: 7 })))).toBe('?since=7');
  });

  it('正常 20 秒一次；失败从 5 秒起翻倍，最长 1 分钟', () => {
    expect([0, 1, 2, 3, 4, 5, 20].map(nextDelay)).toEqual([POLL_MS, 5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  });

  it('现在 = 收到时服务器的时间 + 本机走过的时间，设备的钟差多少都不影响；本机的钟往回拨时不倒退', () => {
    const clock = { serverNow: Date.parse('2026-01-15T02:03:00Z'), receivedAt: 1_000 };
    expect(serverTime(clock, 61_000).toISOString()).toBe('2026-01-15T02:04:00.000Z');
    expect(serverTime(clock, 0).toISOString()).toBe('2026-01-15T02:03:00.000Z');
  });
});

describe('什么时候取、结果用不用', () => {
  interface Call {
    query: string;
    ok: (res: DashboardResponse) => Promise<void>;
    fail: (err: unknown) => Promise<void>;
  }
  let calls: Call[];
  let feed: Feed;
  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    feed = createFeed({
      load: (query) =>
        new Promise((resolve, reject) => {
          calls.push({
            query,
            ok: (res) => (resolve(res), settle().then(() => {})),
            fail: (err) => (reject(err), settle().then(() => {})),
          });
        }),
      markRead: async (revision) => ({ read: { revision, at: '2026-01-15T02:04:00.000Z' } }),
      now: () => Date.now(),
    });
    feed.start(true);
  });
  afterEach(() => {
    feed.stop();
    vi.useRealTimers();
  });

  it('首次取整份，之后每 20 秒带 since 取一次；同一时间只有一个请求', async () => {
    expect(calls.map((c) => c.query)).toEqual(['']);
    await calls[0]!.ok(response());
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.query)).toEqual(['', '?since=3']);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(calls).toHaveLength(2);
  });

  it('取回来什么都没变：不通知页面，界面不重画；核对时间变了才通知', async () => {
    await calls[0]!.ok(response());
    const heard = vi.fn();
    feed.subscribe(heard);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await calls[1]!.ok(response({ parts: {}, serverNow: '2026-01-15T02:03:20.000Z' }));
    expect(heard).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await calls[2]!.ok(response({ parts: {}, checkedAt: '2026-01-15T02:03:30.000Z' }));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('页面看不见时停，看得见了接着走', async () => {
    await calls[0]!.ok(response());
    feed.setVisible(false);
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(calls).toHaveLength(1);
    feed.setVisible(true);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(calls).toHaveLength(2);
  });

  it('正在取的时候又要求取：不并发，等这一次回来再取一次', async () => {
    feed.refresh();
    feed.refresh();
    expect(calls).toHaveLength(1);
    await calls[0]!.ok(response());
    expect(calls).toHaveLength(2);
    await calls[1]!.ok(response({ parts: {} }));
    expect(calls).toHaveLength(2);
  });

  it('15 秒没回来算超时：旧内容留着、报错、5 秒后自动重试；重试成功后报错消失', async () => {
    await calls[0]!.ok(response());
    const before = feed.view().state;
    await vi.advanceTimersByTimeAsync(POLL_MS + TIMEOUT_MS);
    expect(feed.view().error).toBeInstanceOf(TimeoutError);
    expect(feed.view().state).toBe(before);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(3);
    await calls[2]!.ok(response({ revision: 4, parts: {} }));
    expect(feed.view().error).toBeNull();
    // 超时的那一次这时才回来：已经有更新的结果，丢掉
    await calls[1]!.ok(response({ revision: 9 }));
    expect(feed.view().state!.revision).toBe(4);
  });

  it('请求乱序：先发的带回新内容，后发的带回旧的增量，不会把页面变空，马上不带 since 重新取整份', async () => {
    await calls[0]!.ok(response({ revision: 5 }));
    await vi.advanceTimersByTimeAsync(POLL_MS + TIMEOUT_MS + 5_000);
    expect(calls.map((c) => c.query)).toEqual(['', '?since=5', '?since=5']);
    const tasks = clone(DATA.tasks).slice(1);
    await calls[1]!.ok(response({ revision: 6, parts: { tasks } }));
    // 这一次是在第 6 次变化之前处理的：说自己是第 5 次、什么都没变
    await calls[2]!.ok(response({ revision: 5, parts: {} }));
    expect(feed.view().state!.data.tasks).toEqual(tasks);
    expect(calls).toHaveLength(4);
    expect(calls[3]!.query).toBe('');
    await calls[3]!.ok(response({ revision: 6, parts: { ...clone(DATA), tasks }, read: { revision: 1, at: '2026-01-14T00:00:00.000Z' } }));
    expect(feed.view().state!.read!.revision).toBe(1);
    expect(feed.view().state).toMatchObject({ revision: 6, data: { tasks } });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(calls[4]!.query).toBe('?since=6');
  });

  it('迟到的一次对不上、要重取整份时，已经发出去的那次增量还是增量：没带的节不会被清空', async () => {
    await calls[0]!.ok(response({ revision: 5 }));
    await vi.advanceTimersByTimeAsync(POLL_MS + TIMEOUT_MS + 5_000);
    // 甲超时、乙已经发出；甲迟到，而且和手上的对不上
    await calls[1]!.ok(response({ revision: 6, parts: {}, hashes: { ...response().hashes, tasks: '别的' } }));
    // 乙没带效果验证（它没变）
    const { verifications: _same, ...parts } = clone(DATA);
    await calls[2]!.ok(response({ revision: 6, parts }));
    expect(feed.view().state!.data.verifications).toEqual(DATA.verifications);
  });

  it('网站回滚到不认识某一节的版本：不会没有间隔地反复取整份，内容照常显示', async () => {
    const { verifications: _gone, ...parts } = clone(DATA);
    await calls[0]!.ok(response({ parts }));
    expect(feed.view().state!.data.tasks).toEqual(DATA.tasks);
    for (let i = 1; i < calls.length; i++) await calls[i]!.ok(response({ parts: calls[i]!.query === '' ? parts : {} }));
    expect(calls.length).toBeLessThanOrEqual(2);
  });

  it('超时之后才回来、这期间没有更新的结果：照样用上', async () => {
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(feed.view().state).toBeNull();
    await calls[0]!.ok(response());
    expect(feed.view()).toMatchObject({ error: null, state: { revision: 3 } });
  });

  it('接连失败时间隔越来越长；「现在重试」立即取', async () => {
    await calls[0]!.fail(new ApiRequestError(500, null, '服务器出错'));
    await vi.advanceTimersByTimeAsync(5_000);
    await calls[1]!.fail(new ApiRequestError(500, null, '服务器出错'));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toHaveLength(2);
    feed.refresh();
    expect(calls).toHaveLength(3);
  });

  it('还没有工作台：不算失败，照常 20 秒看一次，发来了就出现', async () => {
    await calls[0]!.fail(new ApiRequestError(404, { error: { code: 'dashboard_not_found', message: '没有' } } as never, ''));
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await calls[1]!.ok(response());
    expect(feed.view()).toMatchObject({ error: null, state: { revision: 3 } });
  });

  it('标已读带的是页面上正显示的 revision，成功后马上没有未读，再取一次核对', async () => {
    await calls[0]!.ok(response());
    await feed.markRead();
    expect(feed.view().state).toMatchObject({ read: { revision: 3 }, unread: {} });
    expect(calls).toHaveLength(2);
  });

  it('离开页面后不再取，也不用晚到的结果', async () => {
    feed.stop();
    await calls[0]!.ok(response());
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(calls).toHaveLength(1);
    expect(feed.view().state).toBeNull();
  });
});
