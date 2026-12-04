import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewDTO, SaveDraftRequest } from '../../shared/web-api';
import { ApiRequestError } from '../api';
import { DRAFT_DEBOUNCE_MS, DraftSyncer, fitsKeepalive, KEEPALIVE_MAX_BYTES } from './draft-sync';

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

function setup() {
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
    onStatus: () => {},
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
