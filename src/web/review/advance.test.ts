import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageDetailResponse, PageListItemDTO, PageListResponse, PageStatusDTO, SpaceDTO } from '../../shared/web-api';
import { ApiRequestError } from '../api';
import { findNextReview, loadQueue, MAX_SKIPPED, pausableTimer, within, type Get } from './advance';

function item(id: string, publishedAt: string): PageListItemDTO {
  return { id, slug: null, title: `页面 ${id}`, summary: '', status: 'pending', version: 1, folderId: null, path: '/', requiredCount: 0, keyName: null, updatedAt: '2026-12-05T00:00:00.000Z', publishedAt };
}

function space(id: string, name: string, pending: number): SpaceDTO {
  return { id, name, description: '', createdAt: '', updatedAt: '', counts: { pages: pending, pending, reviewed: 0, archived: 0, folders: 0, keys: 0 } };
}

function detail(id: string, status: PageStatusDTO, spaceId = 'sp_1'): PageDetailResponse {
  return {
    page: {
      ...item(id, '2026-12-04T00:00:00.000Z'),
      status,
      space: { id: spaceId, name: '个人基础设施' },
      breadcrumbs: [],
      versions: [],
      currentVersion: 1,
    },
    version: { version: 1, source: '', keyName: null, createdAt: '', isCurrent: true },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
  };
}

type Detail = PageStatusDTO | 'missing' | 'offline' | 'error' | 'moved';

/**
 * 假的网页接口：空间 sp_1 的待处理列表（按发布时间从早到晚，和接口一样）、空间列表、页面详情。
 * pending 是可变的：测试里可以模拟「拉完列表后那一份被别人批了」。
 */
function fakeServer(opts: { pending: PageListItemDTO[]; details?: Record<string, Detail>; spaces?: SpaceDTO[]; listFails?: boolean }) {
  const calls: string[] = [];
  const get: Get = async <T,>(path: string): Promise<T> => {
    calls.push(path);
    if (path === '/api/web/spaces/sp_1/pages?status=pending') {
      if (opts.listFails) throw new TypeError('Failed to fetch');
      const list: PageListResponse = { items: opts.pending, counts: { all: opts.pending.length, pending: opts.pending.length, reviewed: 0, collected: 0, archived: 0 } };
      return list as T;
    }
    if (path === '/api/web/spaces') return { items: opts.spaces ?? [] } as T;
    const m = /^\/api\/web\/pages\/([^/?]+)$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]!);
      const d = opts.details?.[id] ?? 'pending';
      if (d === 'missing') {
        const e = { code: 'not_found', message: '页面不存在' };
        throw new ApiRequestError(404, { error: e, errors: [e] }, '页面不存在');
      }
      if (d === 'offline') throw new TypeError('Failed to fetch');
      if (d === 'error') throw new ApiRequestError(500, null, '服务器出错');
      if (d === 'moved') return detail(id, 'pending', 'sp_9') as T;
      return detail(id, d) as T;
    }
    throw new Error(`没有模拟的接口：${path}`);
  };
  return { get, calls };
}

// 和「待处理」列表一样按发布时间从早到晚：pg_1 最早来
const t = (h: number) => `2026-12-04T0${h}:00:00.000Z`;
const queue = [item('pg_1', t(1)), item('pg_2', t(2)), item('pg_3', t(3)), item('pg_4', t(4)), item('pg_5', t(5))];
/** 刚提交的 pg_2：排在 pg_1 和 pg_3 之间，提交后列表里已经没有它。 */
const submitted = { id: 'pg_2', arrivedAt: t(2) };
const after2 = queue.filter((p) => p.id !== 'pg_2');

describe('findNextReview：提交后找下一份能打开的待批阅', () => {
  it('顺序和「下一份」一致：按提交前的位置往后找；详情一并取回，打开时不用再请求', async () => {
    const { get, calls } = fakeServer({ pending: after2 });
    const r = await findNextReview(get, 'sp_1', submitted);
    expect(r.kind).toBe('next');
    expect(r.kind === 'next' && r.detail.page.id).toBe('pg_3');
    expect(calls).toEqual(['/api/web/spaces/sp_1/pages?status=pending', '/api/web/pages/pg_3']);
  });

  it('后面没有了就绕回队首（剩下的都还没批）', async () => {
    const { get } = fakeServer({ pending: [item('pg_1', t(1)), item('pg_3', t(3))] });
    const r = await findNextReview(get, 'sp_1', { id: 'pg_5', arrivedAt: t(5) });
    expect(r.kind === 'next' && r.detail.page.id).toBe('pg_1');
  });

  it('下一份打不开（已删除或没有权限、已归档、已被批阅、已被取走）：跳过，重新拉队列，去再下一份', async () => {
    const { get, calls } = fakeServer({ pending: after2, details: { pg_3: 'missing', pg_4: 'archived', pg_5: 'reviewed' } });
    const r = await findNextReview(get, 'sp_1', submitted);
    // pg_3、pg_4、pg_5 都打不开，绕回队首 pg_1
    expect(r.kind === 'next' && r.detail.page.id).toBe('pg_1');
    expect(calls.filter((c) => c.startsWith('/api/web/pages/'))).toEqual(['/api/web/pages/pg_3', '/api/web/pages/pg_4', '/api/web/pages/pg_5', '/api/web/pages/pg_1']);
    expect(calls.filter((c) => c.includes('status=pending'))).toHaveLength(4);
    const collected = fakeServer({ pending: after2, details: { pg_3: 'collected' } });
    const r2 = await findNextReview(collected.get, 'sp_1', submitted);
    expect(r2.kind === 'next' && r2.detail.page.id).toBe('pg_4');
    // 拉完列表后被挪到别的空间：不跨空间跳过去
    const moved = fakeServer({ pending: after2, details: { pg_3: 'moved' } });
    const r3 = await findNextReview(moved.get, 'sp_1', submitted);
    expect(r3.kind === 'next' && r3.detail.page.id).toBe('pg_4');
  });

  it('都打不开：留在本页，按「这个空间批完了」显示，带上别的空间的待批阅', async () => {
    const { get } = fakeServer({
      pending: [item('pg_3', t(3))],
      details: { pg_3: 'archived' },
      spaces: [space('sp_1', '个人基础设施', 1), space('sp_2', '运维', 3)],
    });
    const r = await findNextReview(get, 'sp_1', submitted);
    expect(r).toEqual({ kind: 'stay', data: { queue: { total: 0, position: null, prev: null, next: null }, others: [{ id: 'sp_2', name: '运维', pending: 3 }] } });
  });

  it('这个空间没有下一份：留在本页（不自动去别的空间）', async () => {
    const { get, calls } = fakeServer({ pending: [], spaces: [space('sp_2', '运维', 2)] });
    const r = await findNextReview(get, 'sp_1', submitted);
    expect(r).toEqual({ kind: 'stay', data: { queue: { total: 0, position: null, prev: null, next: null }, others: [{ id: 'sp_2', name: '运维', pending: 2 }] } });
    expect(calls.some((c) => c.startsWith('/api/web/pages/'))).toBe(false);
  });

  it('下一份断网或服务出错：不跳过（它可能还能打开），留在本页给「下一份」的入口', async () => {
    for (const d of ['offline', 'error'] as const) {
      const { get } = fakeServer({ pending: after2, details: { pg_3: d } });
      const r = await findNextReview(get, 'sp_1', submitted);
      expect(r).toEqual({ kind: 'stay', data: { queue: { total: 4, position: null, prev: null, next: { id: 'pg_3', title: '页面 pg_3' } }, others: [] } });
    }
  });

  it('队列都没拉到：留在本页，data 为 null（由页面照原来的方式重新加载）', async () => {
    const { get } = fakeServer({ pending: after2, listFails: true });
    expect(await findNextReview(get, 'sp_1', submitted)).toEqual({ kind: 'stay', data: null });
  });

  it(`连着跳过 ${MAX_SKIPPED} 份之后不再找`, async () => {
    const many = Array.from({ length: 9 }, (_, i) => item(`pg_${i}`, `2026-12-04T00:00:0${i}.000Z`));
    const details = Object.fromEntries(many.map((p) => [p.id, 'archived' as const]));
    const { get, calls } = fakeServer({ pending: many, details });
    const r = await findNextReview(get, 'sp_1', { id: 'pg_x', arrivedAt: '2026-12-03T23:59:59.000Z' });
    expect(r.kind).toBe('stay');
    expect(calls.filter((c) => c.startsWith('/api/web/pages/'))).toHaveLength(MAX_SKIPPED);
  });
});

describe('loadQueue', () => {
  it('跳过的页面不算在队列里（数量跟着减），下一份往后挪', async () => {
    const { get } = fakeServer({ pending: after2 });
    const data = await loadQueue(get, 'sp_1', submitted, new Set(['pg_3']));
    expect(data.queue).toEqual({ total: 3, position: null, prev: null, next: { id: 'pg_4', title: '页面 pg_4' } });
  });

  it('有下一份时不查别的空间', async () => {
    const { get, calls } = fakeServer({ pending: after2 });
    await loadQueue(get, 'sp_1', submitted);
    expect(calls).toEqual(['/api/web/spaces/sp_1/pages?status=pending']);
  });
});

describe('within', () => {
  afterEach(() => vi.useRealTimers());

  it('按时完成返回结果；超时或出错返回 null', async () => {
    vi.useFakeTimers();
    const fast = within(Promise.resolve(1), 4000);
    await expect(fast).resolves.toBe(1);
    const slow = within(new Promise<number>(() => {}), 4000);
    vi.advanceTimersByTime(4000);
    await expect(slow).resolves.toBeNull();
    await expect(within(Promise.reject(new Error('x')), 4000)).resolves.toBeNull();
  });
});

describe('pausableTimer：「上一份已提交」提示的停留时间', () => {
  afterEach(() => vi.useRealTimers());

  it('到时间调用一次；悬停、聚焦、页面在后台时停表，都恢复后接着走剩下的时间', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const timer = pausableTimer(10_000, onExpire);
    vi.advanceTimersByTime(6000);
    timer.pause('hover');
    timer.pause('hidden');
    vi.advanceTimersByTime(60_000);
    expect(onExpire).not.toHaveBeenCalled();
    timer.resume('hover');
    vi.advanceTimersByTime(60_000);
    expect(onExpire).not.toHaveBeenCalled();
    timer.resume('hidden');
    vi.advanceTimersByTime(3999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
    timer.pause('focus');
    timer.resume('focus');
    vi.advanceTimersByTime(20_000);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('取消后不再调用', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const timer = pausableTimer(10_000, onExpire);
    timer.cancel();
    timer.resume('hover');
    vi.advanceTimersByTime(20_000);
    expect(onExpire).not.toHaveBeenCalled();
  });
});

describe('review.css：「上一份已提交」的提示', () => {
  const css = readFileSync(fileURLToPath(new URL('../styles/review.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]*\.advanced[^{}]*)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel!.trim(), body: body! }));

  it('在正文流里：不用固定、粘性、绝对定位，不会像底部浮层那样盖住正文和选项', () => {
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) expect(r.body).not.toMatch(/position:\s*(fixed|sticky|absolute)/);
  });

  it('收起时高度、下边距都过渡到 0（下面还有别的提示条时也一样），移除那一刻不再跳', () => {
    const base = rules.find((r) => r.sel === '.review-page .advanced')!;
    expect(base.body).toContain('grid-template-rows:1fr');
    expect(base.body).toMatch(/transition:[^;]*grid-template-rows[^;]*margin-bottom/);
    expect(rules.find((r) => r.sel === '.review-page .advanced.leaving')!.body).toContain('grid-template-rows:0fr');
    const zero = rules.find((r) => r.sel.includes('.review-page .advanced.leaving:has(+ .r-banners:not(:empty))'))!;
    expect(zero.sel).toContain('.review-page .advanced.leaving,');
    expect(zero.body).toBe('margin-bottom:0');
  });
});
