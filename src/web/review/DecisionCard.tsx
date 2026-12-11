import { useState } from 'react';
import { OTHER_OPTION_ID, type Decision, type DecisionAnswer } from '../../shared/briefing/types';
import { ANSWER_TEXT_MAX_CHARS, followsRecommendation, isDecisionAnswered, isMinor } from '../../shared/briefing/answers';
import { IconCaretRight, IconCheck, IconSparkle } from '../components/icons';
import { StatusMark } from '../ui/StatusChip';
import { useToast } from '../ui/toast';
import type { DecisionChange } from '../../shared/briefing/version-diff';
import type { HandedOverDTO } from '../../shared/web-api';
import { changedText, goneText, type DecisionCarry } from './carry';
import { patchAnswer } from './draft';
import { handedLabel, handedNote } from './handover';
import { optionLabels } from './submit';
import { DECISION_CHANGE_LABEL } from './version-diff';

const TYPE_LABEL: Record<Decision['type'], string> = { single: '单选', multi: '多选', text: '填空' };

/** 多选的数量提示：至少 / 最多 / 范围。 */
export function multiLimitText(d: Decision): string | null {
  if (d.type !== 'multi') return null;
  const { min, max } = d;
  if (min !== null && max !== null) return min === max ? `选 ${min} 项` : `选 ${min}–${max} 项`;
  if (min !== null) return `至少选 ${min} 项`;
  if (max !== null) return `最多选 ${max} 项`;
  return null;
}

export interface DecisionCardProps {
  decision: Decision;
  /** 第几题（从 1 开始，见 decisionNumbers）；细项为 null，卡片上标「细」。 */
  index: number | null;
  answer: DecisionAnswer | undefined;
  editable: boolean;
  /** 沿用情况（沿用第几版、推荐已改、上一版的选项已经没有了、题目和上一版不同）；只读时为 null。 */
  carry: DecisionCarry | null;
  /** 和上一版比的变化（新增、题目改了、选项变了、推荐变了），已去掉沿用提示说过的（见 decisionTags）；没有时不传。 */
  changes?: readonly DecisionChange[];
  /** 提交「同意」时还没答：琥珀色环 + 一句提示。 */
  need: boolean;
  onChange: (decisionId: string, answer: DecisionAnswer | null) => void;
  /** 答完这题之后的去向：下一道还没答的题（见 nextUnanswered）；null 表示全部答完了，该去提交。 */
  next: NextTarget | null;
  /** viaKeyboard：用键盘（Enter/空格）触发的，跳过去后把焦点放进题目 */
  onNext: (decisionId: string, viaKeyboard: boolean) => void;
  onGoSubmit: (viaKeyboard: boolean) => void;
  /**
   * 按题提交时这题已经交给 Agent（见 HandedOverDTO）：答案按交出去的显示，锁住不能改，标「已交给 Agent」或「已交（第 N 版）」。
   * version 是正在看的这一版（判断是不是之前版本交的）。没交时不传。
   */
  handed?: { record: HandedOverDTO; version: number } | null;
  /** 细项展开着、还没作答也没写备注时：「收起」（收回成一行，不改就按推荐办）。别的情况不传。 */
  onCollapse?: (decisionId: string) => void;
  /** 要机主看一眼的细项：推荐和他上次见到的不一样、他以前答的没沿用上（见 shared/briefing/minor.ts）。没有时不传。 */
  notice?: string | null;
}

export interface NextTarget {
  id: string;
  /** 第几题（从 1 开始）；细项为 null。 */
  index: number | null;
  question: string;
  required: boolean;
}

/** 「第 3 题」；细项是「细项」。 */
function nthLabel(index: number | null): string {
  return index === null ? '细项' : `第 ${index} 题`;
}

export interface MinorRowProps {
  decision: Decision;
  /** 和上一版比的变化（新增、推荐变了……）：收起的时候也标出来，不能藏掉。 */
  changes?: readonly DecisionChange[];
  /** 能作答时按钮写「改」（填空题写「填写」），只读时写「展开」。 */
  editable: boolean;
  /**
   * 「按推荐」在这一页上成不成立：能作答、提交的结论是同意或要求修改时成立；否决、不归我管、先放着时写「没展开（推荐：…）」，
   * 和给 Agent 的说法一致。不传按成立。
   */
  applies?: boolean;
  /** viaKeyboard：用键盘（Enter/空格）触发的，展开后把焦点放进题目 */
  onOpen: (decisionId: string, viaKeyboard: boolean) => void;
}

/**
 * 正文里收起的细项：一行「细项：题干，按推荐：…」（填空题「不填就跳过」）和一个「改」。点开是完整的题目卡片。
 * id 和题目卡片相同（dec-<题目 id>），跳题、量位置照常找得到。
 */
export function MinorRow({ decision: d, changes, editable, applies = true, onOpen }: MinorRowProps) {
  const rec = d.recommended.length > 0 ? optionLabels(d, d.recommended) : null;
  const action = editable ? (d.type === 'text' ? '填写' : '改') : '展开';
  return (
    <div className="dec-mini" id={`dec-${d.id}`}>
      <span className="mini-text">
        <span className="mini-k">细项：</span>
        <span className="mini-q">{d.question}</span>
        {rec ? (
          <>
            {applies ? '，按推荐：' : '，没展开（推荐：'}
            <span className="mini-rec">
              <IconSparkle />
              {rec}
            </span>
            {applies ? null : '）'}
          </>
        ) : applies ? (
          '，不填就跳过'
        ) : (
          '，没展开'
        )}
      </span>
      {changes?.map((c) => (
        <span key={c} className={`chip vd-tag ${c === 'added' ? 'added' : 'changed'}`}>
          {DECISION_CHANGE_LABEL[c]}
        </span>
      ))}
      <button type="button" className="btn sm fill mini-open" aria-label={`${action}细项：${d.question}`} onClick={(e) => onOpen(d.id, e.detail === 0)}>
        {action}
      </button>
    </div>
  );
}

/**
 * 题目答完后卡片底部的去向：下一道没答的必答题；必答都答了，「去提交」排前面，还没答的可不答题排后面；全部答完只有「去提交」。
 * 不在选完时自动滚走：用户可能还要写备注或改选，由他点一下再走。
 */
function NextStep({ next, onNext, onGoSubmit }: Pick<DecisionCardProps, 'next' | 'onNext' | 'onGoSubmit'>) {
  const toNext = next ? (
    <button type="button" className={`btn sm${next.required ? '' : ' fill'} dn-btn`} onClick={(e) => onNext(next.id, e.detail === 0)}>
      <span className="dn-k">{next.required ? '下一题' : '下一题（可不答）'}</span>
      <span className="dn-q">
        {nthLabel(next.index)}：{next.question}
      </span>
      <IconCaretRight />
    </button>
  ) : null;
  const toSubmit =
    !next || !next.required ? (
      <button type="button" className="btn sm dn-btn dn-submit" onClick={(e) => onGoSubmit(e.detail === 0)}>
        {next ? '必答都答完了，去提交' : '全部答完了，去提交'}
        <IconCaretRight />
      </button>
    ) : null;
  return (
    <div className="dec-next">
      {toSubmit}
      {toNext}
    </div>
  );
}

/** 选择题卡片：单选 / 多选 / 自由填写，推荐项、推荐理由、「其他」、备注。 */
export function DecisionCard({ decision: d, index, answer, editable: canEdit, carry: carryIn, changes, need, onChange, next, onNext, onGoSubmit, handed = null, onCollapse, notice = null }: DecisionCardProps) {
  const toast = useToast();
  // 已经交给 Agent 的题：锁住，不再标沿用
  const editable = canEdit && !handed;
  const carry = handed ? null : carryIn;
  const [noteOpen, setNoteOpen] = useState(false);
  const selected = answer?.selected ?? [];
  const hasRec = d.recommended.length > 0;
  const limit = multiLimitText(d);
  const showNote = noteOpen || !!answer?.note;
  const carriedFrom = carry?.from ?? null;
  const gone = carry?.gone ?? null;
  const changed = carry?.changed ?? null;
  const minor = isMinor(d);
  // 细项展开后选的和推荐不一样：标出来（不展开就按推荐办，改了的要一眼看出改了）
  const offRec = minor && followsRecommendation(d, answer) === false;

  const set = (patch: Partial<DecisionAnswer>) => onChange(d.id, patchAnswer(d, answer, patch));

  const toggle = (optId: string, checked: boolean) => {
    if (d.type === 'single') {
      set({ selected: [optId] });
      return;
    }
    if (checked) {
      if (d.max !== null && selected.length >= d.max) {
        toast(`这道题最多选 ${d.max} 项`);
        return;
      }
      set({ selected: [...selected, optId] });
    } else {
      set({ selected: selected.filter((x) => x !== optId) });
    }
  };

  const inputType = d.type === 'single' ? 'radio' : 'checkbox';
  const options = d.type === 'text' ? [] : [...d.options.map((o) => ({ id: o.id, label: o.label, detail: o.detail }))];
  if (d.type !== 'text' && d.allowOther) options.push({ id: OTHER_OPTION_ID, label: '其他', detail: null });

  return (
    <div className={`dec${need ? ' need' : ''}${handed ? ' handed' : ''}${minor ? ' minor' : ''}`} id={`dec-${d.id}`}>
      <div className="dec-top">
        <span className="num" aria-hidden="true">
          {index ?? '细'}
        </span>
        <div className="dec-q">
          <span className="sr-only">{nthLabel(index)}：</span>
          {d.question}
        </div>
        {onCollapse ? (
          <button type="button" className="link-btn quiet minor-close" aria-label={`收起细项：${d.question}`} onClick={() => onCollapse(d.id)}>
            收起
          </button>
        ) : null}
      </div>
      <div className="dec-tags">
        <span className="chip">{TYPE_LABEL[d.type]}</span>
        <span className="chip">{minor ? (d.type === 'text' ? '细项，可不填' : '细项，不改就按推荐办') : d.required ? '必答' : '可不答'}</span>
        {limit ? <span className="chip">{limit}</span> : null}
        {hasRec ? (
          <span className="chip rec">
            <IconSparkle />
            推荐：{optionLabels(d, d.recommended)}
          </span>
        ) : null}
        {offRec ? <span className="chip outline rec-diff">和推荐不一样</span> : null}
        {handed ? <span className="chip handed-chip">{handedLabel(handed.record, handed.version)}</span> : null}
        {carriedFrom !== null ? <span className="chip outline carried">沿用第 {carriedFrom} 版</span> : null}
        {carry?.recChanged ? <span className="chip rec-changed">推荐已改</span> : null}
        {changes?.map((c) => (
          <span key={c} className={`chip vd-tag ${c === 'added' ? 'added' : 'changed'}`}>
            {DECISION_CHANGE_LABEL[c]}
          </span>
        ))}
      </div>

      {gone?.whole ? (
        <div className="gone-tip">
          <StatusMark kind="needs" />
          {goneText(gone)}
        </div>
      ) : null}

      {changed ? (
        <div className="gone-tip changed-tip">
          <StatusMark kind="needs" />
          {changedText(changed)}
        </div>
      ) : null}

      {notice ? (
        <div className="gone-tip changed-tip minor-notice">
          <StatusMark kind="needs" />
          {notice}
        </div>
      ) : null}

      {handed ? (
        <div className="handed-tip">
          <StatusMark kind="done" />
          {handedNote(handed.record, handed.version)}
        </div>
      ) : null}

      {need ? (
        <div className="need-tip">
          <StatusMark kind="needs" />
          这题还没答，答完才能「同意」
        </div>
      ) : null}

      {d.type === 'text' ? (
        <div className="opts">
          <textarea
            className="input"
            aria-label={d.question}
            placeholder={d.placeholder ?? (editable ? '写下你的回答' : '')}
            value={answer?.text ?? ''}
            maxLength={ANSWER_TEXT_MAX_CHARS}
            disabled={!editable}
            onChange={(e) => set({ text: e.target.value })}
          />
        </div>
      ) : (
        <div className="opts" role={d.type === 'single' ? 'radiogroup' : 'group'} aria-label={d.question}>
          {options.map((o) => {
            const on = selected.includes(o.id);
            const isRec = d.recommended.includes(o.id);
            const full = d.type === 'multi' && !on && d.max !== null && selected.length >= d.max;
            const cls = ['opt'];
            if (on) cls.push('sel');
            if (isRec) cls.push('is-rec');
            if (full && editable) cls.push('full');
            return (
              <label key={o.id} className={cls.join(' ')}>
                <input
                  className="opt-input"
                  type={inputType}
                  name={`d-${d.id}`}
                  value={o.id}
                  checked={on}
                  disabled={!editable}
                  onChange={(e) => toggle(o.id, e.target.checked)}
                />
                <span className={`opt-box ${inputType}`} aria-hidden="true">
                  {/* 多选框里的对勾：选中时由 CSS 显示，尺寸和线宽见 .opt-box svg */}
                  {inputType === 'checkbox' ? <IconCheck /> : null}
                </span>
                <span className="opt-main">
                  <span className="ol">{o.label}</span>
                  {o.detail ? <span className="od">{o.detail}</span> : null}
                  {o.id === OTHER_OPTION_ID && on ? (
                    <input
                      className="input other-input"
                      aria-label="其他：写下你的方案"
                      placeholder="写下你的方案"
                      value={answer?.other ?? ''}
                      maxLength={ANSWER_TEXT_MAX_CHARS}
                      disabled={!editable}
                      onChange={(e) => set({ other: e.target.value })}
                    />
                  ) : null}
                </span>
                {isRec ? (
                  <span className="opt-rec">
                    <IconSparkle />
                    推荐
                  </span>
                ) : null}
              </label>
            );
          })}
        </div>
      )}

      {d.reason ? (
        <div className="reason">
          <IconSparkle />
          <span>推荐理由：{d.reason}</span>
        </div>
      ) : null}
      {carriedFrom !== null && !gone?.whole ? <div className="prev-ans">答案沿用第 {carriedFrom} 版，可以直接修改。</div> : null}
      {gone && !gone.whole ? <div className="prev-ans">{goneText(gone)}。</div> : null}

      {editable ? (
        <div className="dec-end">
          <div className="dec-foot">
            {hasRec ? (
              <button type="button" className="link-btn" onClick={() => set({ selected: [...d.recommended] })}>
                <IconSparkle />
                按推荐选
              </button>
            ) : null}
            {!answer?.note ? (
              <button type="button" className="link-btn quiet" aria-expanded={noteOpen} onClick={() => setNoteOpen((v) => !v)}>
                {noteOpen ? '收起备注' : '+ 备注'}
              </button>
            ) : null}
          </div>
          {showNote ? (
            <textarea
              className="input note"
              aria-label="给这道题的备注"
              placeholder="给这道题的备注"
              value={answer?.note ?? ''}
              maxLength={ANSWER_TEXT_MAX_CHARS}
              autoFocus={noteOpen && !answer?.note}
              onChange={(e) => {
                setNoteOpen(true);
                set({ note: e.target.value });
              }}
            />
          ) : null}
          {isDecisionAnswered(d, answer) ? <NextStep next={next} onNext={onNext} onGoSubmit={onGoSubmit} /> : null}
        </div>
      ) : answer?.note ? (
        <div className="note-ro">备注：{answer.note}</div>
      ) : null}
    </div>
  );
}
