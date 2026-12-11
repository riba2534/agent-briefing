/**
 * 细项（选择题写了 minor: true）在批阅页上的纯函数：正文里收起还是展开、题目编号、概要卡和确认框里的说法。
 * 细项不要求作答，默认收成一行「细项：题干，按推荐：…」，不展开就按推荐办；机主作答过的细项和普通题一样。
 * 「不展开就按推荐办」只适用于机主从没表过态、推荐也没变过的细项：推荐和他上次见到的不一样、他以前答过而这一版没沿用上、
 * 沿用的答案推荐已改的，都要他看一眼（attentionMinors）：不收起，概要卡里和主要的题列在一起并写明原因，确认框里逐项列出。
 */
import { answerOf, byRecommendation, canHandOver, isMinor } from '../../shared/briefing/answers';
import { minorNotice, minorNoticeText, type MinorNotice, type SeenDecision } from '../../shared/briefing/minor';
import type { Decision, DecisionAnswer, ReviewAnswers, Verdict } from '../../shared/briefing/types';
import type { HandoverDTO, PreviousReviewDTO } from '../../shared/web-api';
import { changedText, goneText, type CarryMap } from './carry';
import { handedOf } from './handover';
import { optionLabels } from './submit';

/**
 * 题目的编号：主要的题按出现顺序 1、2、3……，细项不占编号（为 null，卡片上标「细」）。
 * 没有细项的页面和以前一样，就是在全部题目里的位置。
 */
export function decisionNumbers(decisions: readonly Decision[]): Map<string, number | null> {
  const out = new Map<string, number | null>();
  let n = 0;
  for (const d of decisions) out.set(d.id, isMinor(d) ? null : ++n);
  return out;
}

/** 机主在更早的版本上见过的这道题：previousReview，和它只是草稿时带的最近提交过批阅的那一版（lastSubmitted），从新到旧。 */
export function seenOf(prev: PreviousReviewDTO | null | undefined, id: string): SeenDecision[] {
  if (!prev) return [];
  const rows = [prev, ...(prev.lastSubmitted ? [prev.lastSubmitted] : [])];
  return rows.map((r) => {
    const d = r.decisions && Object.hasOwn(r.decisions, id) ? r.decisions[id] : undefined;
    return {
      version: r.version,
      decision: d && Array.isArray(d.recommended) ? { recommended: d.recommended, options: d.options ?? {} } : null,
      answer: r.answers && Object.hasOwn(r.answers, id) ? r.answers[id] : undefined,
    };
  });
}

/** 没作答的细项里要机主看一眼的（推荐和他上次见到的不一样、他以前答过），见 shared/briefing/minor.ts。键是题目 id。 */
export function minorNotices(decisions: readonly Decision[], answers: ReviewAnswers, prev: PreviousReviewDTO | null | undefined): Map<string, MinorNotice> {
  const out = new Map<string, MinorNotice>();
  if (!prev) return out;
  for (const d of decisions) {
    const n = minorNotice(d, answerOf(answers, d.id), seenOf(prev, d.id));
    if (n) out.set(d.id, n);
  }
  return out;
}

/**
 * 要机主看一眼的细项：minorNotices 里的，加上沿用的答案推荐已改的（「全部按推荐」会改它）、上一版选的选项没了或题目改了的。
 * 已经交给 Agent 的不算（锁住了，改不了）。
 */
export function attentionMinors(
  decisions: readonly Decision[],
  handover: HandoverDTO | null | undefined,
  carry: CarryMap,
  notices: ReadonlyMap<string, MinorNotice>,
): Set<string> {
  const out = new Set<string>();
  for (const d of decisions) {
    if (!isMinor(d) || handedOf(handover, d.id)) continue;
    const c = carry[d.id];
    if (notices.has(d.id) || c?.recChanged || c?.gone || c?.changed) out.add(d.id);
  }
  return out;
}

/** 要看一眼的原因（概要卡、题目卡片、确认框里的一句）；不用看一眼时为 null。short：概要卡里每项截得更短。 */
export function attentionText(d: Decision, carry: CarryMap, notices: ReadonlyMap<string, MinorNotice>, short = false): string | null {
  const c = carry[d.id];
  if (c?.recChanged) return `推荐已改为 ${optionLabels(d, d.recommended)}`;
  if (c?.gone) return goneText(c.gone);
  if (c?.changed) return changedText(c.changed, short);
  const n = notices.get(d.id);
  return n ? minorNoticeText(d, n, short ? 18 : 40) : null;
}

/**
 * 正文里收起的细项：没作答、也没写备注，没交给 Agent，不用机主看一眼（attention），机主也没点开（opened）。
 * 收起的细项「下一题」、J / K 跳过，确认框里只算一行「几项按推荐办」。
 */
export function collapsedMinors(
  decisions: readonly Decision[],
  answers: ReviewAnswers,
  opened: ReadonlySet<string>,
  handover: HandoverDTO | null | undefined,
  attention: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  for (const d of decisions) {
    if (!isMinor(d) || opened.has(d.id) || attention.has(d.id) || handedOf(handover, d.id)) continue;
    if (canHandOver(d, answerOf(answers, d.id))) continue;
    out.add(d.id);
  }
  return out;
}

/**
 * 展开着的细项给不给「收起」：机主点开过（或改过）、现在没作答也没写备注、没交给 Agent、不是要看一眼的
 * （要看一眼的本来就不收起，给了也点不动）。
 */
export function canCollapseMinor(
  d: Decision,
  answer: DecisionAnswer | undefined,
  opened: ReadonlySet<string>,
  attention: ReadonlySet<string>,
  handover: HandoverDTO | null | undefined,
): boolean {
  return isMinor(d) && opened.has(d.id) && !attention.has(d.id) && !handedOf(handover, d.id) && !canHandOver(d, answer);
}

/**
 * 概要卡题目清单下面的那一行。有主要的题时说「另有」。applies 为 false（提交的结论是否决、不归我管、先放着，
 * 细项不会按推荐办）时只说没展开。
 */
export function minorSummaryText(count: number, hasMain: boolean, applies = true): string {
  return `${hasMain ? '另有' : '有'} ${count} 项细节${applies ? '，不改就按推荐办' : ''}`;
}

/** 确认框里一道要看一眼、却没作答的细项会怎样：同意、要求修改时按推荐办（填空的不填），否决时只说没展开。 */
export function pendingMinorText(d: Decision, verdict: Verdict): string {
  const rec = d.recommended.length > 0 ? optionLabels(d, d.recommended) : null;
  if (verdict !== 'approve' && verdict !== 'revise') return rec ? `没展开（推荐：${rec}）` : '没展开';
  return rec ? `没改，按推荐办：${rec}` : '没填';
}

/**
 * 确认框里「细节」一行：还没交给 Agent、没作答也没写备注、不用机主看一眼的细项有几项（要看一眼的逐项列出，不算在这里）。
 * 同意、要求修改时说按推荐办（填空的细项不填），否决时只说没展开（不执行）。没有这样的细项时为 null。
 */
export function minorRecapText(
  decisions: readonly Decision[],
  answers: ReviewAnswers,
  handover: HandoverDTO | null | undefined,
  verdict: Verdict,
  attention: ReadonlySet<string> = new Set(),
): string | null {
  let rec = 0;
  let blank = 0;
  for (const d of decisions) {
    if (!isMinor(d) || handedOf(handover, d.id) || attention.has(d.id)) continue;
    const a = answerOf(answers, d.id);
    if (byRecommendation(d, a)) rec++;
    else if (!canHandOver(d, a)) blank++;
  }
  if (rec + blank === 0) return null;
  if (verdict !== 'approve' && verdict !== 'revise') return `${rec + blank} 项没展开`;
  const parts = [rec > 0 ? `${rec} 项没展开，按推荐办` : null, blank > 0 ? `${blank} 项填空没展开，不填` : null].filter(Boolean);
  return parts.join('；');
}
