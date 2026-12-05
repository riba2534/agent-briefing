import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { isOnline, resetNetworkForTest } from './ui/network';
import { performLogout } from './session';

afterEach(() => {
  vi.unstubAllGlobals();
  resetNetworkForTest(true);
});

/** 一个响应：状态码 status，读响应体时返回 body，或者抛出 bodyError。 */
function fakeResponse(status: number, body: string | null, bodyError?: Error): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: () => (bodyError ? Promise.reject(bodyError) : Promise.resolve(body ?? '')),
  } as unknown as Response;
}

describe('api() 的在线状态', () => {
  it('响应体读完才算连上了', async () => {
    resetNetworkForTest(false);
    vi.stubGlobal('fetch', async () => fakeResponse(200, '{"ok":true}'));
    await expect(api('GET', '/api/web/session')).resolves.toEqual({ ok: true });
    expect(isOnline()).toBe(true);
  });

  it('拿到响应头后读响应体断网：按网络失败处理，记为离线', async () => {
    resetNetworkForTest(true);
    vi.stubGlobal('fetch', async () => fakeResponse(200, null, new TypeError('network error')));
    await expect(api('GET', '/api/web/spaces')).rejects.toBeInstanceOf(TypeError);
    expect(isOnline()).toBe(false);
  });

  it('服务器返回 HTTP 错误不算离线', async () => {
    resetNetworkForTest(false);
    vi.stubGlobal('fetch', async () => fakeResponse(502, ''));
    await expect(api('GET', '/api/web/spaces')).rejects.toMatchObject({ status: 502 });
    expect(isOnline()).toBe(true);
  });
});

describe('performLogout', () => {
  it('退出请求没连上服务器：不清本机，把网络错误抛给调用方', async () => {
    const clear = vi.fn();
    await expect(performLogout(() => Promise.reject(new TypeError('Failed to fetch')), clear)).rejects.toBeInstanceOf(TypeError);
    expect(clear).not.toHaveBeenCalled();
  });

  it('服务器回了 HTTP 错误（会话已失效等）：照旧在本机退出', async () => {
    const { ApiRequestError } = await import('./api');
    const clear = vi.fn();
    await expect(
      performLogout(() => Promise.reject(new ApiRequestError(401, { error: { code: 'not_logged_in', message: '请先登录' } } as never, 'x')), clear),
    ).resolves.toBeUndefined();
    expect(clear).toHaveBeenCalledOnce();
  });

  it('退出成功：清本机', async () => {
    const clear = vi.fn();
    await performLogout(() => Promise.resolve({}), clear);
    expect(clear).toHaveBeenCalledOnce();
  });
});
