import { Fragment, useState, type ReactNode } from 'react';
import { REPORT_OUTCOME_LABEL, type Decision, type FrontMatter, type RelatedLink, type ReportOutcome, type ReviewAnswers, type StageInfo } from '../../shared/briefing/types';
import { followsRecommendation, isMinor } from '../../shared/briefing/answers';
import { IconCaretRight, IconSparkle } from '../components/icons';
import { StatusMark, type MarkKind } from '../ui/StatusChip';
import { useInputModality } from '../ui/viewport';
import type { HandoverDTO } from '../../shared/web-api';
import { changedText, goneText, recommendedTargets, type CarryMap } from './carry';
import { countRequiredSettled, handedLabel, handedOf, handoverProgress } from './handover';
import { decisionNumbers, minorSummaryText } from './minor';
import { minorNoticeText, type MinorNotice } from '../../shared/briefing/minor';
import { needsDestinationLabel } from './links';
import { SafeAnchor, webLinkItems } from './note-text';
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
  /** 卡片最上面的「这一版改了什么」（见 VersionNote）；没有时不传。 */
  lead?: ReactNode;
  /** 「这是什么事」下面的一排结论按钮（不归我管，别跟了；先放着），只在可以批阅时传。 */
  quickActions?: ReactNode;
  /** 按题提交：这一版已经交给 Agent 的题（见 HandoverDTO）和正在看的版本号；题目清单上标「已交给 Agent」。 */
  handover?: HandoverDTO | null;
  version?: number;
  /** 题目清单下面的「先交已答的 N 题」，能按题提交时才传。 */
  handoverAction?: ReactNode;
  /** 点「另有 N 项细节」展开后的某一项：在正文里展开这道细项并跳过去。没有细项时不用传。 */
  onOpenMinor?: (decisionId: string, viaKeyboard: boolean) => void;
  /**
   * 要机主看一眼的细项（见 attentionMinors）：不藏在「另有 N 项细节」里，和主要的题列在一起并写明原因（推荐已改、上一版选的已失效……）。
   * notices 是其中推荐变了、他以前答过的那些的原因。
   */
  attention?: ReadonlySet<string>;
  notices?: ReadonlyMap<string, MinorNotice>;
  /** 细项的「按推荐办」成不成立（见 MinorRow 的 applies）。不传按成立。 */
  minorApplies?: boolean;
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

/** 阶段条（front matter 的 stage）；没写或没有步骤时为 null。 */
function stageOf(frontMatter: FrontMatter | null): StageInfo | null {
  return frontMatter?.stage && frontMatter.stage.steps.length > 0 ? frontMatter.stage : null;
}

/** 概要卡（整页的主角，色板承载）：这是什么事、阶段条、Agent 推荐、需要你决定（逐题）、全部按推荐。 */
const NO_IDS: ReadonlySet<string> = new Set();
const NO_NOTICES: ReadonlyMap<string, MinorNotice> = new Map();

export function Overview({
  frontMatter,
  decisions,
  answers,
  carry,
  editable,
  onJump,
  onAllRecommended,
  lead,
  quickActions,
  handover = null,
  version = 0,
  handoverAction,
  onOpenMinor,
  attention = NO_IDS,
  notices = NO_NOTICES,
  minorApplies = true,
}: OverviewProps) {
  // 题目清单只列主要的题和要看一眼的细项；其余细项收在下面「另有 N 项细节，不改就按推荐办」里（没有细项的页面和以前一样）
  const main = decisions.filter((d) => !isMinor(d) || attention.has(d.id));
  const minors = decisions.filter((d) => isMinor(d) && !attention.has(d.id));
  const numbers = decisionNumbers(decisions);
  const [minorOpen, setMinorOpen] = useState(false);
  const { answered, total } = countRequiredSettled(decisions, answers, handover);
  const progress = handoverProgress(decisions, handover);
  // 没答的题，以及推荐已改的沿用题（没答的细项不算，见 recommendedTargets）
  const canUseRec = recommendedTargets(decisions, answers, carry).length > 0;
  // 「全部按推荐」：主要的题有推荐才显示；只有细项有推荐时不显示（没答的细项本来就按推荐办），除非有推荐已改的沿用细项
  const hasRec = main.some((d) => d.recommended.length > 0) || canUseRec;
  const stage = stageOf(frontMatter);
  // 触屏上没有悬停和实体键盘：说手指的用法，不提快捷键
  const touch = useInputModality() === 'touch';
  return (
    <section className="overview plate-soft" aria-label="概要">
      {lead}
      {frontMatter?.summary ? (
        <div className="ov-sec">
          <div className="ov-label">这是什么事</div>
          <p className="ov-summary">{frontMatter.summary}</p>
          {quickActions}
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
            {progress.done > 0 ? ` · 已交 ${progress.done}/${progress.total}` : null}
          </div>
          <div className="todo-list">
            {main.map((d) => {
              // 主要的题按出现顺序编号，要看一眼的细项标「细」
              const n = numbers.get(d.id) ?? null;
              const minor = n === null;
              const mine = answerSummary(d, answers[d.id], 18);
              const handed = handedOf(handover, d.id);
              const c = handed ? undefined : carry[d.id];
              // 沿用的答案：「你选」旁边标沿用第几版；推荐已改的另起一行提示，记号换成琥珀点（还要看一眼）。
              // 没沿用的：上一版选的选项没有了、或题目和上一版不同（按没答显示），也另起一行说明
              const from = mine ? (c?.from ?? null) : null;
              const recChanged = !!mine && !!c?.recChanged;
              const gone = !mine && c?.gone?.whole ? c.gone : null;
              const changed = !mine ? (c?.changed ?? null) : null;
              let flag: string | null = null;
              if (recChanged) flag = `推荐已改为 ${optionLabels(d, d.recommended)}`;
              else if (gone) flag = goneText(gone);
              else if (changed) flag = changedText(changed, true);
              else if (!mine && notices.has(d.id)) flag = minorNoticeText(d, notices.get(d.id)!, 18);
              let mark: MarkKind = 'idle';
              let state = minor ? '细项，要看一眼，未答' : d.required ? '必答，未答' : '可不答，未答';
              if (handed) {
                mark = 'done';
                state = handedLabel(handed, version);
              } else if (mine) {
                mark = recChanged ? 'needs' : 'done';
                state = '已答';
              } else if ((d.required || minor) && editable) mark = 'needs';
              if (from !== null) state += `，沿用第 ${from} 版`;
              if (flag) state += `，${flag}`;
              let right;
              if (handed) {
                // 交给 Agent 的题：答案（只写了备注的写「写了备注」）和「已交」标签
                right = (
                  <span className="ans-side">
                    <span className="ans mine">{mine ? `你选：${mine}` : '写了备注'}</span>
                    <span className="chip handed-chip" aria-hidden="true">
                      {handedLabel(handed, version)}
                    </span>
                  </span>
                );
              } else if (mine) {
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
                <button type="button" key={d.id} className={`todo glass-row${mine || handed ? ' answered' : ''}${handed ? ' handed' : ''}`} onClick={(e) => onJump(d.id, e.detail === 0)}>
                  <StatusMark kind={mark} />
                  <span className="num" aria-hidden="true">
                    {n ?? '细'}
                  </span>
                  <span className="q">
                    <span className="sr-only">
                      {minor ? '细项' : `第 ${n} 题`}，{state}：
                    </span>
                    {d.question}
                    {minor ? <span className="opt-tag">（细项）</span> : d.required ? null : <span className="opt-tag">（可不答）</span>}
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
          {minors.length > 0 ? (
            <div className="ov-minor">
              <button type="button" className="ov-minor-toggle" aria-expanded={minorOpen} onClick={() => setMinorOpen((v) => !v)}>
                <IconCaretRight className="ov-minor-chev" />
                {minorSummaryText(minors.length, main.length > 0, minorApplies)}
              </button>
              {minorOpen ? (
                <div className="todo-list minor-list">
                  {minors.map((d) => (
                    <MinorTodo key={d.id} decision={d} answers={answers} handover={handover} version={version} editable={editable} applies={minorApplies} onOpen={(id, kb) => onOpenMinor?.(id, kb)} />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          {handoverAction}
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

/** 「另有 N 项细节」展开后的一行：细项的题干，右边是按推荐、你选的（和推荐不一样时标出来）或已交。 */
function MinorTodo({
  decision: d,
  answers,
  handover,
  version,
  editable,
  applies,
  onOpen,
}: {
  decision: Decision;
  answers: ReviewAnswers;
  handover: HandoverDTO | null;
  version: number;
  editable: boolean;
  /** 「按推荐办」成不成立：否决、不归我管、先放着之后只说没展开。 */
  applies: boolean;
  onOpen: (decisionId: string, viaKeyboard: boolean) => void;
}) {
  const mine = answerSummary(d, answers[d.id], 18);
  const handed = handedOf(handover, d.id);
  const offRec = !!mine && followsRecommendation(d, answers[d.id]) === false;
  let state: string;
  let right: ReactNode;
  if (handed) {
    state = handedLabel(handed, version);
    right = (
      <span className="ans-side">
        <span className="ans mine">{mine ? `你选：${mine}` : '写了备注'}</span>
        <span className="chip handed-chip" aria-hidden="true">
          {state}
        </span>
      </span>
    );
  } else if (mine) {
    state = offRec ? '已改，和推荐不一样' : '已答';
    right = (
      <span className="ans-side">
        <span className="ans mine">你选：{mine}</span>
        {offRec ? (
          <span className="chip outline rec-diff" aria-hidden="true">
            和推荐不一样
          </span>
        ) : null}
      </span>
    );
  } else if (d.recommended.length > 0) {
    state = applies ? '没展开，按推荐办' : '没展开';
    right = (
      <span className="ans rec">
        <IconSparkle />
        {applies ? '按推荐' : '推荐'} {optionLabels(d, d.recommended)}
      </span>
    );
  } else {
    state = applies ? '没展开，不填' : '没展开';
    right = <span className="ans">{editable ? '不填就跳过' : '没填'}</span>;
  }
  return (
    <button type="button" className={`todo glass-row minor${mine || handed ? ' answered' : ''}`} onClick={(e) => onOpen(d.id, e.detail === 0)}>
      <StatusMark kind={mine || handed ? 'done' : 'idle'} />
      <span className="num" aria-hidden="true">
        细
      </span>
      <span className="q">
        <span className="sr-only">细项，{state}：</span>
        {d.question}
      </span>
      {right}
    </button>
  );
}

/**
 * 结果状态的记号：完成 = 绿底对勾，失败 = 红底叉（和同意、否决同一套记号）；
 * 部分完成 = 橙色半满的圆，受阻 = 橙底一道横杠（禁行），图形见 review.css。
 */
export function OutcomeMark({ outcome }: { outcome: ReportOutcome }) {
  if (outcome === 'done') return <StatusMark kind="ok" />;
  if (outcome === 'failed') return <StatusMark kind="reject" />;
  return <span className={`mark oc-${outcome}`} aria-hidden="true" />;
}

/**
 * 相关链接：只放行 http(s)（safeLink，不接受带用户名密码的地址）；label 没写时用域名；
 * 文字不是域名时，照正文链接的方式在旁边标出真实去向。指向本站应用页面的在应用里打开（appPath），其余在新标签页打开。
 */
function RelatedLinks({ links, origin }: { links: RelatedLink[]; origin: string | null }) {
  const items = webLinkItems(links);
  if (items.length === 0) return null;
  return (
    <div className="ov-sec">
      <div className="ov-label">相关链接</div>
      <RelatedLinkList items={items} origin={origin} />
    </div>
  );
}

/** 相关链接的列表（汇报的概要卡、活页的「相关链接」）。items 是 webLinkItems 挑出来的。 */
export function RelatedLinkList({ items, origin }: { items: ReturnType<typeof webLinkItems>; origin: string | null }) {
  return (
    <ul className="rp-links">
      {items.map(({ key, link, text }) => (
        <li key={key}>
          <SafeAnchor link={link} origin={origin} className="rp-link glass-row">
            <span className="rp-link-text">{text}</span>
            {needsDestinationLabel(text, link) ? <span className="link-domain">（{link.display}）</span> : null}
          </SafeAnchor>
        </li>
      ))}
    </ul>
  );
}

export interface ReportOverviewProps {
  frontMatter: FrontMatter | null;
  /** 能点「已阅」时才说「不需要你做决定，看完点已阅」。 */
  editable: boolean;
  /** 当前页面的来源（location.origin）：指向本站应用页面的相关链接在应用里打开，见 appPath。 */
  origin: string | null;
  /** 卡片最上面的「这一版改了什么」（见 VersionNote）；没有时不传。 */
  lead?: ReactNode;
}

/**
 * 汇报的概要卡（代替方案的「需要你决定」）：汇报了什么 + 结果状态、阶段条、相关链接，
 * 能作答时再说清楚这份不用做决定，看完点「已阅」就行。没写结果和链接时，摘要和这句说明撑起卡片。
 */
export function ReportOverview({ frontMatter, editable, origin, lead }: ReportOverviewProps) {
  const touch = useInputModality() === 'touch';
  const stage = stageOf(frontMatter);
  const outcome = frontMatter?.outcome ?? null;
  const summary = frontMatter?.summary ?? '';
  return (
    <section className="overview plate-soft report-ov" aria-label="概要">
      {lead}
      {summary || outcome ? (
        <div className="ov-sec">
          <div className="rp-top">
            <div className="ov-label">汇报了什么</div>
            {outcome ? (
              <span className={`rp-outcome oc-${outcome}`}>
                <span className="rp-k">结果</span>
                <OutcomeMark outcome={outcome} />
                {REPORT_OUTCOME_LABEL[outcome]}
              </span>
            ) : null}
          </div>
          {summary ? <p className="ov-summary">{summary}</p> : null}
        </div>
      ) : null}
      {stage ? (
        <div className="ov-sec">
          <div className="ov-label">进行到哪一步</div>
          <Stepper steps={stage.steps} current={stage.current} />
        </div>
      ) : null}
      <RelatedLinks links={frontMatter?.links ?? []} origin={origin} />
      {editable ? (
        <div className="rp-ask">
          <StatusMark kind="done" />
          <div className="rp-ask-body">
            <div className="rp-ask-title">不需要你做决定</div>
            <div className="rp-ask-text">
              {touch
                ? '看完点「已阅」就行。有意见可以长按选中文字、或点一下段落写批注，会和「已阅」一起交给 Agent。'
                : '看完点「已阅」就行。有意见可以选中正文文字写批注（悬停段落右侧也有批注按钮），会和「已阅」一起交给 Agent。'}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
