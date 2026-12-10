/**
 * 细项（minor: true）在批阅页上的纯函数：编号、收起、概要卡和确认框的说法，以及进度、按题提交、「全部按推荐」、跳题怎么对待细项。
 * 没有细项的页面，这些函数的结果和以前一样（各自原有的测试守着）。
 */
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { DecisionAnswer, ReviewAnswers } from '../../shared/briefing/types';
import type { HandoverDTO } from '../../shared/web-api';
import { applyRecommended, recommendedTargets, type CarryMap } from './carry';
import { handoverPlan, handoverProgress } from './handover';
import { collapsedMinors, decisionNumbers, minorRecapText, minorSummaryText } from './minor';
import { lastDecision, nextUnanswered, previousDecision } from './navigation';
import { diffSummary } from './version-diff';

/** 两道主要的题 a、c，两道单选细项 b、d，一道填空细项 e（顺序 a b c d e）。 */
const SOURCE = [
  '---',
  'title: t',
  'summary: s',
  '---',
  '',
  '```decision\nid: a\nquestion: 甲？\ntype: single\noptions: [一, 二]\nrecommended: 一\n```',
  '',
  '```decision\nid: b\nquestion: 乙？\ntype: single\noptions: [一, 二]\nrecommended: 二\nminor: true\n```',
  '',
  '```decision\nid: c\nquestion: 丙？\ntype: single\noptions: [一, 二]\nrecommended: 一\nrequired: false\n```',
  '',
  '```decision\nid: d\nquestion: 丁？\ntype: multi\noptions: [一, 二, 三]\nrecommended: [一, 二]\nminor: true\n```',
  '',
  '```decision\nid: e\nquestion: 戊？\ntype: text\nminor: true\n```',
  '',
].join('\n');
const decisions = parseBriefing(SOURCE).decisions;
const ids = (ds: { id: string }[]) => ds.map((d) => d.id);

function ans(selected: string[], extra: Partial<DecisionAnswer> = {}): DecisionAnswer {
  return { selected, other: null, text: null, note: null, ...extra };
}

function handed(...decided: string[]): HandoverDTO {
  return {
    decisions: Object.fromEntries(decided.map((id) => [id, { version: 1, batch: 1, submittedAt: '2026-12-01T00:00:00Z', collectedAt: null, answer: ans(['o1']) }])),
    batches: 1,
    uncollected: 1,
  };
}

const NO_CARRY: CarryMap = {};

it('夹具：a、c 是主要的题，b、d、e 是细项，细项都不必答', () => {
  expect(decisions.map((d) => [d.id, d.minor, d.required])).toEqual([
    ['a', false, true],
    ['b', true, false],
    ['c', false, false],
    ['d', true, false],
    ['e', true, false],
  ]);
});

describe('decisionNumbers', () => {
  it('主要的题按出现顺序 1、2……，细项为 null', () => {
    expect([...decisionNumbers(decisions)]).toEqual([
      ['a', 1],
      ['b', null],
      ['c', 2],
      ['d', null],
      ['e', null],
    ]);
  });
});

describe('collapsedMinors：正文里收起的细项', () => {
  it('没作答的细项收起；作答过、只写了备注、点开过、已交的不收；普通题从不收', () => {
    expect([...collapsedMinors(decisions, {}, new Set(), null, NO_CARRY)]).toEqual(['b', 'd', 'e']);
    const answers: ReviewAnswers = { b: ans(['o1']), e: ans([], { note: '用默认的' }), a: ans(['o1']) };
    expect([...collapsedMinors(decisions, answers, new Set(), null, NO_CARRY)]).toEqual(['d']);
    expect([...collapsedMinors(decisions, {}, new Set(['d']), null, NO_CARRY)]).toEqual(['b', 'e']);
    expect([...collapsedMinors(decisions, {}, new Set(), handed('b'), NO_CARRY)]).toEqual(['d', 'e']);
  });

  it('上一版的答案出了问题（选项没了、题目改了）：展开给机主看一眼', () => {
    const carry: CarryMap = {
      b: { from: null, recChanged: false, gone: { version: 1, labels: ['三'], whole: true }, changed: null },
      d: { from: null, recChanged: false, gone: null, changed: { version: 1, kind: 'choice', items: ['旧'] } },
    };
    expect([...collapsedMinors(decisions, {}, new Set(), null, carry)]).toEqual(['e']);
  });
});

describe('概要卡和确认框的说法', () => {
  it('另有 N 项细节；没有主要的题时说「有」', () => {
    expect(minorSummaryText(3, true)).toBe('另有 3 项细节，不改就按推荐办');
    expect(minorSummaryText(1, false)).toBe('有 1 项细节，不改就按推荐办');
  });

  it('确认框：同意、要求修改时说按推荐办（填空的不填）；否决只说没展开；作答过、已交的不算；没有时为 null', () => {
    expect(minorRecapText(decisions, {}, null, 'approve')).toBe('2 项没展开，按推荐办；1 项填空没展开，不填');
    expect(minorRecapText(decisions, { b: ans(['o1']) }, null, 'revise')).toBe('1 项没展开，按推荐办；1 项填空没展开，不填');
    expect(minorRecapText(decisions, {}, handed('d'), 'approve')).toBe('1 项没展开，按推荐办；1 项填空没展开，不填');
    expect(minorRecapText(decisions, {}, null, 'reject')).toBe('3 项没展开');
    const all: ReviewAnswers = { b: ans(['o1']), d: ans(['o1']), e: ans([], { text: '写了' }) };
    expect(minorRecapText(decisions, all, null, 'approve')).toBeNull();
  });
});

describe('进度和按题提交', () => {
  it('「已交 x/y」：y 只算主要的题和已经交了的细项', () => {
    expect(handoverProgress(decisions, handed('a'))).toEqual({ done: 1, total: 2, left: 1 });
    expect(handoverProgress(decisions, handed('a', 'b'))).toEqual({ done: 2, total: 3, left: 1 });
    expect(handoverProgress(decisions, null)).toEqual({ done: 0, total: 2, left: 2 });
  });

  it('「先交已答的 N 题」：交完至少还要剩一道主要的题；只剩没作答的细项时不给（直接给整页结论）', () => {
    const one = handoverPlan(decisions, { a: ans(['o1']) }, null);
    expect(ids(one.ready)).toEqual(['a']);
    expect(one).toMatchObject({ left: 1, available: true });
    // 两道主要的题都答了，剩下的都是没作答的细项
    const both = handoverPlan(decisions, { a: ans(['o1']), c: ans(['o2']) }, null);
    expect(both).toMatchObject({ left: 0, available: false });
    // 展开作答过的细项可以一起交
    const withMinor = handoverPlan(decisions, { a: ans(['o1']), b: ans(['o1']) }, null);
    expect(ids(withMinor.ready)).toEqual(['a', 'b']);
    expect(withMinor.available).toBe(true);
  });
});

describe('「全部按推荐」', () => {
  it('没答的细项不算（本来就按推荐办）；推荐已改的沿用细项照样改', () => {
    expect(ids(recommendedTargets(decisions, {}, NO_CARRY))).toEqual(['a', 'c']);
    const carry: CarryMap = { d: { from: 1, recChanged: true, gone: null, changed: null } };
    const answers: ReviewAnswers = { d: ans(['o3'], { carriedFrom: 1 }) };
    expect(ids(recommendedTargets(decisions, answers, carry))).toEqual(['a', 'c', 'd']);
    const r = applyRecommended(decisions, {}, NO_CARRY);
    expect(r.touched).toEqual(['a', 'c']);
    expect(Object.keys(r.answers).sort()).toEqual(['a', 'c']);
  });
});

describe('跳题：收起的细项跳过', () => {
  const skip = new Set(['b', 'd', 'e']);

  it('下一题', () => {
    expect(nextUnanswered(decisions, {}, null, undefined, skip)?.id).toBe('a');
    expect(nextUnanswered(decisions, { a: ans(['o1']) }, 'a', undefined, skip)?.id).toBe('c');
    expect(nextUnanswered(decisions, { a: ans(['o1']), c: ans(['o1']) }, 'c', undefined, skip)).toBeNull();
    // 点开了的细项照常是一道可不答的题
    expect(nextUnanswered(decisions, { a: ans(['o1']), c: ans(['o1']) }, 'c', undefined, new Set(['b', 'e']))?.id).toBe('d');
  });

  it('上一题、最后一题', () => {
    expect(previousDecision(decisions, 'c', skip)?.id).toBe('a');
    expect(previousDecision(decisions, 'a', skip)).toBeNull();
    expect(previousDecision(decisions, 'e', skip)?.id).toBe('c');
    expect(lastDecision(decisions, skip)?.id).toBe('c');
    expect(lastDecision(decisions)?.id).toBe('e');
    expect(lastDecision(decisions, new Set(ids(decisions)))).toBeNull();
  });
});

describe('这一版改了什么：题号和卡片上的一样', () => {
  it('主要的题按主要的题编号，细项按题干说', () => {
    const toc = parseBriefing(SOURCE).toc;
    const parts = diffSummary(
      {
        base: 1,
        sections: [],
        decisions: [
          { id: 'c', changes: ['recommended'] },
          { id: 'd', changes: ['recommended'] },
          { id: 'e', changes: ['added'] },
        ],
        removedDecisions: [],
        header: [],
      },
      toc,
      decisions,
    );
    expect(parts.map((p) => (typeof p === 'string' ? p : p.text)).join('')).toBe('和第 1 版比：第 2 题的推荐变了，细项「丁？」的推荐变了，新增细项「戊？」');
  });
});
