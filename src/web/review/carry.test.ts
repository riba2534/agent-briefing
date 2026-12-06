import { describe, expect, it } from 'vitest';
import { followsRecommendation } from '../../shared/briefing/answers';
import type { Decision, DecisionAnswer, ReviewAnswers } from '../../shared/briefing/types';
import type { PreviousReviewDTO } from '../../shared/web-api';
import {
  applyRecommended,
  appliedRecommendedMessage,
  carryByDecision,
  decisionCarry,
  goneChoice,
  goneText,
  isRecChanged,
  recommendationChanged,
  recommendedTargets,
} from './carry';

function decision(over: Partial<Decision> & Pick<Decision, 'id' | 'type'>): Decision {
  return {
    question: `${over.id}？`,
    options:
      over.type === 'text'
        ? []
        : [
            { id: 'a', label: 'A', detail: null },
            { id: 'b', label: 'B', detail: null },
            { id: 'c', label: 'C', detail: null },
          ],
    recommended: [],
    reason: null,
    allowOther: false,
    required: true,
    min: null,
    max: null,
    placeholder: null,
    line: 1,
    blockId: 'b1',
    ...over,
  };
}

const ans = (selected: string[], extra: Partial<DecisionAnswer> = {}): DecisionAnswer => ({ selected, other: null, text: null, note: null, ...extra });
const carried = (selected: string[], extra: Partial<DecisionAnswer> = {}) => ans(selected, { carriedFrom: 1, ...extra });

// 当前（第 2 版）的题目：storage 的推荐从 b 改成了 a；retention、notify 的推荐没变；free 没有推荐
const storage = decision({ id: 'storage', type: 'single', recommended: ['a'], allowOther: true });
const retention = decision({ id: 'retention', type: 'single', recommended: ['b'] });
const notify = decision({ id: 'notify', type: 'multi', recommended: ['a', 'b'], required: false });
const free = decision({ id: 'free', type: 'single' });
const extra = decision({ id: 'extra', type: 'text', required: false });
const decisions = [storage, retention, notify, free, extra];

const names = { a: 'A', b: 'B', c: 'C' };
function prev(over: Partial<PreviousReviewDTO> = {}): PreviousReviewDTO {
  return {
    version: 1,
    answers: {},
    comment: '',
    submitted: true,
    decisions: {
      storage: { recommended: ['b'], options: names },
      retention: { recommended: ['b'], options: names },
      notify: { recommended: ['b', 'a'], options: names },
      free: { recommended: [], options: names },
    },
    ...over,
  };
}

describe('followsRecommendation：和服务端 followed_recommendation 一致', () => {
  it('单选看选中的是否在推荐里，多选看集合相同；没推荐、没答、填空题为 null', () => {
    expect(followsRecommendation(storage, ans(['a']))).toBe(true);
    expect(followsRecommendation(storage, ans(['b']))).toBe(false);
    expect(followsRecommendation(storage, ans(['_other'], { other: '放 NAS' }))).toBe(false);
    expect(followsRecommendation(decision({ id: 's2', type: 'single', recommended: ['a', 'b'] }), ans(['b']))).toBe(true);
    expect(followsRecommendation(notify, ans(['b', 'a']))).toBe(true);
    expect(followsRecommendation(notify, ans(['a']))).toBe(false);
    expect(followsRecommendation(notify, ans(['a', 'b', 'c']))).toBe(false);
    expect(followsRecommendation(free, ans(['a']))).toBeNull();
    expect(followsRecommendation(storage, undefined)).toBeNull();
    expect(followsRecommendation(storage, ans(['_other'], { other: '  ' }))).toBeNull();
    expect(followsRecommendation(extra, { selected: [], other: null, text: 'x', note: null })).toBeNull();
  });
});

describe('推荐已改', () => {
  it('recommendationChanged：和上一版的推荐比（按集合）；上一版没有这题按变了处理，拿不到上一版按没变处理', () => {
    expect(recommendationChanged(storage, prev())).toBe(true);
    expect(recommendationChanged(retention, prev())).toBe(false);
    expect(recommendationChanged(notify, prev())).toBe(false);
    expect(recommendationChanged(storage, prev({ decisions: {} }))).toBe(true);
    expect(recommendationChanged(storage, null)).toBe(false);
  });

  it('推荐变了、沿用的答案没采纳新推荐：推荐已改', () => {
    expect(isRecChanged(storage, carried(['b']), prev())).toBe(true);
    expect(decisionCarry(storage, carried(['b']), prev())).toEqual({ from: 1, recChanged: true, gone: null });
  });

  it('推荐变了、但沿用的答案正好是新推荐：不算', () => {
    expect(isRecChanged(storage, carried(['a']), prev())).toBe(false);
  });

  it('推荐没变、用户上一版就没选推荐（有意的选择）：只标沿用，不算推荐已改', () => {
    expect(isRecChanged(retention, carried(['a']), prev())).toBe(false);
    expect(decisionCarry(retention, carried(['a']), prev())).toEqual({ from: 1, recChanged: false, gone: null });
  });

  it('这一版亲手改过（没有 carriedFrom）：不算', () => {
    expect(isRecChanged(storage, ans(['b']), prev())).toBe(false);
    expect(decisionCarry(storage, ans(['b']), prev())).toEqual({ from: null, recChanged: false, gone: null });
  });

  it('上一版没有这道题：按推荐变了处理；拿不到上一版（只有本机旧草稿）：不标推荐已改，「全部按推荐」也不改它', () => {
    expect(isRecChanged(retention, carried(['a']), prev({ decisions: {} }))).toBe(true);
    expect(isRecChanged(retention, carried(['a']), null)).toBe(false);
  });

  it('没有推荐的题、填空题、沿用的答案其实没答（只剩备注）：不算', () => {
    expect(isRecChanged(free, carried(['a']), prev())).toBe(false);
    expect(isRecChanged(extra, { selected: [], other: null, text: 'x', note: null, carriedFrom: 1 }, prev())).toBe(false);
    expect(isRecChanged(storage, carried([], { note: '备注' }), prev())).toBe(false);
  });
});

describe('「全部按推荐」改哪些题', () => {
  const answers: ReviewAnswers = {
    storage: carried(['b'], { note: '之前的备注' }), // 沿用、推荐已改 → 改
    retention: carried(['a']), // 沿用、推荐没变、有意不按推荐 → 不动
    // notify 没答 → 改
    free: carried(['c']), // 没有推荐 → 不动
  };

  it('推荐变了：可用，只改没答的和推荐已改的沿用题', () => {
    const carry = carryByDecision(decisions, answers, prev());
    expect(recommendedTargets(decisions, answers, carry).map((d) => d.id)).toEqual(['storage', 'notify']);
    const r = applyRecommended(decisions, answers, carry);
    expect(r.touched).toEqual(['storage', 'notify']);
    expect(r.changed).toBe(1);
    // 按推荐选好、保留备注、去掉沿用标记；其他题原样
    expect(r.answers).toEqual({ ...answers, storage: ans(['a'], { note: '之前的备注' }), notify: ans(['a', 'b']) });
    expect(appliedRecommendedMessage(r.touched.length, r.changed)).toBe('已按推荐选好 2 题，其中 1 题是推荐已改的沿用答案');
  });

  it('亲手改过的不动：同样的答案没有 carriedFrom 时不在要改的题里', () => {
    const mine = { ...answers, storage: ans(['b']), notify: ans(['c']) };
    const carry = carryByDecision(decisions, mine, prev());
    expect(recommendedTargets(decisions, mine, carry)).toEqual([]);
    expect(applyRecommended(decisions, mine, carry)).toEqual({ answers: mine, touched: [], changed: 0 });
    expect(appliedRecommendedMessage(0, 0)).toBe('有推荐的题都已经答过了');
  });

  it('推荐都没变：只改没答的题', () => {
    const same = prev({ decisions: { ...prev().decisions, storage: { recommended: ['a'], options: names } } });
    const carry = carryByDecision(decisions, answers, same);
    expect(recommendedTargets(decisions, answers, carry).map((d) => d.id)).toEqual(['notify']);
    const r = applyRecommended(decisions, answers, carry);
    expect(r.changed).toBe(0);
    expect(appliedRecommendedMessage(r.touched.length, r.changed)).toBe('已按推荐选好 1 题，可以逐个改');
  });

  it('上一版缺这道题：按推荐变了处理，沿用而没采纳推荐的也改', () => {
    const missing = prev({ decisions: { storage: { recommended: ['b'], options: names } } });
    const carry = carryByDecision(decisions, answers, missing);
    expect(recommendedTargets(decisions, answers, carry).map((d) => d.id)).toEqual(['storage', 'retention', 'notify']);
  });

  it('只读时（carry 为空）照旧只看没答的题', () => {
    expect(recommendedTargets(decisions, answers, {}).map((d) => d.id)).toEqual(['notify']);
  });
});

describe('上一版选的选项这一版已经没有了', () => {
  // 第 1 版的 storage 有选项 nas（家里的 NAS），第 2 版删掉了
  const before = (answers: ReviewAnswers, over: Partial<PreviousReviewDTO> = {}) =>
    prev({
      answers,
      decisions: {
        storage: { recommended: ['b'], options: { ...names, nas: '家里的 NAS' } },
        notify: { recommended: ['a'], options: { ...names, sms: '发短信' } },
      },
      ...over,
    });

  it('选项全部消失：按没答处理并给出原因（预填时这道题已经被去掉）', () => {
    const p = before({ storage: ans(['nas']) });
    const g = goneChoice(storage, undefined, p);
    expect(g).toEqual({ version: 1, labels: ['家里的 NAS'], whole: true });
    expect(goneText(g!)).toBe('第 1 版选的「家里的 NAS」这一版已经没有了，需要重新选');
    expect(decisionCarry(storage, undefined, p)).toEqual({ from: null, recChanged: false, gone: { version: 1, labels: ['家里的 NAS'], whole: true } });
    // 只剩备注沿用过来：仍然是没答
    expect(goneChoice(storage, carried([], { note: '备注' }), p)?.whole).toBe(true);
    // 答了之后不再说明
    expect(goneChoice(storage, ans(['a']), p)).toBeNull();
  });

  it('多选只丢了一部分：沿用的答案没改过时说明已去掉；改过之后不再说明', () => {
    const p = before({ notify: ans(['a', 'sms']) });
    const g = goneChoice(notify, carried(['a']), p);
    expect(g).toEqual({ version: 1, labels: ['发短信'], whole: false });
    expect(goneText(g!)).toBe('第 1 版选的「发短信」这一版已经没有了，已去掉');
    expect(goneChoice(notify, ans(['a', 'b']), p)).toBeNull();
  });

  it('不再允许「其他」也算；取不到选项名时显示选项 id；版本号按上一版答案的沿用来源', () => {
    const noOther = decision({ id: 'storage', type: 'single', recommended: ['a'] });
    expect(goneChoice(noOther, undefined, before({ storage: ans(['_other'], { other: '放 U 盘' }) }))?.labels).toEqual(['其他：放 U 盘']);
    expect(goneChoice(storage, undefined, before({ storage: ans(['old']) }))?.labels).toEqual(['old']);
    expect(goneChoice(storage, undefined, before({ storage: ans(['old']) }, { decisions: {} }))?.labels).toEqual(['old']);
    expect(goneChoice(storage, undefined, before({ storage: ans(['nas'], { carriedFrom: 1 }) }, { version: 3 }))?.version).toBe(1);
    expect(goneChoice(storage, undefined, before({ storage: ans(['nas']) }, { version: 3 }))?.version).toBe(3);
  });

  it('选项都还在、上一版没答这题、填空题、拿不到上一版：没有说明', () => {
    expect(goneChoice(storage, undefined, before({ storage: ans(['a']) }))).toBeNull();
    expect(goneChoice(storage, undefined, before({}))).toBeNull();
    expect(goneChoice(extra, undefined, before({ extra: ans(['nas']) }))).toBeNull();
    expect(goneChoice(storage, undefined, null)).toBeNull();
  });
});
