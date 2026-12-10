/**
 * 细项（选择题写了 minor: true）在批阅页上的纯函数：正文里收起还是展开、题目编号、概要卡和确认框里的说法。
 * 细项不要求作答，默认收成一行「细项：题干，按推荐：…」，不展开就按推荐办；机主作答过的细项和普通题一样。
 */
import { answerOf, byRecommendation, canHandOver, isMinor } from '../../shared/briefing/answers';
import type { Decision, ReviewAnswers, Verdict } from '../../shared/briefing/types';
import type { HandoverDTO } from '../../shared/web-api';
import type { CarryMap } from './carry';
import { handedOf } from './handover';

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

/**
 * 正文里收起的细项：没作答、也没写备注，没交给 Agent，上一版的答案没出问题（选项没了、题目改了时要展开给机主看一眼），
 * 机主也没点开（opened）。收起的细项「下一题」、J / K 跳过，确认框里只算一行「几项按推荐办」。
 */
export function collapsedMinors(
  decisions: readonly Decision[],
  answers: ReviewAnswers,
  opened: ReadonlySet<string>,
  handover: HandoverDTO | null | undefined,
  carry: CarryMap,
): Set<string> {
  const out = new Set<string>();
  for (const d of decisions) {
    if (!isMinor(d) || opened.has(d.id) || handedOf(handover, d.id)) continue;
    if (canHandOver(d, answerOf(answers, d.id))) continue;
    const c = carry[d.id];
    if (c?.gone || c?.changed) continue;
    out.add(d.id);
  }
  return out;
}

/** 概要卡题目清单下面的那一行。有主要的题时说「另有」。 */
export function minorSummaryText(count: number, hasMain: boolean): string {
  return `${hasMain ? '另有' : '有'} ${count} 项细节，不改就按推荐办`;
}

/**
 * 确认框里「细节」一行：还没交给 Agent、没作答也没写备注的细项有几项。同意、要求修改时说按推荐办（填空的细项不填），
 * 否决时只说没展开（不执行）。没有这样的细项时为 null。
 */
export function minorRecapText(
  decisions: readonly Decision[],
  answers: ReviewAnswers,
  handover: HandoverDTO | null | undefined,
  verdict: Verdict,
): string | null {
  let rec = 0;
  let blank = 0;
  for (const d of decisions) {
    if (!isMinor(d) || handedOf(handover, d.id)) continue;
    const a = answerOf(answers, d.id);
    if (byRecommendation(d, a)) rec++;
    else if (!canHandOver(d, a)) blank++;
  }
  if (rec + blank === 0) return null;
  if (verdict !== 'approve' && verdict !== 'revise') return `${rec + blank} 项没展开`;
  const parts = [rec > 0 ? `${rec} 项没展开，按推荐办` : null, blank > 0 ? `${blank} 项填空没展开，不填` : null].filter(Boolean);
  return parts.join('；');
}
