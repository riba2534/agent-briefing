/**
 * GET …/review?wait= 的长轮询：订阅 AppEvents 的批阅变化，带每个 key 的并发上限，
 * 超时、客户端断开时都清理监听。
 */
import type { AppEvents } from '../context';

export const MAX_WAIT_SECONDS = 50;
export const MAX_WAITS_PER_KEY = 5;

export class ReviewWaiters {
  private readonly active = new Map<string, number>();

  constructor(
    private readonly events: AppEvents,
    readonly maxPerKey = MAX_WAITS_PER_KEY,
  ) {}

  /** 占一个等待名额；已满返回 false。 */
  tryAcquire(keyId: string): boolean {
    const n = this.active.get(keyId) ?? 0;
    if (n >= this.maxPerKey) return false;
    this.active.set(keyId, n + 1);
    return true;
  }

  release(keyId: string): void {
    const n = (this.active.get(keyId) ?? 0) - 1;
    if (n > 0) this.active.set(keyId, n);
    else this.active.delete(keyId);
  }

  /** 正在等待的请求数（测试用）。 */
  activeCount(keyId: string): number {
    return this.active.get(keyId) ?? 0;
  }

  /**
   * 等到 check() 返回非 null、超时或 signal 中止。每次页面的批阅变化时调用一次 check。
   * 超时或中止返回 null。check 抛错时 Promise 失败。
   */
  wait<T>(opts: { pageId: string; timeoutMs: number; signal?: AbortSignal; check: () => T | null }): Promise<T | null> {
    return new Promise<T | null>((resolve, reject) => {
      let settled = false;
      let off: () => void = () => {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        settled = true;
        off();
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
      };
      const finish = (value: T | null) => {
        if (settled) return;
        cleanup();
        resolve(value);
      };
      const onAbort = () => finish(null);
      if (opts.signal?.aborted) {
        resolve(null);
        return;
      }
      off = this.events.onReviewChanged(opts.pageId, () => {
        if (settled) return;
        try {
          const value = opts.check();
          if (value !== null) finish(value);
        } catch (err) {
          cleanup();
          reject(err);
        }
      });
      timer = setTimeout(() => finish(null), opts.timeoutMs);
      opts.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
