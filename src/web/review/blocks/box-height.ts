/**
 * 盒子报来的高度怎么用、拿到新地址时换不换（Box.tsx）。盒子里的内容不可信：消息只认来自那个 iframe 窗口、源是 "null"（sandbox 的不透明源）的；
 * 高度夹在上下限之间；改得太勤会让整页跟着反复重排，所以 150 毫秒内最多改一次，短时间里来回跳得太频繁就停止跟随、固定在当前高度。
 * 纯函数和可注入时钟，测试里不用浏览器。
 */
import { BOX_AUTO_HEIGHT_MAX } from '../../../shared/briefing/box';
import { readBoxMessage } from '../../../shared/box';

/** 自动高度的下限：内容是空的也留一条，占位和失败提示放得下。 */
export const BOX_AUTO_HEIGHT_MIN = 32;
/** 两次改高度之间至少隔多久。期间收到的只留最后一个，到点再改。 */
export const HEIGHT_THROTTLE_MS = 150;
/** 这段时间里来回变（上一次变高、这一次变矮，或者反过来）超过 JITTER_MAX_REVERSALS 次，就停止跟随。 */
export const JITTER_WINDOW_MS = 3000;
export const JITTER_MAX_REVERSALS = 6;

/**
 * message 事件是不是这个盒子发来的高度消息：来源是 win（这个 iframe 的窗口）、源是 "null"。
 * 是的话返回高度（「加载到了」是 null），不是返回 undefined。
 */
export function boxMessageHeight(e: Pick<MessageEvent, 'source' | 'origin' | 'data'>, win: unknown): number | null | undefined {
  if (!win || e.source !== win || e.origin !== 'null') return undefined;
  return readBoxMessage(e.data);
}

export interface FollowerClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface HeightFollower {
  /** 盒子报了一个高度。 */
  report(height: number): void;
  /** 是不是已经因为来回跳停止跟随了。 */
  readonly locked: boolean;
  dispose(): void;
}

/** apply：真正改高度；onLock：停止跟随的那一刻调用一次；max：高度上限，工作台的自定义视图整页显示，放得比盒子高。 */
export function createHeightFollower(apply: (height: number) => void, clock: FollowerClock, onLock?: () => void, max = BOX_AUTO_HEIGHT_MAX): HeightFollower {
  let last: number | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;
  let direction = 0;
  const reversals: number[] = [];
  let pending: number | null = null;
  let timer: unknown;
  let locked = false;

  function commit(height: number): void {
    if (locked || height === last) return;
    const now = clock.now();
    if (last !== null) {
      const d = Math.sign(height - last);
      if (direction !== 0 && d !== direction) {
        reversals.push(now);
        while (reversals.length > 0 && reversals[0]! <= now - JITTER_WINDOW_MS) reversals.shift();
        if (reversals.length > JITTER_MAX_REVERSALS) {
          locked = true;
          onLock?.();
          return;
        }
      }
      direction = d;
    }
    last = height;
    lastAt = now;
    apply(height);
  }

  return {
    report(raw) {
      if (locked) return;
      const height = Math.min(max, Math.max(BOX_AUTO_HEIGHT_MIN, Math.ceil(raw)));
      const wait = lastAt + HEIGHT_THROTTLE_MS - clock.now();
      if (wait <= 0 && timer === undefined) {
        commit(height);
        return;
      }
      pending = height;
      if (timer !== undefined) return;
      timer = clock.setTimeout(() => {
        timer = undefined;
        const next = pending;
        pending = null;
        if (next !== null) commit(next);
      }, Math.max(0, wait));
    },
    get locked() {
      return locked;
    },
    dispose() {
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * 页面详情给了这个盒子一个新地址（新令牌）时要不要换：还没加载出来（没收到过盒子的消息）、地址确实变了才换。
 * 已经加载出来的不换：换了就要重新加载一遍，盒子里的状态也没了。
 */
export function followsNewUrl(loaded: boolean, src: string, latest: string): boolean {
  return !loaded && latest !== src;
}

/** 「重新加载」怎么做：当前最新的地址和失败的那个不一样，就直接用它（latest）；一样才去重新取页面详情（renew）。 */
export function retryPlan(failedSrc: string, latest: string): 'latest' | 'renew' {
  return latest !== failedSrc ? 'latest' : 'renew';
}

/** BoxScope 重新取到的地址表，以及取回来那一刻页面详情给的地址表（from）。 */
export interface RenewedUrls {
  from: Readonly<Record<string, string>> | null;
  urls: Record<string, string>;
}

/** BoxScope 往下传哪张地址表：页面详情之后又换过（from 对不上）就用页面详情的，否则用重新取到的（更新）。 */
export function scopeUrls(given: Record<string, string> | null, renewed: RenewedUrls | null): Record<string, string> | null {
  return renewed && renewed.from === given ? renewed.urls : given;
}

/**
 * 「重新加载」重取页面详情回来以后，这个盒子要用哪个地址重载；返回 null 表示不用再动（这期间它已经换过地址，正在加载那个）。
 * failed：点重新加载时失败的那个地址；current：现在正在用的地址；next：重新取到的这个盒子的地址（取不到为 null）。
 */
export function reloadAfterRenew(failed: string, current: string, next: string | null): string | null {
  if (current !== failed) return null;
  return next ?? failed;
}
