import { useState } from 'react';
import { OTHER_OPTION_ID, type Decision, type DecisionAnswer } from '../../shared/briefing/types';
import { ANSWER_TEXT_MAX_CHARS } from '../../shared/briefing/answers';
import { IconSparkle } from '../components/icons';
import { StatusMark } from '../ui/StatusChip';
import { useToast } from '../ui/toast';
import { patchAnswer } from './draft';
import { optionLabels } from './submit';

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
  /** 答案沿用自第几版；null 表示不是沿用的。 */
  carriedFrom: number | null;
  /** 提交「同意」时还没答：琥珀色环 + 一句提示。 */
  need: boolean;
  onChange: (decisionId: string, answer: DecisionAnswer | null) => void;
}

/** 多选框里的对勾（选中时由 CSS 显示）。 */
function BoxCheck() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M3.6 8.3l2.8 2.8 6-6.2" />
    </svg>
  );
}

/** 选择题卡片：单选 / 多选 / 自由填写，推荐项、推荐理由、「其他」、备注。 */
export function DecisionCard({ decision: d, index, answer, editable, carriedFrom, need, onChange }: DecisionCardProps) {
  const toast = useToast();
  const [noteOpen, setNoteOpen] = useState(false);
  const selected = answer?.selected ?? [];
  const hasRec = d.recommended.length > 0;
  const limit = multiLimitText(d);
  const showNote = noteOpen || !!answer?.note;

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
    <div className={`dec${need ? ' need' : ''}`} id={`dec-${d.id}`}>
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
        {carriedFrom !== null ? <span className="chip outline carried">沿用上一版</span> : null}
      </div>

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
                  {inputType === 'checkbox' ? <BoxCheck /> : null}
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
      {carriedFrom !== null ? <div className="prev-ans">答案沿用第 {carriedFrom} 版，可以直接修改。</div> : null}

      {editable ? (
        <>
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
        </>
      ) : answer?.note ? (
        <div className="note-ro">备注：{answer.note}</div>
      ) : null}
    </div>
  );
}
