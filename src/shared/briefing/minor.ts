/**
 * 细项「不展开就按推荐办」只适用于机主从没对它表过态、而且推荐没变过的情况。这里判断一道没作答的细项是不是例外，
 * 要机主看一眼：
 * - answer：机主在更早的版本上答过它（这一版没沿用上：选项没了、题目改了，或者这一版清掉了）；
 * - recommendation：推荐和机主在更早的版本上见到的不一样（中间可能隔着只改错字的版本，所以和「最近有批阅记录的那一版」、
 *   「最近提交过批阅的那一版」都比）。
 * 网页（收起、概要卡、下一题、确认框）和服务端（给 Agent 的 minor_notice 和摘要）用同一个判断，说法一致。
 */
import { normalizeText } from '../text';
import { canHandOver, isMinor } from './answers';
import { OTHER_OPTION_ID, type Decision, type DecisionAnswer } from './types';

/** 机主在更早的某一版上见过的这道题：那一版的推荐和选项名（没有这道题为 null）、他的答案（没有为 undefined）。 */
export interface SeenDecision {
  version: number;
  decision: { recommended: readonly string[]; options: Readonly<Record<string, string>> } | null;
  answer: DecisionAnswer | undefined;
}

export type MinorNoticeReason = 'previous_answer' | 'recommendation_changed';

/**
 * 要机主看一眼的原因、是第几版、那一版的说法（previous_answer：他选的选项名或填的内容，不会为空；
 * recommendation_changed：当时的推荐项，空数组表示那一版这道题没有推荐）。
 */
export interface MinorNotice {
  reason: MinorNoticeReason;
  version: number;
  before: string[];
}

/** 只写了备注也算表过态（和按题提交「能交」同一个标准）。 */
function expressed(a: DecisionAnswer | undefined): boolean {
  if (!a || typeof a !== 'object') return false;
  const has = (s: unknown) => typeof s === 'string' && s.trim() !== '';
  return (Array.isArray(a.selected) && a.selected.length > 0) || has(a.text) || has(a.note);
}

/** 那一版的答案写成几项给人看的文字：选项名（取不到时是 id）、「其他：…」、填的内容；只写了备注时是「只写了备注」。 */
function answerWords(a: DecisionAnswer, options: Readonly<Record<string, string>>): string[] {
  const out: string[] = [];
  for (const id of Array.isArray(a.selected) ? a.selected : []) {
    if (id === OTHER_OPTION_ID) out.push(`其他：${normalizeText(a.other ?? '')}`);
    else out.push(Object.hasOwn(options, id) ? options[id]! : id);
  }
  if (typeof a.text === 'string' && a.text.trim()) out.push(normalizeText(a.text));
  return out.length > 0 ? out : ['只写了备注'];
}

/** 这一版的推荐项的名字。 */
export function recommendedLabels(d: Decision): string[] {
  return d.recommended.map((id) => d.options.find((o) => o.id === id)?.label ?? id);
}

function sameRecommendation(d: Decision, seen: NonNullable<SeenDecision['decision']>): boolean {
  if (seen.recommended.length !== d.recommended.length) return false;
  return d.recommended.every((id) => {
    if (!seen.recommended.includes(id)) return false;
    const was = Object.hasOwn(seen.options, id) ? seen.options[id]! : id;
    return normalizeText(was) === normalizeText(d.options.find((o) => o.id === id)?.label ?? id);
  });
}

/**
 * 这道没作答的细项要不要机主看一眼；不是细项、作答过（或写了备注）、两种都不是时为 null。
 * seen 按版本从新到旧；先看他答没答过，再看推荐变没变。
 */
export function minorNotice(d: Decision, answer: DecisionAnswer | undefined, seen: readonly SeenDecision[]): MinorNotice | null {
  if (!isMinor(d) || canHandOver(d, answer)) return null;
  for (const s of seen) {
    if (expressed(s.answer)) return { reason: 'previous_answer', version: s.version, before: answerWords(s.answer!, s.decision?.options ?? {}) };
  }
  // 现在没有推荐的（填空题的细项）不展开就是不答，推荐怎么变都不会替他做决定，不用看
  if (d.recommended.length === 0) return null;
  for (const s of seen) {
    if (s.decision && !sameRecommendation(d, s.decision)) {
      return { reason: 'recommendation_changed', version: s.version, before: s.decision.recommended.map((id) => s.decision!.options[id] ?? id) };
    }
  }
  return null;
}

const quoted = (items: readonly string[], max = 40) => items.map((s) => `「${s.length > max ? `${s.slice(0, max)}…` : s}」`).join('');

/** 「当时是「zstd」」；那一版没有推荐时「当时没有推荐」。 */
const recWords = (items: readonly string[], max: number) => (items.length > 0 ? `是${quoted(items, max)}` : '没有推荐');

/**
 * 给人看的一句：「推荐和第 1 版不同：当时是「zstd」，现在是「gzip」」「推荐和第 1 版不同：当时没有推荐，现在是「gzip」」
 * 「第 1 版你选的「zstd」这一版没有沿用上」。
 */
export function minorNoticeText(d: Decision, n: MinorNotice, max = 40): string {
  if (n.reason === 'previous_answer') {
    return `第 ${n.version} 版你${d.type === 'text' ? '填' : '选'}的${quoted(n.before, max)}这一版没有沿用上，${d.type === 'text' ? '不再填就是不填' : '不改就按现在的推荐办'}`;
  }
  const now = recommendedLabels(d);
  return `推荐和第 ${n.version} 版不同：当时${recWords(n.before, max)}，现在${recWords(now, max)}`;
}
