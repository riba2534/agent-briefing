import { Fragment } from 'react';
import { countRequired } from '../../shared/briefing';
import type { Decision, FrontMatter, ReviewAnswers } from '../../shared/briefing/types';
import { IconSparkle } from '../components/icons';
import { StatusMark, type MarkKind } from '../ui/StatusChip';
import { useInputModality } from '../ui/viewport';
import { goneText, recommendedTargets, type CarryMap } from './carry';
import { answerSummary, optionLabels } from './submit';

export interface OverviewProps {
  frontMatter: FrontMatter | null;
  decisions: Decision[];
  answers: ReviewAnswers;
  /** 每道题的沿用情况（见 carryByDecision）；只读时为空。 */
  carry: CarryMap;
  editable: boolean;
  /** viaKeyboard：用键盘（Enter/空格）触发的，跳过去后把焦点放进题目 */
  onJump: (decisionId: string, viaKeyboard: boolean) => void;
  onAllRecommended: () => void;
}

const STEP_STATE_TEXT = { done: '已完成', cur: '当前', next: '未开始' } as const;
const STEP_MARK: Record<keyof typeof STEP_STATE_TEXT, MarkKind> = { done: 'done', cur: 'halo', next: 'idle' };

/** 阶段条：完成=墨色对勾，当前=光环 + 加粗，未到=空心圈；之间细线相连。 */
function Stepper({ steps, current }: { steps: string[]; current: string | null }) {
  const cur = current === null ? -1 : steps.indexOf(current);
  return (
    <div className="stepper" role="list">
      {steps.map((s, i) => {
        const state = cur >= 0 && i < cur ? 'done' : i === cur ? 'cur' : 'next';
        return (
          <Fragment key={i}>
            {i > 0 ? <span className={`step-line${cur >= 0 && i <= cur ? ' done' : ''}`} aria-hidden="true" /> : null}
            <div className={`step ${state}`} role="listitem" aria-current={i === cur ? 'step' : undefined}>
              <StatusMark kind={STEP_MARK[state]} />
              <span className="sr-only">{STEP_STATE_TEXT[state]}：</span>
              {s}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

/** 概要卡（整页的主角，色板承载）：这是什么事、阶段条、Agent 推荐、需要你决定（逐题）、全部按推荐。 */
export function Overview({ frontMatter, decisions, answers, carry, editable, onJump, onAllRecommended }: OverviewProps) {
  const { answered, total } = countRequired(decisions, answers);
  const hasRec = decisions.some((d) => d.recommended.length > 0);
  // 没答的题，以及推荐已改的沿用题
  const canUseRec = recommendedTargets(decisions, answers, carry).length > 0;
  const stage = frontMatter?.stage && frontMatter.stage.steps.length > 0 ? frontMatter.stage : null;
  // 触屏上没有悬停和实体键盘：说手指的用法，不提快捷键
  const touch = useInputModality() === 'touch';
  return (
    <section className="overview plate-soft" aria-label="概要">
      {frontMatter?.summary ? (
        <div className="ov-sec">
          <div className="ov-label">这是什么事</div>
          <p className="ov-summary">{frontMatter.summary}</p>
        </div>
      ) : null}
      {stage ? (
        <div className="ov-sec">
          <div className="ov-label">进行到哪一步</div>
          <Stepper steps={stage.steps} current={stage.current} />
        </div>
      ) : null}
      {frontMatter?.recommendation ? (
        <div className="rec-line">
          <IconSparkle className="rec-ico" />
          <div className="rec-body">
            <div className="rec-label">Agent 推荐</div>
            <div className="rec-text">{frontMatter.recommendation}</div>
          </div>
        </div>
      ) : null}
      {decisions.length > 0 ? (
        <div className="ov-sec">
          <div className="ov-label">
            需要你决定 · 必答 {answered}/{total}
          </div>
          <div className="todo-list">
            {decisions.map((d, i) => {
              const mine = answerSummary(d, answers[d.id], 18);
              const c = carry[d.id];
              // 沿用的答案：「你选」旁边标沿用第几版；推荐已改的另起一行提示，记号换成琥珀点（还要看一眼）
              const from = mine ? (c?.from ?? null) : null;
              const recChanged = !!mine && !!c?.recChanged;
              const gone = !mine && c?.gone?.whole ? c.gone : null;
              let flag: string | null = null;
              if (recChanged) flag = `推荐已改为 ${optionLabels(d, d.recommended)}`;
              else if (gone) flag = goneText(gone);
              let mark: MarkKind = 'idle';
              let state = d.required ? '必答，未答' : '可不答，未答';
              if (mine) {
                mark = recChanged ? 'needs' : 'done';
                state = '已答';
              } else if (d.required && editable) mark = 'needs';
              if (from !== null) state += `，沿用第 ${from} 版`;
              if (flag) state += `，${flag}`;
              let right;
              if (mine) {
                const pick = <span className="ans mine">你选：{mine}</span>;
                right =
                  from === null ? (
                    pick
                  ) : (
                    <span className="ans-side">
                      {pick}
                      <span className="chip outline carried" aria-hidden="true">
                        沿用第 {from} 版
                      </span>
                    </span>
                  );
              } else if (!editable) right = <span className="ans">未作答</span>;
              else if (d.recommended.length > 0)
                right = (
                  <span className="ans rec">
                    <IconSparkle />
                    推荐 {optionLabels(d, d.recommended)}
                  </span>
                );
              else right = <span className="ans">待填写</span>;
              return (
                <button type="button" key={d.id} className={`todo glass-row${mine ? ' answered' : ''}`} onClick={(e) => onJump(d.id, e.detail === 0)}>
                  <StatusMark kind={mark} />
                  <span className="num" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="q">
                    <span className="sr-only">
                      第 {i + 1} 题，{state}：
                    </span>
                    {d.question}
                    {d.required ? null : <span className="opt-tag">（可不答）</span>}
                  </span>
                  {right}
                  {flag ? (
                    <span className="todo-flag" aria-hidden="true">
                      {flag}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {editable ? (
        <div className="ov-actions">
          {hasRec ? (
            <button type="button" className="btn accent" disabled={!canUseRec} onClick={onAllRecommended}>
              <IconSparkle />
              全部按推荐
            </button>
          ) : null}
          <span className="ov-hint">
            {touch ? '长按选中正文里的文字可以写批注；点一下段落，可以给整段写批注。' : '选中正文任意文字可以写批注；悬停段落右侧也有批注按钮。'}
          </span>
          {decisions.length > 0 && !touch ? (
            <span className="ov-hint kbd-hint">
              <kbd>J</kbd> 下一题 <kbd>K</kbd> 上一题
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
