import { Fragment } from 'react';
import { countRequired, isDecisionAnswered } from '../../shared/briefing';
import type { Decision, FrontMatter, ReviewAnswers } from '../../shared/briefing/types';
import { CheckIcon } from './markdown';
import { answerSummary, optionLabels } from './submit';

export interface OverviewProps {
  frontMatter: FrontMatter | null;
  decisions: Decision[];
  answers: ReviewAnswers;
  editable: boolean;
  onJump: (decisionId: string) => void;
  onAllRecommended: () => void;
}

function Stepper({ steps, current }: { steps: string[]; current: string | null }) {
  const cur = current === null ? -1 : steps.indexOf(current);
  return (
    <div className="stepper">
      {steps.map((s, i) => {
        const state = cur >= 0 && i < cur ? 'done' : i === cur ? 'cur' : '';
        return (
          <Fragment key={i}>
            {i > 0 ? <div className={`step-line${cur >= 0 && i <= cur ? ' done' : ''}`} /> : null}
            <div className={`step ${state}`} aria-current={i === cur ? 'step' : undefined}>
              <span className="dot">{state === 'done' ? <CheckIcon /> : null}</span>
              {s}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

/** 概要卡：这是什么事、阶段条、Agent 推荐、需要你决定（逐题）、全部按推荐。 */
export function Overview({ frontMatter, decisions, answers, editable, onJump, onAllRecommended }: OverviewProps) {
  const { answered, total } = countRequired(decisions, answers);
  const canUseRec = decisions.some((d) => d.recommended.length > 0 && !isDecisionAnswered(d, answers[d.id]));
  return (
    <div className="card overview">
      {frontMatter?.summary ? (
        <>
          <div className="ov-label">这是什么事</div>
          <p className="ov-summary">{frontMatter.summary}</p>
        </>
      ) : null}
      {frontMatter?.stage && frontMatter.stage.steps.length > 0 ? (
        <>
          <div className="ov-label">进行到哪一步</div>
          <Stepper steps={frontMatter.stage.steps} current={frontMatter.stage.current} />
        </>
      ) : null}
      {frontMatter?.recommendation ? (
        <>
          <div className="ov-label">Agent 推荐</div>
          <div className="rec-line">
            <span className="star" aria-hidden="true">
              ★
            </span>
            <div>{frontMatter.recommendation}</div>
          </div>
        </>
      ) : null}
      {decisions.length > 0 ? (
        <>
          <div className="ov-label">
            需要你决定 · 必答 {answered}/{total}
          </div>
          <div className="todo-list">
            {decisions.map((d, i) => {
              const mine = answerSummary(d, answers[d.id], 18);
              let right;
              if (mine) right = <span className="ans mine">你选：{mine}</span>;
              else if (!editable) right = <span className="ans">未作答</span>;
              else if (d.recommended.length > 0) right = <span className="ans rec">★ 推荐 {optionLabels(d, d.recommended)}</span>;
              else right = <span className="ans">待填写</span>;
              return (
                <button type="button" key={d.id} className={`todo${mine ? ' answered' : ''}`} onClick={() => onJump(d.id)}>
                  <span className="num">{mine ? <CheckIcon /> : i + 1}</span>
                  <span className="q">
                    {d.question}
                    {d.required ? null : <span className="faint">（可不答）</span>}
                  </span>
                  {right}
                </button>
              );
            })}
          </div>
        </>
      ) : null}
      {editable ? (
        <div className="ov-actions">
          <span className="faint ov-hint">选中正文任意文字可以写批注；悬停段落右侧也有批注按钮。</span>
          {decisions.some((d) => d.recommended.length > 0) ? (
            <button type="button" className="btn sm" disabled={!canUseRec} onClick={onAllRecommended}>
              ★ 全部按推荐
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
