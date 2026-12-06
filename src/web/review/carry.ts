/**
 * 沿用上一版答案的题：沿用第几版、推荐是不是改了、上一版选的选项这一版还在不在，以及「全部按推荐」改哪些题。都是纯函数。
 * 上一版的推荐和选项名来自服务端的 previousReview，每次现算，换设备也一样。
 */
import { isDecisionAnswered } from '../../shared/briefing/answers';
import { OTHER_OPTION_ID, type Decision, type DecisionAnswer, type ReviewAnswers } from '../../shared/briefing/types';
import type { PreviousReviewDTO } from '../../shared/web-api';
import { normalizeAnswer, patchAnswer, validCarriedFrom } from './draft';

/** 上一版选的、这一版已经没有了的选项（或不再允许的「其他」）。 */
export interface GoneChoice {
  /** 第几版选的。 */
  version: number;
  /** 选项名（上一版的名字；取不到时是选项 id）。 */
  labels: string[];
  /** true：整题因此没答了，需要重新选；false：多选只去掉了一部分，其余照旧沿用。 */
  whole: boolean;
}

export interface DecisionCarry {
  /** 答案沿用自第几版；不是沿用的（或用户这一版改过）为 null。 */
  from: number | null;
  /** 推荐已改：沿用的答案没采纳当前推荐，且推荐相对上一版变了（见 isRecChanged）。 */
  recChanged: boolean;
  /** 要说明的「上一版选的选项已经没有了」；不用说明时为 null。 */
  gone: GoneChoice | null;
}

/** 键是题目 id。 */
export type CarryMap = Readonly<Record<string, DecisionCarry>>;

const NONE: DecisionCarry = { from: null, recChanged: false, gone: null };

function answerOf(answers: ReviewAnswers, id: string): DecisionAnswer | undefined {
  return Object.hasOwn(answers, id) ? answers[id] : undefined;
}

/** 上一版这道题的推荐和选项名；拿不到时为 undefined。 */
function previousDecision(prev: PreviousReviewDTO | null, id: string): PreviousReviewDTO['decisions'][string] | undefined {
  const all = prev?.decisions;
  return all && Object.hasOwn(all, id) ? all[id] : undefined;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

/**
 * 答案有没有采纳推荐，和服务端批阅结果的 followed_recommendation 一致：单选看选中的是否在推荐里，多选看集合相同。
 * 没有推荐、没作答或填空题为 null。
 */
export function followsRecommendation(d: Decision, a: DecisionAnswer | undefined): boolean | null {
  if (d.type === 'text' || d.recommended.length === 0 || !isDecisionAnswered(d, a)) return null;
  const selected = a!.selected;
  return d.type === 'single' ? d.recommended.includes(selected[0]!) : sameSet(selected, d.recommended);
}

/** 这道题的推荐相对上一版变了没有。上一版没有这道题、或拿不到上一版时，按变了处理。 */
export function recommendationChanged(d: Decision, prev: PreviousReviewDTO | null): boolean {
  const before = previousDecision(prev, d.id);
  return !before || !Array.isArray(before.recommended) || !sameSet(before.recommended, d.recommended);
}

/**
 * 推荐已改（概要卡标「推荐已改为 …」，「全部按推荐」会改它）：这题的答案是沿用的、已作答、没采纳当前推荐，
 * 并且推荐相对上一版变了。推荐没变、用户上一版就没选推荐的，是有意的选择，不算。
 */
export function isRecChanged(d: Decision, a: DecisionAnswer | undefined, prev: PreviousReviewDTO | null): boolean {
  if (validCarriedFrom(a?.carriedFrom) === null) return false;
  return followsRecommendation(d, a) === false && recommendationChanged(d, prev);
}

/**
 * 上一版选的选项这一版已经没有了（或不再允许「其他」）时要说的话：
 * 去掉之后整题没答了、而现在也还没答 → whole（需要重新选）；多选只去掉一部分、答案还是沿用的没改过 → 部分（已去掉）。
 * 用户答了（或改了）这题之后不再说明。
 */
export function goneChoice(d: Decision, a: DecisionAnswer | undefined, prev: PreviousReviewDTO | null): GoneChoice | null {
  if (!prev || d.type === 'text' || !Object.hasOwn(prev.answers, d.id)) return null;
  const before = prev.answers[d.id];
  if (!before || !Array.isArray(before.selected)) return null;
  const names = previousDecision(prev, d.id)?.options ?? {};
  const labels: string[] = [];
  for (const id of before.selected) {
    if (typeof id !== 'string') continue;
    if (id === OTHER_OPTION_ID) {
      const other = typeof before.other === 'string' ? before.other.trim() : '';
      if (!d.allowOther) labels.push(other ? `其他：${other}` : '其他');
    } else if (!d.options.some((o) => o.id === id)) {
      const name = Object.hasOwn(names, id) ? names[id] : undefined;
      labels.push(typeof name === 'string' && name !== '' ? name : id);
    }
  }
  if (labels.length === 0) return null;
  const version = validCarriedFrom(before.carriedFrom) ?? prev.version;
  const whole = !isDecisionAnswered(d, normalizeAnswer(d, before) ?? undefined);
  if (whole) return isDecisionAnswered(d, a) ? null : { version, labels, whole };
  return validCarriedFrom(a?.carriedFrom) !== null ? { version, labels, whole } : null;
}

/** 一道题的沿用情况。 */
export function decisionCarry(d: Decision, a: DecisionAnswer | undefined, prev: PreviousReviewDTO | null): DecisionCarry {
  const from = validCarriedFrom(a?.carriedFrom);
  const recChanged = isRecChanged(d, a, prev);
  const gone = goneChoice(d, a, prev);
  return from === null && !recChanged && !gone ? NONE : { from, recChanged, gone };
}

/** 每道题的沿用情况。 */
export function carryByDecision(decisions: Decision[], answers: ReviewAnswers, prev: PreviousReviewDTO | null): CarryMap {
  const out: Record<string, DecisionCarry> = {};
  for (const d of decisions) out[d.id] = decisionCarry(d, answerOf(answers, d.id), prev);
  return out;
}

/** 「全部按推荐」要改的题：有推荐的题里，没答的 + 沿用且推荐已改的。用户这一版亲手改过的不动。 */
export function recommendedTargets(decisions: Decision[], answers: ReviewAnswers, carry: CarryMap): Decision[] {
  return decisions.filter((d) => d.recommended.length > 0 && (!isDecisionAnswered(d, answerOf(answers, d.id)) || carry[d.id]?.recChanged === true));
}

/** 按推荐选好 recommendedTargets 里的题（保留备注、去掉沿用标记）。changed 是其中推荐已改的沿用题有几道。 */
export function applyRecommended(
  decisions: Decision[],
  answers: ReviewAnswers,
  carry: CarryMap,
): { answers: ReviewAnswers; touched: string[]; changed: number } {
  const next = { ...answers };
  const touched: string[] = [];
  let changed = 0;
  for (const d of recommendedTargets(decisions, answers, carry)) {
    const a = patchAnswer(d, answerOf(answers, d.id), { selected: [...d.recommended] });
    if (!a) continue;
    next[d.id] = a;
    touched.push(d.id);
    if (carry[d.id]?.recChanged) changed++;
  }
  return { answers: next, touched, changed };
}

/** 「全部按推荐」之后的提示。 */
export function appliedRecommendedMessage(touched: number, changed: number): string {
  if (touched === 0) return '有推荐的题都已经答过了';
  return changed > 0 ? `已按推荐选好 ${touched} 题，其中 ${changed} 题是推荐已改的沿用答案` : `已按推荐选好 ${touched} 题，可以逐个改`;
}

/** 「第 N 版选的「X」这一版已经没有了，需要重新选 / 已去掉」。 */
export function goneText(g: GoneChoice): string {
  return `第 ${g.version} 版选的${g.labels.map((l) => `「${l}」`).join('')}这一版已经没有了，${g.whole ? '需要重新选' : '已去掉'}`;
}
