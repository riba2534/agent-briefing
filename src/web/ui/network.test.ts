import { afterEach, describe, expect, it, vi } from 'vitest';
import { isNetworkError, isOnline, reportNetworkFailure, reportNetworkSuccess, resetNetworkForTest, subscribeNetwork } from './network';

afterEach(() => resetNetworkForTest(true));

describe('网络状态', () => {
  it('请求在网络层失败时记为离线，之后拿到任何 HTTP 响应就恢复', () => {
    resetNetworkForTest(true);
    const seen: boolean[] = [];
    subscribeNetwork(() => seen.push(isOnline()));
    reportNetworkFailure();
    expect(isOnline()).toBe(false);
    reportNetworkFailure();
    reportNetworkSuccess();
    expect(isOnline()).toBe(true);
    // 状态没变时不通知
    expect(seen).toEqual([false, true]);
  });

  it('取消订阅后不再通知', () => {
    resetNetworkForTest(true);
    const fn = vi.fn();
    const off = subscribeNetwork(fn);
    off();
    reportNetworkFailure();
    expect(fn).not.toHaveBeenCalled();
  });

  it('只有 fetch 抛出的 TypeError 算网络错误', () => {
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkError(new Error('HTTP 502'))).toBe(false);
    expect(isNetworkError(null)).toBe(false);
  });
});
