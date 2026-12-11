/**
 * 按题提交（一页多题时先交已答的几题）在批阅页上的纯函数：哪些题已经交给 Agent（锁住）、现在能交哪几题、进度和说法。
 * 已交的题来自服务端的 handover（见 shared/web-api.ts 的 HandoverDTO），换设备也一样。
 */
import { answerOf, canHandOver, isDecisionAnswered, isMinor } from '../../shared/briefing/answers';
import type { Decision, ReviewAnswers } from '../../shared/briefing/types';
import type { HandedOverDTO, HandoverDTO } from '../../shared/web-api';

/** 某道题交给 Agent 的记录；没交为 null。 */
export function handedOf(handover: HandoverDTO | null | undefined, id: string): HandedOverDTO | null {
  const all = handover?.decisions;
  return all && Object.hasOwn(all, id) ? all[id]! : null;
}

/** 草稿答案里已经交出去的题换成交出去的答案（界面上显示、计数、校验都按它；服务端存草稿时也是这样）。 */
export function withHanded(answers: ReviewAnswers, handover: HandoverDTO | null | undefined): ReviewAnswers {
  const all = handover?.decisions;
  if (!all || Object.keys(all).length === 0) return answers;
  const out: ReviewAnswers = { ...answers };
  for (const [id, h] of Object.entries(all)) out[id] = h.answer;
  return out;
}

export interface HandoverPlan {
  /** 还没交的题。 */
  open: Decision[];
  /** 其中现在就能交的（答了，或者只写了备注）。 */
  ready: Decision[];
  /** 交了 ready 之后还剩几道主要的题（没作答的细项不算：整页结论时不改就按推荐办）。 */
  left: number;
  /**
   * 能不能「先交已答的 N 题」：方案有两道及以上的题，至少一题能交，交完至少还剩一道主要的题（全部都交用整页结论；
   * 只剩没作答的细项时也直接给整页结论）。没有细项的页面就是「交完至少还剩一题」。
   */
  available: boolean;
}

export function handoverPlan(decisions: Decision[], answers: ReviewAnswers, handover: HandoverDTO | null | undefined): HandoverPlan {
  const open = decisions.filter((d) => !handedOf(handover, d.id));
  const ready = open.filter((d) => canHandOver(d, answerOf(answers, d.id)));
  const left = open.filter((d) => !ready.includes(d) && !isMinor(d)).length;
  return { open, ready, left, available: decisions.length >= 2 && ready.length > 0 && left > 0 };
}

/** 已经交给 Agent 的题 id（算答了：只写了备注、没选的也是）。 */
export function handedIds(handover: HandoverDTO | null | undefined): ReadonlySet<string> {
  return new Set(Object.keys(handover?.decisions ?? {}));
}

/** 必答题的数量和已答数量（「必答 x/y」）：已经交给 Agent 的题算答了。 */
export function countRequiredSettled(decisions: Decision[], answers: ReviewAnswers, handover: HandoverDTO | null | undefined): { answered: number; total: number } {
  const required = decisions.filter((d) => d.required);
  return { answered: required.filter((d) => isDecisionAnswered(d, answerOf(answers, d.id)) || handedOf(handover, d.id)).length, total: required.length };
}

/**
 * 交了几题、一共几题、还剩几题（「已交 6/9 题，还剩 3 题」）。一共几题只算主要的题和已经交了的细项：
 * 没交的细项整页结论时不改就按推荐办，不算「还剩」（和服务端列表里的「已交 6/9」同一个算法）。
 */
export function handoverProgress(decisions: Decision[], handover: HandoverDTO | null | undefined): { done: number; total: number; left: number } {
  const done = decisions.filter((d) => handedOf(handover, d.id)).length;
  const total = decisions.filter((d) => !isMinor(d) || handedOf(handover, d.id)).length;
  return { done, total, left: total - done };
}

/** 题目上的标签：这一版交的写「已交给 Agent」，之前版本交的（题目没变）写「已交（第 N 版）」。 */
export function handedLabel(h: HandedOverDTO, version: number): string {
  return h.version < version ? `已交（第 ${h.version} 版）` : '已交给 Agent';
}

/** 题目下面的一句说明：哪一批交的、Agent 取走了没有、还能不能撤回。 */
export function handedNote(h: HandedOverDTO, version: number): string {
  if (h.version < version) return `第 ${h.version} 版交给了 Agent，题干和你选的选项这一版都没变，不用再答`;
  return h.collectedAt ? `第 ${h.batch} 批交给了 Agent，Agent 已经取走` : `第 ${h.batch} 批交给了 Agent，Agent 还没取走，取走之前可以撤回`;
}

/** 提交栏「更多」和概要卡上的入口文字。 */
export function handoverActionLabel(n: number): string {
  return `先交已答的 ${n} 题`;
}

/** 概要卡上入口旁边的一句说明。不随作答变化（长短一变就可能折行、把正文往下推）。 */
export const HANDOVER_HINT = '答好的题可以先交给 Agent，其余的以后再批；取走之前可以撤回';

/** 「更多」菜单里入口下面的一句说明。 */
export function handoverActionHint(left: number): string {
  return `其余 ${left} 题留着以后再批`;
}

/** 交完之后的提示（留在本页时、进入下一份后的提示里都用）。 */
export function handedToast(title: string | null, count: number, left: number): string {
  return title === null ? `已交 ${count} 题给 Agent，还剩 ${left} 题` : `已交「${title}」里的 ${count} 题，还剩 ${left} 题`;
}
