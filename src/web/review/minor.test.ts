/**
 * 细项（minor: true）在批阅页上的纯函数：编号、收起、概要卡和确认框的说法，以及进度、按题提交、「全部按推荐」、跳题怎么对待细项。
 * 没有细项的页面，这些函数的结果和以前一样（各自原有的测试守着）。
 */
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { DecisionAnswer, ReviewAnswers } from '../../shared/briefing/types';
import type { HandoverDTO, PreviousReviewDTO } from '../../shared/web-api';
import { applyRecommended, recommendedTargets, type CarryMap } from './carry';
import { handoverPlan, handoverProgress } from './handover';
import { attentionMinors, attentionText, canCollapseMinor, collapsedMinors, decisionNumbers, minorNotices, minorRecapText, minorSummaryText, pendingMinorText } from './minor';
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
const NO_IDS: ReadonlySet<string> = new Set();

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
    expect([...collapsedMinors(decisions, {}, new Set(), null, NO_IDS)]).toEqual(['b', 'd', 'e']);
    const answers: ReviewAnswers = { b: ans(['o1']), e: ans([], { note: '用默认的' }), a: ans(['o1']) };
    expect([...collapsedMinors(decisions, answers, new Set(), null, NO_IDS)]).toEqual(['d']);
    expect([...collapsedMinors(decisions, {}, new Set(['d']), null, NO_IDS)]).toEqual(['b', 'e']);
    expect([...collapsedMinors(decisions, {}, new Set(), handed('b'), NO_IDS)]).toEqual(['d', 'e']);
  });

  it('上一版的答案出了问题（选项没了、题目改了）：要看一眼，不收起', () => {
    const carry: CarryMap = {
      b: { from: null, recChanged: false, gone: { version: 1, labels: ['三'], whole: true }, changed: null },
      d: { from: null, recChanged: false, gone: null, changed: { version: 1, kind: 'choice', items: ['旧'] } },
    };
    const attention = attentionMinors(decisions, null, carry, new Map());
    expect([...attention]).toEqual(['b', 'd']);
    expect([...collapsedMinors(decisions, {}, new Set(), null, attention)]).toEqual(['e']);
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

describe('要机主看一眼的细项（推荐变了、他以前答过）', () => {
  /** 第 version 版的批阅：b 的推荐和选项、各题答案。 */
  function prev(version: number, over: { bRec?: string[]; bOptions?: Record<string, string>; answers?: ReviewAnswers; submitted?: boolean } = {}): PreviousReviewDTO {
    return {
      version,
      answers: over.answers ?? {},
      comment: '',
      submitted: over.submitted ?? true,
      decisions: {
        a: { question: '甲？', recommended: ['o1'], options: { o1: '一', o2: '二' } },
        b: { question: '乙？', recommended: over.bRec ?? ['o2'], options: over.bOptions ?? { o1: '一', o2: '二' } },
        e: { question: '戊？', recommended: [], options: {} },
      },
    };
  }

  it('推荐和上次见到的不一样：recommendation_changed，写明当时和现在；推荐没变、主要的题、作答过的都没有', () => {
    const n = minorNotices(decisions, {}, prev(1, { bRec: ['o1'] }));
    expect([...n]).toEqual([['b', { reason: 'recommendation_changed', version: 1, before: ['一'] }]]);
    expect(attentionText(decisions[1]!, NO_CARRY, n)).toBe('推荐和第 1 版不同：当时是「一」，现在是「二」');
    expect(minorNotices(decisions, {}, prev(1)).size).toBe(0);
    expect(minorNotices(decisions, { b: ans(['o1']) }, prev(1, { bRec: ['o1'] })).size).toBe(0);
    // 推荐的选项 id 没变、名字改了也算变了
    expect(minorNotices(decisions, {}, prev(1, { bOptions: { o1: '一', o2: '贰' } })).get('b')?.reason).toBe('recommendation_changed');
  });

  it('中间那一版只是草稿、推荐和现在一样：还和最近提交过的那一版比（lastSubmitted）', () => {
    const p = { ...prev(2, { submitted: false }), lastSubmitted: { version: 1, answers: {}, decisions: prev(1, { bRec: ['o1'] }).decisions } };
    expect(minorNotices(decisions, {}, p).get('b')).toEqual({ reason: 'recommendation_changed', version: 1, before: ['一'] });
  });

  it('他以前答过、这一版没沿用上：previous_answer，写他当时选的、填的；新加的细项没有', () => {
    const n = minorNotices(decisions, {}, prev(1, { bOptions: { o1: '一', o2: '二', o3: '三' }, answers: { b: ans(['o3']), e: ans([], { text: '写过的前缀' }) } }));
    expect(n.get('b')).toEqual({ reason: 'previous_answer', version: 1, before: ['三'] });
    expect(n.get('e')).toEqual({ reason: 'previous_answer', version: 1, before: ['写过的前缀'] });
    expect(attentionText(decisions[1]!, NO_CARRY, n)).toBe('第 1 版你选的「三」这一版没有沿用上，不改就按现在的推荐办');
    expect(attentionText(decisions[4]!, NO_CARRY, n)).toBe('第 1 版你填的「写过的前缀」这一版没有沿用上，不再填就是不填');
    const fresh = { ...prev(1), decisions: { a: prev(1).decisions.a! } };
    expect(minorNotices(decisions, {}, fresh).size).toBe(0);
  });

  it('attentionMinors：原因之一成立就算（含沿用的答案推荐已改），已交的不算；它们不收起、不算进「细节」一行', () => {
    const notices = minorNotices(decisions, {}, prev(1, { bRec: ['o1'] }));
    const carry: CarryMap = { d: { from: 1, recChanged: true, gone: null, changed: null } };
    const attention = attentionMinors(decisions, null, carry, notices);
    expect([...attention]).toEqual(['b', 'd']);
    expect(attentionText(decisions[3]!, carry, notices)).toBe('推荐已改为 一、二');
    expect([...attentionMinors(decisions, handed('b'), carry, notices)]).toEqual(['d']);
    expect([...collapsedMinors(decisions, {}, new Set(), null, attention)]).toEqual(['e']);
    expect(minorRecapText(decisions, {}, null, 'approve', attention)).toBe('1 项填空没展开，不填');
  });

  it('确认框里要看一眼却没作答的细项：同意、要求修改写将按哪一项办，否决只说没展开', () => {
    expect(pendingMinorText(decisions[1]!, 'approve')).toBe('没改，按推荐办：二');
    expect(pendingMinorText(decisions[1]!, 'revise')).toBe('没改，按推荐办：二');
    expect(pendingMinorText(decisions[1]!, 'reject')).toBe('没展开（推荐：二）');
    expect(pendingMinorText(decisions[4]!, 'approve')).toBe('没填');
  });

  it('概要卡那一行：结论不是同意、要求修改时不说按推荐办', () => {
    expect(minorSummaryText(2, true, false)).toBe('另有 2 项细节');
  });
});

describe('一侧没有推荐、收起按钮', () => {
  /** 第 1 版的批阅：b 的推荐（可以没有）、e 当时是带推荐的单选。 */
  function prevV1(bRec: string[], eAsSingle = false): PreviousReviewDTO {
    return {
      version: 1,
      answers: {},
      comment: '',
      submitted: true,
      decisions: {
        b: { question: '乙？', recommended: bRec, options: { o1: '一', o2: '二' } },
        ...(eAsSingle ? { e: { question: '戊？', recommended: ['o1'], options: { o1: 'zstd', o2: 'gzip' } } } : {}),
      },
    };
  }

  it('上一版这道题没有推荐、这一版有：要看一眼，说「当时没有推荐，现在是…」，before 为空数组', () => {
    const n = minorNotices(decisions, {}, prevV1([]));
    expect(n.get('b')).toEqual({ reason: 'recommendation_changed', version: 1, before: [] });
    expect(attentionText(decisions[1]!, NO_CARRY, n)).toBe('推荐和第 1 版不同：当时没有推荐，现在是「二」');
  });

  it('这一版是没有推荐的填空细项、上一版有推荐：不提示（不展开就是不答，推荐替不了他做决定）', () => {
    expect(minorNotices(decisions, {}, prevV1(['o2'], true)).has('e')).toBe(false);
  });

  it('canCollapseMinor：点开过、没作答的给收起；要看一眼的、作答过的、已交的、没点开的不给', () => {
    const b = decisions[1]!;
    const opened = new Set(['b']);
    expect(canCollapseMinor(b, undefined, opened, NO_IDS, null)).toBe(true);
    expect(canCollapseMinor(b, undefined, opened, new Set(['b']), null)).toBe(false);
    expect(canCollapseMinor(b, ans(['o1']), opened, NO_IDS, null)).toBe(false);
    expect(canCollapseMinor(b, undefined, opened, NO_IDS, handed('b'))).toBe(false);
    expect(canCollapseMinor(b, undefined, NO_IDS, NO_IDS, null)).toBe(false);
    expect(canCollapseMinor(decisions[0]!, undefined, new Set(['a']), NO_IDS, null)).toBe(false);
  });
});
