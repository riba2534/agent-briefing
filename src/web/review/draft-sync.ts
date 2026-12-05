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

/**
 * error：没存上（网络错误、5xx、限速），正在退避重试；rejected：服务端明确拒绝（4xx），不会自动重试，
 * 内容还在本机，下一次修改时再发。
 */
export type DraftSaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error' | 'rejected';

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

interface SaveResult {
  seq: number;
  review: ReviewDTO;
  job: Pending;
}

function serverTime(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? -Infinity : t;
}

/**
 * 每次发送带递增序号。离开页面时可能有两个请求同时在途（旧的 A 和用 keepalive 立刻发出的 B），
 * 服务端处理顺序也可能和发送顺序不同，所以：
 * - 某次发送失败时，只有它是最新的一次发送（之后没有更新的发送，不论在途还是已成功）才放回队列重试；
 * - 成功的结果先记下，等在途请求全部结束后再结算：服务端 updatedAt 最晚的那次（服务端最后写入的内容）
 *   正好是最新的一次发送，才回调 onSaved（本机据此标为已同步）；否则服务端被旧内容覆盖了，把最新内容再发一次。
 */
export class DraftSyncer {
  private deps: DraftSyncDeps;
  private pending: Pending | null = null;
  /** 在途的请求，键是发送序号。 */
  private running = new Map<number, Promise<void>>();
  /** 最近一次发送的序号和内容。 */
  private lastSeq = 0;
  private lastJob: Pending | null = null;
  /** 最近一次发送被服务端明确拒绝（4xx）：结算时不再自动重发它。 */
  private lastRejected = false;
  /** 还没结算的成功结果。 */
  private results: SaveResult[] = [];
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

  /**
   * 立刻发出还没保存的内容（提交前、组件卸载时），并等在途的请求结束。
   * 最多两轮：第二轮处理结算时发现服务端被旧内容覆盖而补发的那次，不会在断网时反复空转。
   */
  async flush(): Promise<void> {
    for (let round = 0; round < 2 && !this.stopped; round++) {
      if (this.pending) await this.send(false);
      else if (this.running.size > 0) await this.waitRunning();
      else return;
    }
  }

  /**
   * 离开页面时调用（pagehide、visibilitychange → hidden）：不等在途请求，立刻用 keepalive 发出，
   * 页面随后被卸载时浏览器也会把请求发完。之前在途的请求即使失败也不再重试（它的内容已经过时）。
   */
  flushOnLeave(): void {
    if (this.pending) void this.send(true);
  }

  /**
   * 恢复联网时调用：有没保存的内容就马上发出（有请求在途时等它结束），不等退避计时（断网时退避可能已经涨到 30 秒），
   * 退避从头算。没有待发内容时什么都不做。
   */
  retryNow(): void {
    if (this.stopped || !this.pending) return;
    this.retryDelay = 0;
    void this.send(false);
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

  private async waitRunning(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running.values());
  }

  private async send(leaving: boolean): Promise<void> {
    this.clearTimers();
    if (!leaving) await this.waitRunning();
    const job = this.pending;
    if (!job || this.stopped) return;
    this.pending = null;
    const seq = ++this.lastSeq;
    this.lastJob = job;
    this.lastRejected = false;
    this.deps.onStatus('saving');
    const keepalive = leaving && fitsKeepalive(job.body);
    const run = this.deps
      .save(job.body, { keepalive })
      .then(
        (review) => {
          this.results.push({ seq, review, job });
        },
        (err: unknown) => this.onFailure(seq, job, err),
      )
      .finally(() => {
        this.running.delete(seq);
        this.settle();
      });
    this.running.set(seq, run);
    await run;
  }

  private onFailure(seq: number, job: Pending, err: unknown): void {
    if (this.stopped) return;
    const status = errorStatus(err);
    const isLatest = seq === this.lastSeq;
    if (status !== null && status >= 400 && status < 500 && status !== 429) {
      // 服务端明确拒绝：不重试，等下一次修改再发。内容仍在本机缓存里。
      if (isLatest) {
        this.lastRejected = true;
        this.deps.onStatus('rejected');
      }
      this.deps.onRejected(err);
      return;
    }
    // 之后已经有更新的发送：这次的内容过时了，放弃重试。
    if (!isLatest) return;
    // 网络错误、5xx、限速：保留内容（已有更新的待发内容时发那份），退避重试。
    if (!this.pending) this.pending = job;
    this.retryDelay = Math.min(30_000, this.retryDelay ? this.retryDelay * 2 : 5_000);
    this.deps.onStatus('error');
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.send(false), this.retryDelay);
  }

  /** 在途请求全部结束后结算成功的结果。 */
  private settle(): void {
    if (this.stopped || this.running.size > 0 || this.results.length === 0) return;
    const results = this.results;
    this.results = [];
    // 服务端最后写入的是 updatedAt 最晚的那次（同一毫秒时取序号大的）。
    const last = results.reduce((a, b) => {
      const ta = serverTime(a.review.updatedAt);
      const tb = serverTime(b.review.updatedAt);
      return tb > ta || (tb === ta && b.seq > a.seq) ? b : a;
    });
    if (last.seq === this.lastSeq) {
      this.retryDelay = 0;
      this.deps.onSaved(last.review, last.job.savedAt);
      this.deps.onStatus(this.pending ? 'pending' : 'saved');
      return;
    }
    // 服务端最后写入的是较旧的内容：把最新的内容再发一次（已有更新的待发内容时由它的计时器发出）。
    if (this.lastRejected || !this.lastJob) return;
    if (!this.pending) {
      this.pending = this.lastJob;
      void this.send(false);
    }
  }
}
