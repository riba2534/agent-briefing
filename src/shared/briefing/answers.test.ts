import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ANSWER_TEXT_MAX_CHARS, countRequired, isDecisionAnswered, validateAnswers } from './answers';
import { parseBriefing } from './parse';
import type { Decision, DecisionAnswer, ReviewAnswers } from './types';

const example = parseBriefing(readFileSync(new URL('./fixtures/example.md', import.meta.url), 'utf8'));
const byId = (id: string): Decision => example.decisions.find((d) => d.id === id)!;
const storage = byId('storage'); // single，allow_other
const retention = byId('retention'); // single
const notify = byId('notify'); // multi，非必答
const extra = byId('extra'); // text，非必答

/** 多选、带 min/max 的题。 */
const limited = parseBriefing(
  '---\ntitle: t\nsummary: s\n---\n```decision\nid: pick\nquestion: 选几个？\ntype: multi\noptions: [甲, 乙, 丙, 丁]\nmin: 2\nmax: 3\n```\n',
).decisions[0]!;

function answer(partial: Partial<DecisionAnswer>): DecisionAnswer {
  return { selected: [], other: null, text: null, note: null, ...partial };
}

describe('isDecisionAnswered', () => {
  it('选择题：selected 非空；选了其他时 other 也要非空', () => {
    expect(isDecisionAnswered(storage, undefined)).toBe(false);
    expect(isDecisionAnswered(storage, answer({}))).toBe(false);
    expect(isDecisionAnswered(storage, answer({ selected: ['s3'] }))).toBe(true);
    expect(isDecisionAnswered(storage, answer({ selected: ['_other'], other: '  ' }))).toBe(false);
    expect(isDecisionAnswered(storage, answer({ selected: ['_other'], other: '放到 U 盘' }))).toBe(true);
    expect(isDecisionAnswered(notify, answer({ selected: ['o1', 'o2'] }))).toBe(true);
  });

  it('text 题：text 去掉空白后非空', () => {
    expect(isDecisionAnswered(extra, answer({ text: ' \n ' }))).toBe(false);
    expect(isDecisionAnswered(extra, answer({ text: '/etc/caddy' }))).toBe(true);
    expect(isDecisionAnswered(extra, answer({ selected: ['o1'] }))).toBe(false);
  });
});

describe('countRequired', () => {
  it('只数必答题', () => {
    expect(countRequired(example.decisions, {})).toEqual({ answered: 0, total: 2 });
    const answers: ReviewAnswers = {
      storage: answer({ selected: ['nas'] }),
      notify: answer({ selected: ['o1'] }),
      extra: answer({ text: '无' }),
    };
    expect(countRequired(example.decisions, answers)).toEqual({ answered: 1, total: 2 });
    answers.retention = answer({ selected: ['o2'] });
    expect(countRequired(example.decisions, answers)).toEqual({ answered: 2, total: 2 });
  });

  it('不读原型上的属性', () => {
    const d = { ...retention, id: 'constructor' };
    expect(countRequired([d], {})).toEqual({ answered: 0, total: 1 });
  });
});

describe('validateAnswers', () => {
  const decisions = [...example.decisions, limited];

  it('合法答案没有问题', () => {
    const answers: ReviewAnswers = {
      storage: answer({ selected: ['_other'], other: '放到 U 盘', note: '先试一周' }),
      retention: answer({ selected: ['o2'] }),
      notify: answer({}),
      extra: answer({ text: '/etc/caddy' }),
      pick: answer({ selected: ['o1', 'o3'] }),
    };
    expect(validateAnswers(decisions, answers)).toEqual([]);
    expect(validateAnswers(decisions, {})).toEqual([]);
  });

  const cases: Array<[string, ReviewAnswers, string]> = [
    ['未知题目 id', { nope: answer({ selected: ['o1'] }) }, 'answers.nope'],
    ['未知选项 id', { retention: answer({ selected: ['o9'] }) }, 'answers.retention'],
    ['single 选了两个', { retention: answer({ selected: ['o1', 'o2'] }) }, 'answers.retention'],
    ['multi 超出 max', { pick: answer({ selected: ['o1', 'o2', 'o3', 'o4'] }) }, 'answers.pick'],
    ['multi 少于 min', { pick: answer({ selected: ['o1'] }) }, 'answers.pick'],
    ['没开 allow_other 却选了其他', { retention: answer({ selected: ['_other'], other: 'x' }) }, 'answers.retention'],
    ['text 题带 selected', { extra: answer({ selected: ['o1'], text: 'x' }) }, 'answers.extra'],
    ['selected 重复', { notify: answer({ selected: ['o1', 'o1'] }) }, 'answers.notify'],
    ['note 超长', { storage: answer({ selected: ['s3'], note: 'x'.repeat(ANSWER_TEXT_MAX_CHARS + 1) }) }, 'answers.storage'],
    ['other 超长', { storage: answer({ selected: ['_other'], other: '长'.repeat(ANSWER_TEXT_MAX_CHARS + 1) }) }, 'answers.storage'],
    ['text 超长', { extra: answer({ text: 'x'.repeat(ANSWER_TEXT_MAX_CHARS + 1) }) }, 'answers.extra'],
  ];
  it.each(cases)('%s', (_, answers, field) => {
    const issues = validateAnswers(decisions, answers);
    expect(issues.length).toBe(1);
    expect(issues[0]).toMatchObject({ code: 'invalid_answers', field });
  });

  it('长度刚好 4000 字不算超长（按字计）', () => {
    const answers = { extra: answer({ text: '😀'.repeat(ANSWER_TEXT_MAX_CHARS) }) };
    expect(validateAnswers(decisions, answers)).toEqual([]);
  });

  it('草稿模式不检查 min，其余照常', () => {
    expect(validateAnswers(decisions, { pick: answer({ selected: ['o1'] }) }, { draft: true })).toEqual([]);
    expect(validateAnswers(decisions, { pick: answer({ selected: ['o1', 'o2', 'o3', 'o4'] }) }, { draft: true }).length).toBe(1);
  });

  it('一次返回全部问题', () => {
    const issues = validateAnswers(decisions, {
      nope: answer({}),
      retention: answer({ selected: ['o1', 'o9', '_other'] }),
      extra: answer({ selected: ['o1'] }),
    });
    expect(issues.map((i) => i.field)).toEqual([
      'answers.nope',
      'answers.retention', // 未知选项
      'answers.retention', // 没开其他
      'answers.retention', // 单选多个
      'answers.extra',
    ]);
  });

  it('请求体里的错误类型', () => {
    const bad = (v: unknown) => validateAnswers(decisions, v as ReviewAnswers);
    expect(bad(null)).toEqual([expect.objectContaining({ code: 'invalid_answers', field: 'answers' })]);
    expect(bad([])).toEqual([expect.objectContaining({ field: 'answers' })]);
    expect(bad({ retention: 'o1' })).toEqual([expect.objectContaining({ field: 'answers.retention' })]);
    expect(bad({ retention: { selected: 'o1' } })).toEqual([expect.objectContaining({ field: 'answers.retention' })]);
    expect(bad({ retention: { selected: [1] } })).toEqual([expect.objectContaining({ field: 'answers.retention' })]);
    expect(bad({ retention: { selected: ['o1'], note: 5 } })).toEqual([expect.objectContaining({ field: 'answers.retention' })]);
    // 缺省字段按空处理
    expect(bad({ retention: { selected: ['o1'] } })).toEqual([]);
    // carriedFrom：不写、null 或正整数
    expect(bad({ retention: { selected: ['o1'], carriedFrom: 2 }, storage: { selected: [], carriedFrom: null } })).toEqual([]);
    for (const v of [0, -1, 1.5, '2', true, Number.NaN]) {
      expect(bad({ retention: { selected: ['o1'], carriedFrom: v } })).toEqual([
        expect.objectContaining({ code: 'invalid_answers', field: 'answers.retention', message: expect.stringContaining('carriedFrom') }),
      ]);
    }
    expect(bad(JSON.parse('{"__proto__": {"selected": []}}'))).toEqual([expect.objectContaining({ field: 'answers.__proto__' })]);
  });
});
