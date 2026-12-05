import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewDTO, SaveDraftRequest } from '../../shared/web-api';
import { ApiRequestError } from '../api';
import { DRAFT_DEBOUNCE_MS, DraftSyncer, fitsKeepalive, KEEPALIVE_MAX_BYTES, type DraftSaveStatus } from './draft-sync';

const review = (updatedAt: string): ReviewDTO => ({
  id: 'rv_1',
  version: 1,
  state: 'draft',
  verdict: null,
  comment: '',
  answers: {},
  updatedAt,
  submittedAt: null,
  collectedAt: null,
  collectedByKeyName: null,
});

const body = (comment: string): SaveDraftRequest => ({ version: 1, answers: {}, comment });

interface Call {
  body: SaveDraftRequest;
  keepalive: boolean;
  resolve: (r: ReviewDTO) => void;
  reject: (e: unknown) => void;
}

function setup(onStatus: (status: DraftSaveStatus) => void = () => {}) {
  const calls: Call[] = [];
  const saved: string[] = [];
  const rejected: unknown[] = [];
  const syncer = new DraftSyncer({
    save: (b, { keepalive }) =>
      new Promise<ReviewDTO>((resolve, reject) => {
        calls.push({ body: b, keepalive, resolve, reject });
      }),
    onSaved: (_r, savedAt) => saved.push(savedAt),
    onRejected: (e) => rejected.push(e),
    onStatus,
  });
  syncer.start();
  return { syncer, calls, saved, rejected };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('DraftSyncer', () => {
  it('修改后防抖发出，普通请求不带 keepalive', async () => {
    const { syncer, calls, saved } = setup();
    syncer.schedule(body('a'), 'S1');
    syncer.schedule(body('ab'), 'S2');
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ body: body('ab'), keepalive: false });
    calls[0]!.resolve(review('2026-12-04T10:00:00Z'));
    await vi.runAllTimersAsync();
    expect(saved).toEqual(['S2']);
  });

  it('离开页面时立刻用 keepalive 发出，即使还有请求在途', async () => {
    const { syncer, calls } = setup();
    syncer.schedule(body('first'), 'S1');
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    expect(calls).toHaveLength(1); // first 在途、未返回
    syncer.schedule(body('second'), 'S2');
    syncer.flushOnLeave();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ body: body('second'), keepalive: true });
    // 防抖计时器已取消，不会再发一次
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS * 2);
    expect(calls).toHaveLength(2);
  });

  it('旧请求 A 在途时切到后台发出 B：A 之后网络失败不再重试，服务端不会被 A 覆盖，B 成功后才标已同步', async () => {
    const { syncer, calls, saved } = setup();
    syncer.schedule(body('A'), 't1');
    void syncer.flush();
    await vi.advanceTimersByTimeAsync(0);
    syncer.schedule(body('B'), 't2');
    syncer.flushOnLeave();
    expect(calls.map((c) => [c.body.comment, c.keepalive])).toEqual([
      ['A', false],
      ['B', true],
    ]);
    calls[1]!.resolve(review('2026-01-01T00:00:02Z'));
    await vi.advanceTimersByTimeAsync(0);
    // A 还在途：服务端可能在 B 之后才处理 A，先不结算
    expect(saved).toEqual([]);
    calls[0]!.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual(['t2']);
    await syncer.flush();
    await vi.advanceTimersByTimeAsync(60_000);
    // 没有把过时的 A 放回队列重发
    expect(calls.map((c) => c.body.comment)).toEqual(['A', 'B']);
  });

  it('服务端后处理了旧请求 A（updatedAt 更晚）：不标已同步，把最新内容 B 再发一次', async () => {
    const { syncer, calls, saved } = setup();
    syncer.schedule(body('A'), 't1');
    void syncer.flush();
    await vi.advanceTimersByTimeAsync(0);
    syncer.schedule(body('B'), 't2');
    syncer.flushOnLeave();
    calls[1]!.resolve(review('2026-01-01T00:00:02Z'));
    calls[0]!.resolve(review('2026-01-01T00:00:03Z'));
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual([]);
    expect(calls).toHaveLength(3);
    expect(calls[2]).toMatchObject({ body: body('B'), keepalive: false });
    calls[2]!.resolve(review('2026-01-01T00:00:04Z'));
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual(['t2']);
  });

  it('乱序到达的旧请求成功不会回调 onSaved（不会把本机标成已同步）', async () => {
    const { syncer, calls, saved } = setup();
    syncer.schedule(body('A'), 't1');
    void syncer.flush();
    await vi.advanceTimersByTimeAsync(0);
    syncer.schedule(body('B'), 't2');
    syncer.flushOnLeave();
    calls[1]!.reject(new TypeError('Failed to fetch')); // 最新的 B 失败：放回队列重试
    calls[0]!.resolve(review('2026-01-01T00:00:01Z')); // 旧的 A 成功
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.body).toEqual(body('B'));
    calls[2]!.resolve(review('2026-01-01T00:00:06Z'));
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual(['t2']);
  });

  it('没有未保存的内容时离开页面不发请求', () => {
    const { syncer, calls } = setup();
    syncer.flushOnLeave();
    expect(calls).toHaveLength(0);
  });

  it('请求体超过 keepalive 上限时退回普通请求', () => {
    const { syncer, calls } = setup();
    const big = body('字'.repeat(KEEPALIVE_MAX_BYTES / 3 + 10));
    expect(fitsKeepalive(big)).toBe(false);
    expect(fitsKeepalive(body('a'))).toBe(true);
    syncer.schedule(big, 'S1');
    syncer.flushOnLeave();
    expect(calls[0]).toMatchObject({ keepalive: false });
  });

  it('flush 等在途请求结束后再发，同一时间只有一个请求', async () => {
    const { syncer, calls } = setup();
    syncer.schedule(body('a'), 'S1');
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    syncer.schedule(body('b'), 'S2');
    const done = syncer.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve(review('2026-12-04T10:00:00Z'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ body: body('b'), keepalive: false });
    calls[1]!.resolve(review('2026-12-04T10:00:01Z'));
    await done;
  });

  it('服务端拒绝（4xx）不重试；网络错误退避重试', async () => {
    const { syncer, calls, rejected } = setup();
    syncer.schedule(body('a'), 'S1');
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    calls[0]!.reject(new ApiRequestError(409, null, 'conflict'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rejected).toHaveLength(1);
    expect(calls).toHaveLength(1);

    syncer.schedule(body('b'), 'S2');
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    calls[1]!.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.body).toEqual(body('b'));
  });

  it('状态：服务端拒绝（4xx）是 rejected（不会自动重试）；网络错误是 error（退避重试）；再改一处会重新保存', async () => {
    const statuses: DraftSaveStatus[] = [];
    const { syncer, calls } = setup((s) => statuses.push(s));
    syncer.schedule(body('a'), 'S1');
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    calls[0]!.reject(new ApiRequestError(422, null, 'invalid'));
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toBe('rejected');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
    syncer.schedule(body('ab'), 'S2');
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    expect(calls).toHaveLength(2);
    calls[1]!.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toBe('error');
  });

  it('断网时退避重试；恢复联网时 retryNow 立刻重发，不等退避计时，退避从头算', async () => {
    const statuses: DraftSaveStatus[] = [];
    const { syncer, calls, saved } = setup((s) => statuses.push(s));
    syncer.schedule(body('offline'), 'S1');
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    calls[0]!.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(5_000);
    calls[1]!.reject(new TypeError('Failed to fetch'));
    // 第二次失败后要等 10 秒才重试
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    expect(statuses.at(-1)).toBe('error');
    syncer.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(3);
    expect(calls[2]).toMatchObject({ body: body('offline'), keepalive: false });
    calls[2]!.reject(new TypeError('Failed to fetch'));
    // 退避从头算：5 秒后就重试
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(4);
    calls[3]!.resolve(review('2026-12-04T10:00:00Z'));
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual(['S1']);
    expect(statuses.at(-1)).toBe('saved');
  });

  it('retryNow：没有待发内容时不发请求；有请求在途时等它结束再发', async () => {
    const { syncer, calls } = setup();
    syncer.retryNow();
    expect(calls).toHaveLength(0);
    syncer.schedule(body('a'), 'S1');
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    syncer.schedule(body('b'), 'S2');
    syncer.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve(review('2026-12-04T10:00:00Z'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).toEqual(body('b'));
  });

  it('stop 之后不再发；旧代次的 stop 不影响新的挂载', async () => {
    const { syncer, calls } = setup();
    const g1 = 1;
    const g2 = syncer.start();
    syncer.stop(g1);
    syncer.schedule(body('a'), 'S1');
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
    syncer.stop(g2);
    syncer.schedule(body('b'), 'S2');
    syncer.flushOnLeave();
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
  });
});
