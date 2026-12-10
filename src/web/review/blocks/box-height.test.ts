/**
 * 盒子报来的高度：只认来自那个 iframe 窗口、源是 "null" 的消息；夹在上下限之间；150 毫秒内最多改一次；
 * 来回跳得太频繁就停止跟随、固定在当前高度。
 */
import { describe, expect, it } from 'vitest';
import { BOX_AUTO_HEIGHT_MAX } from '../../../shared/briefing/box';
import {
  BOX_AUTO_HEIGHT_MIN,
  boxMessageHeight,
  createHeightFollower,
  followsNewUrl,
  HEIGHT_THROTTLE_MS,
  JITTER_MAX_REVERSALS,
  JITTER_WINDOW_MS,
  reloadAfterRenew,
  retryPlan,
  scopeUrls,
} from './box-height';

/** 手动推进的时钟。 */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      timers.set(++seq, { at: now + ms, fn });
      return seq;
    },
    clearTimeout: (h: unknown) => void timers.delete(h as number),
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

describe('boxMessageHeight', () => {
  const win = {};
  const msg = (data: unknown, extra: Partial<MessageEvent> = {}) => ({ source: win, origin: 'null', data, ...extra }) as MessageEvent;

  it('只认这个 iframe 的窗口、源是 "null"、类型对的消息', () => {
    expect(boxMessageHeight(msg({ type: 'ab-box', height: 240 }), win)).toBe(240);
    expect(boxMessageHeight(msg({ type: 'ab-box', height: null }), win)).toBeNull();
    // 别的窗口、源不是 "null"（本站自己、别的网站）、没有 iframe 窗口、类型不对、高度不合法
    expect(boxMessageHeight(msg({ type: 'ab-box', height: 240 }, { source: {} as Window }), win)).toBeUndefined();
    for (const origin of ['https://briefing.example.com', 'https://evil.example', '']) {
      expect(boxMessageHeight(msg({ type: 'ab-box', height: 240 }, { origin }), win), origin).toBeUndefined();
    }
    expect(boxMessageHeight(msg({ type: 'ab-box', height: 240 }), null)).toBeUndefined();
    expect(boxMessageHeight(msg({ type: 'other', height: 240 }), win)).toBeUndefined();
    for (const height of [-1, Number.NaN, Number.POSITIVE_INFINITY, '240']) expect(boxMessageHeight(msg({ type: 'ab-box', height }), win)).toBeUndefined();
  });
});

describe('createHeightFollower', () => {
  it('第一次立刻用；夹在上下限之间', () => {
    const clock = fakeClock();
    const applied: number[] = [];
    const f = createHeightFollower((h) => applied.push(h), clock);
    f.report(240.2);
    expect(applied).toEqual([241]);
    clock.advance(HEIGHT_THROTTLE_MS);
    f.report(5);
    clock.advance(HEIGHT_THROTTLE_MS);
    f.report(99_999);
    expect(applied).toEqual([241, BOX_AUTO_HEIGHT_MIN, BOX_AUTO_HEIGHT_MAX]);
  });

  it('150 毫秒内最多改一次：期间收到的只留最后一个，到点再改', () => {
    const clock = fakeClock();
    const applied: number[] = [];
    const f = createHeightFollower((h) => applied.push(h), clock);
    f.report(100);
    for (let h = 101; h <= 140; h++) f.report(h);
    expect(applied).toEqual([100]);
    clock.advance(HEIGHT_THROTTLE_MS - 1);
    expect(applied).toEqual([100]);
    clock.advance(1);
    expect(applied).toEqual([100, 140]);
    // 一秒里不停地报，最多改 1000 / 150 + 1 次
    for (let i = 0; i < 1000; i++) {
      f.report(200 + (i % 50));
      clock.advance(1);
    }
    expect(applied.length).toBeLessThanOrEqual(2 + Math.ceil(1000 / HEIGHT_THROTTLE_MS) + 1);
    expect(f.locked).toBe(false);
  });

  it('一路变高（内容在加载）不算来回跳，照常跟随', () => {
    const clock = fakeClock();
    const applied: number[] = [];
    const f = createHeightFollower((h) => applied.push(h), clock);
    for (let h = 100; h < 1100; h += 50) {
      f.report(h);
      clock.advance(HEIGHT_THROTTLE_MS);
    }
    expect(applied).toHaveLength(20);
    expect(f.locked).toBe(false);
  });

  it(`${JITTER_WINDOW_MS / 1000} 秒内来回跳超过 ${JITTER_MAX_REVERSALS} 次：停止跟随，固定在当前高度，之后报什么都不改`, () => {
    const clock = fakeClock();
    const applied: number[] = [];
    let lockedAt = 0;
    const f = createHeightFollower((h) => applied.push(h), clock, () => lockedAt++);
    // 盒子每 16 毫秒在最矮和最高之间来回报，报 3 秒
    for (let i = 0; clock.now() < 3000; i++) {
      f.report(i % 2 ? 1200 : 32);
      clock.advance(16);
    }
    expect(f.locked).toBe(true);
    expect(lockedAt).toBe(1);
    const frozen = applied.length;
    expect(frozen).toBe(JITTER_MAX_REVERSALS + 2);
    f.report(500);
    clock.advance(1000);
    expect(applied).toHaveLength(frozen);
  });

  it('来回变但隔得够久（每次超过窗口的一部分）不算抖动', () => {
    const clock = fakeClock();
    const applied: number[] = [];
    const f = createHeightFollower((h) => applied.push(h), clock);
    for (let i = 0; i < 20; i++) {
      f.report(i % 2 ? 400 : 300);
      clock.advance(JITTER_WINDOW_MS / JITTER_MAX_REVERSALS + 1);
    }
    expect(f.locked).toBe(false);
    expect(applied).toHaveLength(20);
  });

  it('dispose 之后挂着的那一次不再改', () => {
    const clock = fakeClock();
    const applied: number[] = [];
    const f = createHeightFollower((h) => applied.push(h), clock);
    f.report(100);
    f.report(200);
    f.dispose();
    clock.advance(1000);
    expect(applied).toEqual([100]);
  });
});

describe('新地址和重新加载', () => {
  it('还没加载出来、地址变了才换；已经加载出来的不换', () => {
    expect(followsNewUrl(false, '/api/box/old/b1', '/api/box/new/b1')).toBe(true);
    expect(followsNewUrl(false, '/api/box/same/b1', '/api/box/same/b1')).toBe(false);
    expect(followsNewUrl(true, '/api/box/old/b1', '/api/box/new/b1')).toBe(false);
  });

  it('重新加载：最新的地址和失败的不一样就直接用它，一样才去重新取页面详情', () => {
    expect(retryPlan('/api/box/old/b1', '/api/box/new/b1')).toBe('latest');
    expect(retryPlan('/api/box/same/b1', '/api/box/same/b1')).toBe('renew');
  });
});

describe('重新加载和回到前台刷新同时发生', () => {
  const U1 = '/api/box/token-1/b1';
  const U2 = '/api/box/token-2/b1';

  it('重新加载在途时页面详情换过一次（同一秒签发、地址没变），取回来的新地址照样用上，盒子不会一直停在「正在加载」', () => {
    const G1 = { b1: U1 };
    const G2 = { b1: U1 };
    const G3 = { b1: U2 };
    // 1. 页面拿到 G1，盒子用 U1 失败；点「重新加载」：最新的地址就是 U1，要重取页面详情
    expect(retryPlan(U1, scopeUrls(G1, null)!.b1!)).toBe('renew');
    // 2. 请求在途时回到前台刷新，页面详情换成新对象 G2（同一秒签发，b1 还是 U1）：盒子不动
    expect(followsNewUrl(false, U1, scopeUrls(G2, null)!.b1!)).toBe(false);
    // 3. 重取回来 G3：按取回那一刻的页面详情（G2）记下，往下传的就是 G3，盒子跟着换成 U2
    const renewed = { from: G2, urls: G3 };
    expect(scopeUrls(G2, renewed)).toBe(G3);
    expect(followsNewUrl(false, U1, scopeUrls(G2, renewed)!.b1!)).toBe(true);
    // 按发请求时的 G1 记会被丢掉，往下传的还是 G2（这就是以前卡住的原因）
    expect(scopeUrls(G2, { from: G1, urls: G3 })).toBe(G2);
    // 4. 重新加载的收尾：盒子已经换过地址就不再动；还停在失败的地址上就自己用新地址重载
    expect(reloadAfterRenew(U1, U2, U2)).toBeNull();
    expect(reloadAfterRenew(U1, U1, U2)).toBe(U2);
  });

  it('重取到的地址和失败的一样、或者没取到：按原地址再试一次，不停在「正在加载」', () => {
    expect(reloadAfterRenew(U1, U1, U1)).toBe(U1);
    expect(reloadAfterRenew(U1, U1, null)).toBe(U1);
  });
});
