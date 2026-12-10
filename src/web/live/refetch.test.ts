import { describe, expect, it } from 'vitest';
import { detailMatchesRoute, LatestOnly, liveDetailPath, loadLatest } from './refetch';

/** 手动决定什么时候返回的请求。 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

  it('归档后的那次刷新先回来就用上；紧跟着发出的前台刷新失败了，归档后的状态留着', async () => {
    const guard = new LatestOnly();
    const applied: string[] = [];
    const afterArchive = deferred<string>();
    const foreground = deferred<string>();
    const a = loadLatest(guard, () => afterArchive.promise, (v) => applied.push(v));
    const b = loadLatest(guard, () => foreground.promise, (v) => applied.push(v));
    afterArchive.resolve('已归档');
    await a;
    foreground.reject(new Error('断网'));
    await expect(b).rejects.toThrow('断网');
    expect(applied).toEqual(['已归档']);
  });

  it('先发的先回来先用上，后发的成功回来再覆盖', async () => {
    const guard = new LatestOnly();
    const applied: string[] = [];
    const first = deferred<string>();
    const second = deferred<string>();
    const a = loadLatest(guard, () => first.promise, (v) => applied.push(v));
    const b = loadLatest(guard, () => second.promise, (v) => applied.push(v));
    first.resolve('归档后');
    await a;
    second.resolve('前台刷新');
    await b;
    expect(applied).toEqual(['归档后', '前台刷新']);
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

  it('用 ?v=2 打开时第 2 版恰好是最新，之后 Agent 发了第 3 版：刷新按地址栏取第 2 版，核对得上、照常用上', async () => {
    const v2 = { page: { id: 'pg_1' } as never, version: { version: 2, isCurrent: false, source: '', keyName: null, createdAt: '' } };
    const v3 = { page: { id: 'pg_1' } as never, version: { version: 3, isCurrent: true, source: '', keyName: null, createdAt: '' } };
    const route = { pageId: 'pg_1', v: '2' };
    const requested: string[] = [];
    const server = async (path: string) => {
      requested.push(path);
      return path.endsWith('?version=2') ? v2 : v3;
    };
    const guard = new LatestOnly();
    const applied: number[] = [];
    await loadLatest(guard, () => server(liveDetailPath(route.pageId, route.v)), (d) => {
      if (detailMatchesRoute(d, route)) applied.push(d.version.version);
    });
    expect(requested).toEqual(['/api/web/pages/pg_1?version=2']);
    expect(applied).toEqual([2]);
    // 地址栏不带 v 时取最新版
    expect(liveDetailPath('pg_1', null)).toBe('/api/web/pages/pg_1');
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
