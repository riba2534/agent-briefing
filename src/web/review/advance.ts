/**
 * 批完一份自动进入下一份（不含 React）：
 * - 待批阅队列的加载（页头的上一份、下一份和提交后找下一份共用）；
 * - 提交成功后找同一空间里下一份能打开的待批阅：先取回它的详情，确认还在等批阅再切过去，
 *   打不开的（已删除、没有权限、已归档、已被批阅）跳过，重新拉一次队列再找；
 * - 进入下一份后那条提示的计时：悬停、聚焦、页面在后台时暂停。
 */
import type { PageType, Verdict } from '../../shared/briefing/types';
import type { PageDetailResponse, PageListResponse, SpaceDTO } from '../../shared/web-api';
import { errorStatus } from '../api';
import { pageListPath } from '../pages/lib/space-view';
import { autoNext, buildQueue, otherPendingSpaces, type QueueAnchor, type ReviewQueue } from './navigation';
import type { ReportFeedback } from './report';

export type Get = <T>(path: string) => Promise<T>;

export interface OtherSpace {
  id: string;
  name: string;
  pending: number;
}

export interface QueueData {
  queue: ReviewQueue;
  /** 当前空间没有下一份时，别的空间里待批阅的；不需要查时为空数组。 */
  others: OtherSpace[];
}

/** 刚提交的那一份：进入下一份后的提示里显示它的标题和结论，「返回查看」回到它。 */
export interface SubmittedPage {
  id: string;
  title: string;
  verdict: Verdict;
  /** 提交的那一版是汇报时为 report（提示写「已阅「标题」」）；方案不传。 */
  type?: PageType;
  /** 汇报随「已阅」交出去的批注和总评。 */
  feedback?: ReportFeedback;
  /** 按题提交（先交了已答的几题）：这次交了几题、还剩几题没定。这时 verdict 不显示，提示写「已交「标题」里的 N 题，还剩 M 题」。 */
  handed?: { count: number; left: number };
}

/** 列表里去掉 skip 里的页面（数量跟着减），按剩下的算队列。 */
function withoutPages(list: PageListResponse, skip: ReadonlySet<string>): PageListResponse {
  if (skip.size === 0) return list;
  const items = list.items.filter((p) => !skip.has(p.id));
  return { ...list, items, counts: { ...list.counts, pending: list.counts.pending - (list.items.length - items.length) } };
}

/** 加载当前页所在空间的待批阅队列；当前空间没有下一份时再查别的空间（查不到就当没有）。 */
export async function loadQueue(get: Get, spaceId: string, anchor: QueueAnchor, skip: ReadonlySet<string> = new Set()): Promise<QueueData> {
  const list = await get<PageListResponse>(pageListPath(spaceId, { kind: 'all' }, 'pending'));
  const queue = buildQueue(withoutPages(list, skip), anchor);
  let others: OtherSpace[] = [];
  if (!autoNext(queue)) {
    const spaces = await get<{ items: SpaceDTO[] }>('/api/web/spaces').catch(() => null);
    others = spaces ? otherPendingSpaces(spaces.items, spaceId) : [];
  }
  return { queue, others };
}

export type AdvanceResult =
  /** 下一份能打开，详情已经取回（交给批阅页直接显示，不再请求一次）。 */
  | { kind: 'next'; detail: PageDetailResponse }
  /** 留在本页：这个空间批完了，或者下一份没取到（断网、服务出错）。data 为 null 表示队列也没拿到。 */
  | { kind: 'stay'; data: QueueData | null };

/** 连着跳过几份打不开的之后就不再找了，留在本页给「下一份」的入口。 */
export const MAX_SKIPPED = 5;

/**
 * 提交成功后找下一份：顺序和「下一份」一致（按提交前在待批阅列表里的位置往后找，到底了绕回第一份），
 * 跳过这一版交了一部分的页面（见 ReviewQueue.upNext），同一轮里不会马上又碰到它们。
 * 下一份 404（已删除或没有权限）、已经不是待批阅（已归档、已被批阅）、刚被交了一部分或者已经挪到别的空间：跳过，重新拉队列再找。
 * 断网、服务出错时不跳过（那一份可能还能打开），留在本页。
 */
export async function findNextReview(get: Get, spaceId: string, anchor: QueueAnchor): Promise<AdvanceResult> {
  const skipped = new Set<string>();
  for (;;) {
    let data: QueueData;
    try {
      data = await loadQueue(get, spaceId, anchor, skipped);
    } catch {
      return { kind: 'stay', data: null };
    }
    const next = autoNext(data.queue);
    if (!next || skipped.size >= MAX_SKIPPED) return { kind: 'stay', data };
    let detail: PageDetailResponse;
    try {
      detail = await get<PageDetailResponse>(`/api/web/pages/${encodeURIComponent(next.id)}`);
    } catch (err) {
      if (errorStatus(err) !== 404) return { kind: 'stay', data };
      skipped.add(next.id);
      continue;
    }
    const partial = (detail.page.handover?.batches ?? 0) > 0;
    if (detail.page.status === 'pending' && !partial && detail.version.isCurrent && detail.page.space.id === spaceId) return { kind: 'next', detail };
    skipped.add(next.id);
  }
}

/** 等 promise 最多 ms 毫秒，超时返回 null（之后它再完成也不管）。 */
export function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

export type PauseReason = 'hover' | 'focus' | 'hidden';

export interface PausableTimer {
  pause(reason: PauseReason): void;
  resume(reason: PauseReason): void;
  cancel(): void;
}

/** 到时间调用 onExpire 的计时器；有任何一个暂停原因时停表，原因都没了再接着走剩下的时间。 */
export function pausableTimer(ms: number, onExpire: () => void, now: () => number = Date.now): PausableTimer {
  const reasons = new Set<PauseReason>();
  let left = ms;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const run = () => {
    if (done || timer !== undefined || reasons.size > 0) return;
    startedAt = now();
    timer = setTimeout(() => {
      timer = undefined;
      done = true;
      onExpire();
    }, Math.max(0, left));
  };
  const stop = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    left -= now() - startedAt;
  };
  run();
  return {
    pause(reason) {
      reasons.add(reason);
      stop();
    },
    resume(reason) {
      reasons.delete(reason);
      run();
    },
    cancel() {
      done = true;
      stop();
    },
  };
}
