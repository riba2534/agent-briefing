import { describe, expect, it } from 'vitest';
import { detailMatchesRoute, LatestOnly, loadLatest } from './refetch';

/** 手动决定什么时候返回的请求。 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('活页刷新的竞态保护', () => {
  it('两次刷新同时在途、先发的后到：只用最后发出的那次', async () => {
    const guard = new LatestOnly();
    const applied: string[] = [];
    const first = deferred<string>();
    const second = deferred<string>();
    const a = loadLatest(guard, () => first.promise, (v) => applied.push(v));
    const b = loadLatest(guard, () => second.promise, (v) => applied.push(v));
    second.resolve('新');
    await b;
    first.resolve('旧');
    await a;
    expect(applied).toEqual(['新']);
  });

  it('视图卸载后（切了版本、跳到别的页面）回来的响应丢掉；重新挂载后照常', async () => {
    const guard = new LatestOnly();
    const applied: string[] = [];
    const pending = deferred<string>();
    const p = loadLatest(guard, () => pending.promise, (v) => applied.push(v));
    guard.detach();
    pending.resolve('卸载后才回来');
    await p;
    expect(applied).toEqual([]);
    guard.attach();
    await loadLatest(guard, async () => '重新挂载后', (v) => applied.push(v));
    expect(applied).toEqual(['重新挂载后']);
  });

  it('取回的详情要是地址栏上的那一页、那一版', () => {
    const detail = (id: string, version: number, isCurrent: boolean) => ({
      page: { id } as never,
      version: { version, isCurrent, source: '', keyName: null, createdAt: '' },
    });
    expect(detailMatchesRoute(detail('pg_a', 3, true), { pageId: 'pg_a', v: null })).toBe(true);
    expect(detailMatchesRoute(detail('pg_a', 1, false), { pageId: 'pg_a', v: '1' })).toBe(true);
    // 刷新最新版的请求在途时机主切到了第 1 版
    expect(detailMatchesRoute(detail('pg_a', 3, true), { pageId: 'pg_a', v: '1' })).toBe(false);
    // 看第 1 版时刷新，回来之前机主点了「看最新版」
    expect(detailMatchesRoute(detail('pg_a', 1, false), { pageId: 'pg_a', v: null })).toBe(false);
    // 跳到了挂在这件事下的另一份方案
    expect(detailMatchesRoute(detail('pg_a', 3, true), { pageId: 'pg_plan', v: null })).toBe(false);
  });
});
