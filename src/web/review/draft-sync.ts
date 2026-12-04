/**
 * 草稿的防抖保存（不依赖 React，方便测试）：每次修改先由调用方写 localStorage，再调用 schedule()；
 * 同一时间只有一个请求在途，在途期间的新修改等它结束后再发。
 * 离开页面（pagehide、切到后台）时用 keepalive 立刻发出，浏览器卸载页面时也不会取消这个请求。
 */
import type { ReviewDTO, SaveDraftRequest } from '../../shared/web-api';
import { errorStatus } from '../api';

/** 修改后多久把草稿发到服务端。 */
export const DRAFT_DEBOUNCE_MS = 800;

/** keepalive 请求体的上限是 64 KiB（浏览器按页面累计），留些余量；超过时退回普通请求。 */
export const KEEPALIVE_MAX_BYTES = 60 * 1024;

export type DraftSaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

export interface DraftSyncDeps {
  /** 发出 PUT review/draft。keepalive 为 true 时请求在页面卸载后继续。 */
  save: (body: SaveDraftRequest, options: { keepalive: boolean }) => Promise<ReviewDTO>;
  onSaved: (review: ReviewDTO, savedAt: string) => void;
  /** 服务端拒绝（4xx，429 除外）时调用；网络错误、5xx、429 会自动退避重试，不调用。 */
  onRejected: (err: unknown) => void;
  onStatus: (status: DraftSaveStatus) => void;
}

interface Pending {
  body: SaveDraftRequest;
  /** 对应本机缓存的 savedAt，保存成功后据此判断本机缓存是否已同步。 */
  savedAt: string;
}

export function fitsKeepalive(body: unknown): boolean {
  return new TextEncoder().encode(JSON.stringify(body)).byteLength <= KEEPALIVE_MAX_BYTES;
}

export class DraftSyncer {
  private deps: DraftSyncDeps;
  private pending: Pending | null = null;
  private inflight: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDelay = 0;
  private stopped = false;
  private generation = 0;

  constructor(deps: DraftSyncDeps) {
    this.deps = deps;
  }

  setDeps(deps: DraftSyncDeps): void {
    this.deps = deps;
  }

  /** 组件挂载时调用；返回代次，卸载时传给 stop()，StrictMode 的二次挂载不会被旧的卸载停掉。 */
  start(): number {
    this.stopped = false;
    return ++this.generation;
  }

  /** 停止：之后不再发请求、不再回调。传了代次时只在代次没变时停。 */
  stop(generation?: number): void {
    if (generation !== undefined && generation !== this.generation) return;
    this.stopped = true;
    this.clearTimers();
  }

  /** 记下最新内容，防抖后发出。 */
  schedule(body: SaveDraftRequest, savedAt: string): void {
    if (this.stopped) return;
    this.pending = { body, savedAt };
    this.deps.onStatus('pending');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.send(false), DRAFT_DEBOUNCE_MS);
  }

  /** 立刻发出还没保存的内容（提交前、组件卸载时），并等在途的请求结束。 */
  async flush(): Promise<void> {
    if (this.pending) await this.send(false);
    else while (this.inflight) await this.inflight;
  }

  /**
   * 离开页面时调用（pagehide、visibilitychange → hidden）：不等在途请求，立刻用 keepalive 发出，
   * 页面随后被卸载时浏览器也会把请求发完。
   */
  flushOnLeave(): void {
    if (this.pending) void this.send(true);
  }

  /** 丢弃还没发出的内容（提交成功后、发现版本冲突后）。 */
  cancel(): void {
    this.clearTimers();
    this.pending = null;
    this.deps.onStatus('idle');
  }

  private clearTimers(): void {
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
  }

  private async send(leaving: boolean): Promise<void> {
    this.clearTimers();
    if (!leaving) while (this.inflight) await this.inflight;
    const job = this.pending;
    if (!job || this.stopped) return;
    this.pending = null;
    this.deps.onStatus('saving');
    const keepalive = leaving && fitsKeepalive(job.body);
    const run = (async () => {
      try {
        const review = await this.deps.save(job.body, { keepalive });
        this.retryDelay = 0;
        if (this.stopped) return;
        this.deps.onSaved(review, job.savedAt);
        this.deps.onStatus(this.pending ? 'pending' : 'saved');
      } catch (err) {
        if (this.stopped) return;
        const status = errorStatus(err);
        if (status !== null && status >= 400 && status < 500 && status !== 429) {
          // 服务端明确拒绝：不重试，等下一次修改再发。内容仍在本机缓存里。
          this.deps.onStatus('error');
          this.deps.onRejected(err);
          return;
        }
        // 网络错误、5xx、限速：保留内容，退避重试。
        if (!this.pending) this.pending = job;
        this.retryDelay = Math.min(30_000, this.retryDelay ? this.retryDelay * 2 : 5_000);
        this.deps.onStatus('error');
        this.retryTimer = setTimeout(() => void this.send(false), this.retryDelay);
      }
    })();
    this.inflight = run;
    try {
      await run;
    } finally {
      if (this.inflight === run) this.inflight = null;
    }
  }
}
