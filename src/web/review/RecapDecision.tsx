import { followsRecommendation } from '../../shared/briefing/answers';
import type { Decision, DecisionAnswer } from '../../shared/briefing/types';
import type { DecisionCarry } from './carry';
import { answerSummary, optionLabels } from './submit';

export interface RecapDecisionProps {
  decision: Decision;
  /** 第几题（从 1 开始，见 decisionNumbers）；细项为 null，标「细」。 */
  index: number | null;
  answer: DecisionAnswer | undefined;
  carry: DecisionCarry | null;
  /** 按题提交的确认框：没选、只写了备注的题写「只写了备注」，不写「未作答」（这样的题能交）。 */
  handing?: boolean;
  /**
   * 要机主看一眼、却没作答的细项：text 写将按哪一项办（「没改，按推荐办：…」，否决时「没展开（推荐：…）」），why 写为什么要看一眼。
   * 别的题不传。
   */
  pending?: { text: string; why: string | null };
}

/** 确认提交弹窗里一道题的那一行：答案；没采纳推荐的标出来（推荐已改的沿用题再写明沿用第几版）；备注。 */
export function RecapDecision({ decision: d, index, answer: a, carry: c, handing = false, pending }: RecapDecisionProps) {
  const text = answerSummary(d, a);
  const unrec = followsRecommendation(d, a) === false;
  return (
    <div className="rc-row">
      <dt>
        <span className="rc-n">{index ?? '细'}</span>
        {d.question}
      </dt>
      <dd>
        {text ?? (pending ? pending.text : <span className="faint">{handing && a?.note?.trim() ? '没选，只写了备注' : '未作答'}</span>)}
        {pending?.why ? <span className="rnote rc-unrec">{pending.why}</span> : null}
        {unrec ? (
          <span className="rnote rc-unrec">
            未采纳推荐（推荐：{optionLabels(d, d.recommended)}）{c?.recChanged && c.from !== null ? ` · 沿用第 ${c.from} 版` : ''}
          </span>
        ) : null}
        {a?.note ? <span className="rnote">备注：{a.note}</span> : null}
      </dd>
    </div>
  );
}
