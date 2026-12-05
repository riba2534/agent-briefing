import { describe, expect, it, vi } from 'vitest';
import { VISIBLE_THROTTLE_MS, badgeAllowed, createBadgeSync, pendingTotal, type BadgeDeps } from './badge';

const UA = {
  windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  chromeOS: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
};

describe('badgeAllowed', () => {
  const env = (userAgent: string, over: { hasBadgeApi?: boolean; standalone?: boolean } = {}) => ({
    userAgent,
    hasBadgeApi: true,
    standalone: true,
    ...over,
  });
  it('Windows、ChromeOS 上安装后的应用：显示', () => {
    expect(badgeAllowed(env(UA.windowsChrome))).toBe(true);
    expect(badgeAllowed(env(UA.chromeOS))).toBe(true);
  });
  it('要通知权限的平台不做：iOS、iPadOS（含桌面版 UA）、macOS 的 Safari 和 Chrome', () => {
    for (const ua of [UA.iphone, UA.ipad, UA.macSafari, UA.macChrome]) expect(badgeAllowed(env(ua))).toBe(false);
  });
  it('安卓不支持', () => {
    expect(badgeAllowed(env(UA.android))).toBe(false);
  });
  it('没有接口、或不在独立窗口里：不做', () => {
    expect(badgeAllowed(env(UA.windowsChrome, { hasBadgeApi: false }))).toBe(false);
    expect(badgeAllowed(env(UA.windowsChrome, { standalone: false }))).toBe(false);
  });
});

describe('pendingTotal', () => {
  it('各空间待批阅数之和', () => {
    expect(pendingTotal([{ counts: { pending: 2 } }, { counts: { pending: 0 } }, { counts: { pending: 5 } }] as never)).toBe(7);
    expect(pendingTotal([])).toBe(0);
  });
});

const spaces = (...pending: number[]) => pending.map((n) => ({ counts: { pending: n } })) as never;

function setup(over: Partial<BadgeDeps> = {}) {
  let now = 1_000_000;
  const deps = {
    enabled: vi.fn(() => true),
    fetchSpaces: vi.fn(async () => spaces(1, 2)),
    setBadge: vi.fn(async () => {}),
    clearBadge: vi.fn(async () => {}),
    now: () => now,
    ...over,
  };
  return { deps, sync: createBadgeSync(deps), advance: (ms: number) => void (now += ms) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('createBadgeSync', () => {
  it('刷新：拉空间列表，显示待批阅总数', async () => {
    const { deps, sync } = setup();
    await sync.refresh();
    expect(deps.fetchSpaces).toHaveBeenCalledTimes(1);
    expect(deps.setBadge).toHaveBeenCalledWith(3);
    expect(deps.clearBadge).not.toHaveBeenCalled();
  });

  it('没有待批阅、或未登录时清掉', async () => {
    const zero = setup({ fetchSpaces: vi.fn(async () => spaces(0, 0)) });
    await zero.sync.refresh();
    expect(zero.deps.clearBadge).toHaveBeenCalledTimes(1);
    expect(zero.deps.setBadge).not.toHaveBeenCalled();

    const loggedOut = setup({ fetchSpaces: vi.fn(async () => null) });
    await loggedOut.sync.refresh();
    expect(loggedOut.deps.clearBadge).toHaveBeenCalledTimes(1);
  });

  it('网络不通时角标保持原样，不抛错', async () => {
    const { deps, sync } = setup({ fetchSpaces: vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))) });
    await expect(sync.refresh()).resolves.toBeUndefined();
    expect(deps.setBadge).not.toHaveBeenCalled();
    expect(deps.clearBadge).not.toHaveBeenCalled();
  });

  it('系统拒绝设置角标时不抛错', async () => {
    const { sync } = setup({ setBadge: vi.fn(async () => Promise.reject(new Error('NotAllowedError'))) });
    await expect(sync.refresh()).resolves.toBeUndefined();
    await flush();
  });

  it('当前不能显示（例如不在独立窗口）时什么都不做', async () => {
    const { deps, sync } = setup({ enabled: vi.fn(() => false) });
    await sync.refresh();
    sync.report(spaces(4));
    sync.onVisible();
    expect(deps.fetchSpaces).not.toHaveBeenCalled();
    expect(deps.setBadge).not.toHaveBeenCalled();
    expect(deps.clearBadge).not.toHaveBeenCalled();
  });

  it('空间列表页给的数据直接用，不再请求', () => {
    const { deps, sync } = setup();
    sync.report(spaces(4, 1));
    expect(deps.setBadge).toHaveBeenCalledWith(5);
    expect(deps.fetchSpaces).not.toHaveBeenCalled();
    sync.report(spaces(0));
    expect(deps.clearBadge).toHaveBeenCalledTimes(1);
  });

  it('回到前台：距上次刷新不到一分钟不请求', async () => {
    const { deps, sync, advance } = setup();
    await sync.refresh();
    advance(VISIBLE_THROTTLE_MS - 1);
    sync.onVisible();
    expect(deps.fetchSpaces).toHaveBeenCalledTimes(1);
    advance(1);
    sync.onVisible();
    await flush();
    expect(deps.fetchSpaces).toHaveBeenCalledTimes(2);
  });

  it('空间列表页刚报告过，回到前台也不马上请求', () => {
    const { deps, sync, advance } = setup();
    sync.report(spaces(1));
    advance(1000);
    sync.onVisible();
    expect(deps.fetchSpaces).not.toHaveBeenCalled();
  });

  it('正在拉时又要刷新（例如刚提交了批阅）：这次结束后再拉一次，用最新的数', async () => {
    let resolveFirst: (v: never) => void = () => {};
    const fetchSpaces = vi
      .fn<BadgeDeps['fetchSpaces']>()
      .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
      .mockImplementation(async () => spaces(1));
    const { deps, sync } = setup({ fetchSpaces });
    const first = sync.refresh();
    void sync.refresh();
    void sync.refresh();
    expect(fetchSpaces).toHaveBeenCalledTimes(1);
    resolveFirst(spaces(2, 2));
    await first;
    await flush();
    expect(fetchSpaces).toHaveBeenCalledTimes(2);
    expect(deps.setBadge).toHaveBeenNthCalledWith(1, 4);
    expect(deps.setBadge).toHaveBeenLastCalledWith(1);
  });
});
