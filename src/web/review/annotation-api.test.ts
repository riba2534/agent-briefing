/**
 * 改、删、标为已解决批注的请求都带上页面所在的版本（pageVersion）：页面停在旧版本时服务端回 version_conflict。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { annotationApi } from './annotations';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 记下发出去的请求，回 200 和 body。 */
function captureFetch(body: unknown): { url: string; method: string; json: unknown }[] {
  const sent: { url: string; method: string; json: unknown }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, method: init.method ?? 'GET', json: init.body ? JSON.parse(init.body as string) : null });
    return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify(body) } as unknown as Response;
  });
  return sent;
}

describe('批注请求带上 pageVersion', () => {
  it('改：请求体里有 kind、body 和 pageVersion', async () => {
    const sent = captureFetch({ annotation: { id: 'an_1' } });
    await annotationApi.update('an_1', 2, 'question', '多久能做完？');
    expect(sent).toEqual([{ url: '/api/web/annotations/an_1', method: 'PATCH', json: { kind: 'question', body: '多久能做完？', pageVersion: 2 } }]);
  });

  it('删：没有请求体，pageVersion 在查询参数里', async () => {
    const sent = captureFetch({ ok: true });
    await annotationApi.remove('an_1', 3);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: '/api/web/annotations/an_1?pageVersion=3', method: 'DELETE' });
  });

  it('标为已解决 / 取消：请求体里有 resolved 和 pageVersion', async () => {
    const sent = captureFetch({ annotation: { id: 'an_1' } });
    await annotationApi.resolve('an_1', 4, true);
    await annotationApi.resolve('an_1', 4, false);
    expect(sent).toEqual([
      { url: '/api/web/annotations/an_1/resolve', method: 'POST', json: { resolved: true, pageVersion: 4 } },
      { url: '/api/web/annotations/an_1/resolve', method: 'POST', json: { resolved: false, pageVersion: 4 } },
    ]);
  });

  it('批注 id 编码后放进地址', async () => {
    const sent = captureFetch({ ok: true });
    await annotationApi.remove('an/1?x', 1);
    expect(sent[0]!.url).toBe('/api/web/annotations/an%2F1%3Fx?pageVersion=1');
  });
});
