import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { PageListItemDTO, PageListResponse, SpaceDTO } from '../../shared/web-api';

vi.mock('../session', () => ({ useSession: () => ({ user: null, adminPending: 0 }) }));

const { NextPendingView, findNextPending, earliestPending } = await import('./NextPendingPage');
const { ApiRequestError } = await import('../api');

function page(id: string, publishedAt: string): PageListItemDTO {
  return {
    id,
    slug: null,
    title: `页面 ${id}`,
    summary: '',
    status: 'pending',
    version: 1,
    folderId: null,
    path: '/',
    requiredCount: 0,
    keyName: null,
    // 更新时间和发布时间无关（取走、移动、归档会改它），队列只看 publishedAt
    updatedAt: '2026-12-06T00:00:00.000Z',
    publishedAt,
  };
}

/** 一个空间的待处理列表：和接口一样按发布时间从早到晚、同一时间按 id 排。 */
function list(...items: PageListItemDTO[]): PageListResponse {
  const at = (p: PageListItemDTO) => p.publishedAt!;
  const sorted = [...items].sort((a, b) => (at(a) === at(b) ? (a.id < b.id ? -1 : 1) : at(a) < at(b) ? -1 : 1));
  return { items: sorted, counts: { all: items.length, pending: items.length, reviewed: 0, collected: 0, archived: 0 } };
}

function space(id: string, pending: number): SpaceDTO {
  return {
    id,
    name: `空间 ${id}`,
    description: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    counts: { pages: pending, pending, reviewed: 0, archived: 0, folders: 0, keys: 1 },
  };
}

describe('earliestPending', () => {
  it('取所有空间里最早来的一份（队首）', () => {
    const a = list(page('pg_a1', '2026-12-04T10:00:00.000Z'), page('pg_a2', '2026-12-02T10:00:00.000Z'));
    const b = list(page('pg_b1', '2026-12-03T08:00:00.000Z'));
    expect(earliestPending([a, b])?.id).toBe('pg_a2');
    expect(earliestPending([b, a])?.id).toBe('pg_a2');
  });
  it('发布时间相同按 id 排（和「待处理」列表一致）', () => {
    const t = '2026-12-04T10:00:00.000Z';
    expect(earliestPending([list(page('pg_b', t)), list(page('pg_c', t)), list(page('pg_a', t))])?.id).toBe('pg_a');
  });
  it('旧服务端没有 publishedAt：用更新时间', () => {
    const old = (id: string, updatedAt: string): PageListItemDTO => ({ ...page(id, ''), publishedAt: undefined, updatedAt });
    const lists = [{ ...list(), items: [old('pg_x', '2026-12-05T00:00:00.000Z')] }, { ...list(), items: [old('pg_y', '2026-12-04T00:00:00.000Z')] }];
    expect(earliestPending(lists)?.id).toBe('pg_y');
  });
  it('都批完了返回 null', () => {
    expect(earliestPending([])).toBeNull();
    expect(earliestPending([list()])).toBeNull();
  });
});

describe('findNextPending', () => {
  it('只拉有待批阅的空间的待批阅列表', async () => {
    const lists: Record<string, PageListResponse> = {
      '/api/web/spaces/sp_1/pages?status=pending': list(page('pg_1', '2026-12-03T00:00:00.000Z')),
      '/api/web/spaces/sp_3/pages?status=pending': list(page('pg_3', '2026-12-04T00:00:00.000Z')),
    };
    const get = vi.fn(async (path: string) => {
      if (path === '/api/web/spaces') return { items: [space('sp_1', 1), space('sp_2', 0), space('sp_3', 1)] };
      const l = lists[path];
      if (!l) throw new Error(`没想到会请求 ${path}`);
      return l;
    });
    const next = await findNextPending(get as never);
    expect(next?.id).toBe('pg_1');
    expect(get.mock.calls.map((c) => c[0])).toEqual([
      '/api/web/spaces',
      '/api/web/spaces/sp_1/pages?status=pending',
      '/api/web/spaces/sp_3/pages?status=pending',
    ]);
  });
  it('汇报也在队列里：最早来的是汇报就打开汇报', async () => {
    const report = { ...page('pg_r', '2026-12-03T00:00:00.000Z'), type: 'report' as const };
    const get = vi.fn(async (path: string) => {
      if (path === '/api/web/spaces') return { items: [{ ...space('sp_1', 2), counts: { ...space('sp_1', 2).counts, pendingReports: 1 } }] };
      return list(page('pg_p', '2026-12-04T00:00:00.000Z'), report);
    });
    expect((await findNextPending(get as never))?.id).toBe('pg_r');
  });
  it('没有空间有待批阅时不再请求列表', async () => {
    const get = vi.fn(async () => ({ items: [space('sp_1', 0)] }));
    await expect(findNextPending(get as never)).resolves.toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('出错时抛给页面处理', async () => {
    const get = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(findNextPending(get as never)).rejects.toThrow(TypeError);
  });
});

describe('NextPendingView', () => {
  const render = (outcome: Parameters<typeof NextPendingView>[0]['outcome']) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <NextPendingView outcome={outcome} onRetry={() => {}} />
      </MemoryRouter>,
    );
  it('都处理完了：一句话（方案和汇报都通顺）和回到空间列表', () => {
    const html = render({ kind: 'none' });
    expect(html).toContain('都处理完了');
    expect(html).toContain('所有空间里都没有待批阅的方案或待阅的汇报。');
    expect(html).toContain('href="/"');
    expect(html).toContain('回到空间列表');
    expect(html).not.toContain('重试');
  });
  it('出错：说明原因，可以重试，也能回到空间列表', () => {
    const html = render({ kind: 'error', error: new ApiRequestError(500, null, '请求失败（HTTP 500）') });
    expect(html).toContain('没能找到下一份待处理');
    expect(html).toContain('请求失败（HTTP 500）');
    expect(html).toContain('重试');
    expect(html).toContain('href="/"');
  });
});
