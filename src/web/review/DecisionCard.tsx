import { useState } from 'react';
import { OTHER_OPTION_ID, type Decision, type DecisionAnswer } from '../../shared/briefing/types';
import { ANSWER_TEXT_MAX_CHARS, isDecisionAnswered } from '../../shared/briefing/answers';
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
  /** 第几题（从 1 开始）。 */
  index: number;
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
}

export interface NextTarget {
  id: string;
  /** 第几题（从 1 开始）。 */
  index: number;
  question: string;
  required: boolean;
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
        第 {next.index} 题：{next.question}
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
export function DecisionCard({ decision: d, index, answer, editable: canEdit, carry: carryIn, changes, need, onChange, next, onNext, onGoSubmit, handed = null }: DecisionCardProps) {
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
    <div className={`dec${need ? ' need' : ''}${handed ? ' handed' : ''}`} id={`dec-${d.id}`}>
      <div className="dec-top">
        <span className="num" aria-hidden="true">
          {index}
        </span>
        <div className="dec-q">
          <span className="sr-only">第 {index} 题：</span>
          {d.question}
        </div>
      </div>
      <div className="dec-tags">
        <span className="chip">{TYPE_LABEL[d.type]}</span>
        <span className="chip">{d.required ? '必答' : '可不答'}</span>
        {limit ? <span className="chip">{limit}</span> : null}
        {hasRec ? (
          <span className="chip rec">
            <IconSparkle />
            推荐：{optionLabels(d, d.recommended)}
          </span>
        ) : null}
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
