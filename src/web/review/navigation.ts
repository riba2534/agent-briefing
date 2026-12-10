/**
 * 批阅时「做完一条去下一条」的纯函数：页面里题目之间（下一题、上一题），页面之间（待批阅队列里的上一份、下一份）。
 */
import { isDecisionAnswered } from '../../shared/briefing';
import type { Decision, ReviewAnswers } from '../../shared/briefing/types';
import { arrivedAt, type PageListItemDTO, type PageListResponse, type SpaceDTO } from '../../shared/web-api';

/* ---------------- 题目之间 ---------------- */

/**
 * 「下一题」（题目卡片上的按钮、提交栏的按钮、快捷键 J）要去的那道题：从 fromId 往后找还没答的题，
 * 先找必答题，必答都答了再找可不答的；往后找不到就从头绕回来，fromId 自己排在最后。
 * fromId 为 null（还没到过任何题）时从第一题找起。全部答完返回 null，表示该去提交了。settled 里的题（已经交给 Agent）算答了。
 * skip 里的题（正文里收起的细项，不展开就按推荐办）不去。
 */
export function nextUnanswered(
  decisions: Decision[],
  answers: ReviewAnswers,
  fromId: string | null,
  settled?: ReadonlySet<string>,
  skip?: ReadonlySet<string>,
): Decision | null {
  const n = decisions.length;
  const from = fromId === null ? -1 : decisions.findIndex((d) => d.id === fromId);
  // 从 from 的下一题开始绕一圈：from+1 … n-1, 0 … from
  const order = Array.from({ length: n }, (_, i) => decisions[(from + 1 + i + n) % n]!);
  // settled：已经交给 Agent 的题（按题提交），算答了
  const open = order.filter((d) => !isDecisionAnswered(d, answers[d.id]) && !settled?.has(d.id) && !skip?.has(d.id));
  return open.find((d) => d.required) ?? open[0] ?? null;
}

/** 「上一题」（快捷键 K）：文档顺序里的前一题，不管答没答，跳过 skip 里的（收起的细项）；前面没有了为 null。 */
export function previousDecision(decisions: Decision[], fromId: string, skip?: ReadonlySet<string>): Decision | null {
  for (let i = decisions.findIndex((d) => d.id === fromId) - 1; i >= 0; i--) {
    if (!skip?.has(decisions[i]!.id)) return decisions[i]!;
  }
  return null;
}

/** 最后一道题（焦点在提交栏时按 K 回到它），跳过 skip 里的；没有为 null。 */
export function lastDecision(decisions: Decision[], skip?: ReadonlySet<string>): Decision | null {
  for (let i = decisions.length - 1; i >= 0; i--) {
    if (!skip?.has(decisions[i]!.id)) return decisions[i]!;
  }
  return null;
}

/** 键盘事件的目标是不是正在打字的地方（文本框、下拉框、可编辑区域）；单选框、多选框、按钮不算。 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: unknown; type?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = typeof el.type === 'string' ? el.type.toLowerCase() : 'text';
  return !['radio', 'checkbox', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(type);
}

/* ---------------- 页面之间：待批阅队列 ---------------- */

export interface QueueEntry {
  id: string;
  title: string;
}

export interface ReviewQueue {
  /** 这个空间里待批阅的页面数（和「待批阅」列表上的数字一致）。 */
  total: number;
  /** 队列里有汇报（待阅）时为 true：界面上把「待批阅」叫成「待处理」。只有方案时不设。 */
  mixed?: true;
  /** 当前页是待批阅队列里的第几份（从 1 开始）；当前页不是待批阅时为 null。 */
  position: number | null;
  /** 队列里排在当前页前面的一份；当前页不是待批阅时为 null。 */
  prev: QueueEntry | null;
  /** 当前页是待批阅：排在它后面的一份，最后一份时为 null（不绕回）。不是待批阅：见 buildQueue。 */
  next: QueueEntry | null;
  /**
   * 提交后自动进入的下一份（批完后的「下一份」也是它）：和 next 一样往后找、到底了绕回队首，但跳过这一版交了一部分的页面
   * （按题提交过、还有题没定，见 PageListItemDTO.handover），也不算当前页：同一轮里不会马上又碰到它们。没有为 null。
   * 页头的上一份、下一份（next、prev）不跳过：从那里主动走到交了一部分的页面照样能打开。
   * 和 next 相同时不带（用 autoNext 取）。
   */
  upNext?: QueueEntry | null;
  /** 这一版交了一部分的页面（不含当前页），按队列顺序：批完了的那一屏给直接去看它们的入口。没有时不带。 */
  partial?: PartialEntry[];
}

/** 交了一部分的页面：标题和还剩几题没定。 */
export interface PartialEntry extends QueueEntry {
  left: number;
}

/** 这一版交了一部分（按题提交过、还有题没定）的页面。 */
export function isPartial(p: Pick<PageListItemDTO, 'handover'>): boolean {
  return (p.handover?.batches ?? 0) > 0;
}

/** 队列里的位置锚点：页面 id 和它来到队列的时间（「待处理」列表按这个时间从早到晚、同一时间再按 id 排，最早来的在前）。 */
export interface QueueAnchor {
  id: string;
  arrivedAt: string;
}

/** 列表项（或页面详情里的 page）在队列里的锚点。 */
export function queueAnchorOf(p: Pick<PageListItemDTO, 'id' | 'publishedAt' | 'updatedAt'>): QueueAnchor {
  return { id: p.id, arrivedAt: arrivedAt(p) };
}

/** a 在队列里是否排在锚点后面（来得更晚）。时间都是服务端生成的同一格式的 ISO 字符串，可以直接按字符串比较。 */
export function sortsAfter(a: { id: string; arrivedAt: string }, anchor: QueueAnchor): boolean {
  return a.arrivedAt > anchor.arrivedAt || (a.arrivedAt === anchor.arrivedAt && a.id > anchor.id);
}

/**
 * 按空间「待处理」列表（GET /api/web/spaces/:spaceId/pages?status=pending，最早来的在前）的顺序算当前页的前后。
 * - 当前页在列表里：前一份、后一份就是相邻的两项，不绕回。
 * - 当前页不在列表里（刚提交、已被取走、已归档）：按它来到队列的时间（anchor），取排在它后面的第一份；
 *   后面没有了就绕回列表第一份（队首，列表被截断时不绕回）。
 */
export function buildQueue(list: PageListResponse, anchor: QueueAnchor): ReviewQueue {
  const items = list.items;
  const entry = (i: number): QueueEntry | null => {
    const p = items[i];
    return p ? { id: p.id, title: p.title } : null;
  };
  const total = list.counts.pending;
  const mixed = (list.typeCounts?.report ?? 0) > 0 || items.some((p) => p.type === 'report') ? { mixed: true as const } : {};
  // 列表被截断（待批阅超过接口上限）时，后面可能还有没返回的，不绕回第一份
  const complete = items.length >= total;
  // 自动进入的下一份：不算当前页、跳过交了一部分的页面，从当前页来到队列的时间往后找，到底了绕回队首
  const fresh = items.filter((p) => p.id !== anchor.id && !isPartial(p));
  const freshAfter = fresh.find((p) => sortsAfter(queueAnchorOf(p), anchor)) ?? (complete ? fresh[0] : undefined);
  const upNext: QueueEntry | null = freshAfter ? { id: freshAfter.id, title: freshAfter.title } : null;
  const partial = items
    .filter((p) => p.id !== anchor.id && isPartial(p))
    .map((p) => ({ id: p.id, title: p.title, left: (p.handover?.total ?? 0) - (p.handover?.done ?? 0) }));
  // 和 next 一样、也没有交了一部分的页面时不带这两项（见 autoNext）
  const extra = (next: QueueEntry | null) => ({
    ...(upNext?.id !== next?.id ? { upNext } : {}),
    ...(partial.length > 0 ? { partial } : {}),
  });
  const i = items.findIndex((p) => p.id === anchor.id);
  if (i >= 0) return { total, ...mixed, position: i + 1, prev: entry(i - 1), next: entry(i + 1), ...extra(entry(i + 1)) };
  const after = items.findIndex((p) => sortsAfter(queueAnchorOf(p), anchor));
  const next = after >= 0 ? entry(after) : complete ? entry(0) : null;
  return { total, ...mixed, position: null, prev: null, next, ...extra(next) };
}

/** 提交后自动进入的下一份（见 ReviewQueue.upNext）：没带 upNext 时和 next 相同。 */
export function autoNext(queue: Pick<ReviewQueue, 'next' | 'upNext'>): QueueEntry | null {
  return queue.upNext !== undefined ? queue.upNext : queue.next;
}

/** 别的空间里还有待批阅的：不含当前空间，按接口返回的顺序（最近更新的空间在前）。 */
export function otherPendingSpaces(spaces: SpaceDTO[], currentSpaceId: string): { id: string; name: string; pending: number }[] {
  return spaces.filter((s) => s.id !== currentSpaceId && s.counts.pending > 0).map((s) => ({ id: s.id, name: s.name, pending: s.counts.pending }));
}
