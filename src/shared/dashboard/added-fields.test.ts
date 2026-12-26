/**
 * 第一版之后加的字段：旧快照照常显示、指纹不变，写错只提醒不拒收；两个截止分开、父子去重、等你定按发布方的先后。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { askDeadlines, buildModel, deadlinesOf, homeProject, materialFacts, orderAsks, taskGroup, type Ask } from './model';
import { deadlineEnd, deadlineText, dueLabel } from './time';
import type { DashboardPageRef } from './web';
import { DASHBOARD_SECTIONS, type DashboardData, type DashboardEntry } from './types';
import { normalizeSnapshot, RANK_MAX, TEXT_MAX, validateSnapshot } from './validate';

type Json = Record<string, any>;

/** 第一版发布方发的快照：没有任何后加的字段，也没有 verifications 这一节。 */
const LEGACY: Json = {
  schema_version: 1,
  projects: [{ id: 'p', name: '示例项目', stage: '验证', summary: '界面验证通过', next: '检查报表', due_at: '2026-01-31T18:00:00+08:00' }],
  tasks: [
    { id: 'a', project_id: 'p', title: '报表核验', state: 'running', summary: '在核对', next: '检查报表', updated_at: '2026-01-15T09:56:00+08:00', blocked_by: ['b'] },
    { id: 'b', project_id: 'p', title: '等样本', state: 'waiting', waiting_for: '同事给样本', next_check_at: '2026-01-16T10:00:00+08:00' },
  ],
  events: [{ id: 'e', project_id: 'p', task_id: 'a', kind: 'result', at: '2026-01-15T09:56:00+08:00', title: '界面验证通过', detail: '测试记录已核实' }],
  decisions: [{ id: 'd', project_id: 'p', task_id: 'a', title: '用哪一版', summary: '两版都能用', recommendation: '用新的', impact: '晚一天', due_at: '2026-01-20T12:00:00+08:00', state: 'open' }],
  commitments: [{ id: 'c', project_id: 'p', title: '月底前给出报表', due_at: '2026-01-31T18:00:00+08:00', actor: '你', next: '备好就提醒' }],
  agenda: [{ id: 'g', title: '过一遍报表', starts_at: '2026-01-15T15:00:00+08:00' }],
  actions: [{ id: 'x', project_id: 'p', title: '回复留言', kind: '回复', object: '留言', authority: '允许回答用法', state: 'done', at: '2026-01-15T08:20:00+08:00' }],
  health: { state: 'ok', issues: [] },
};

const base = (over: Json = {}): Json => ({ ...structuredClone(LEGACY), ...over });
const model = (over: Json) => buildModel(normalizeSnapshot(base(over)));
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const ids = (list: readonly { id: string }[]) => list.map((x) => x.id);

describe('旧快照', () => {
  it('没有后加的字段和 verifications 也零问题、零提醒；规范化出来没有多出任何键', () => {
    const r = validateSnapshot(LEGACY);
    expect(r.ok && r.warnings).toEqual([]);
    const { verifications, ...rest } = normalizeSnapshot(LEGACY);
    expect(verifications).toEqual([]);
    expect(sha(JSON.stringify(rest))).toBe('d48a41d794462d05');
  });

  it('实质变化的指纹和第一版逐字相同：升级网站不会把看过的条目全部标成「新」', () => {
    const d = normalizeSnapshot(LEGACY);
    expect(DASHBOARD_SECTIONS.filter((s) => s !== 'verifications').map((s) => sha(d[s].map((x: DashboardData[typeof s][number]) => materialFacts(s, x)).join('\n')))).toEqual([
      '6461acce63a6b644',
      'eaaf99d72721865a',
      'c0c0ad048b02f142',
      'e7f5fcbde96aeb47',
      '3eeadac128a67ad6',
      '6eb42bcbf283351a',
      '0d3969dfb839b39b',
    ]);
  });
});

describe('后加的字段', () => {
  it('写错只提醒、当没写，整份照收；写太长的截到上限', () => {
    const raw = base({
      tasks: [
        { ...LEGACY.tasks[0], parent_id: 7, stage: { a: 1 }, waiting_kind: 'someone', also: 'p', decision_due_at: '明天', due_precision: 'day', last_result: '长'.repeat(TEXT_MAX + 5) },
        LEGACY.tasks[1],
      ],
      decisions: [{ ...LEGACY.decisions[0], priority_rank: 0, is_focus: 'yes', due_precision: 'hour', question: '  用哪一版？ ', reason: '' }],
      verifications: { a: 1 },
    });
    const r = validateSnapshot(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings.map((w) => [w.code, w.field])).toEqual([
      ['ignored_value', 'data.tasks[0].decision_due_at'],
      ['ignored_value', 'data.tasks[0].parent_id'],
      ['ignored_value', 'data.tasks[0].stage'],
      ['ignored_value', 'data.tasks[0].last_result'],
      ['ignored_value', 'data.tasks[0].waiting_kind'],
      ['ignored_value', 'data.tasks[0].also'],
      ['ignored_value', 'data.decisions[0].due_precision'],
      ['ignored_value', 'data.decisions[0].priority_rank'],
      ['ignored_value', 'data.decisions[0].is_focus'],
      ['ignored_value', 'data.verifications'],
    ]);
    // 没写对应的时间时，精度没有意义，不留也不提醒
    expect(Object.keys(r.data.tasks[0]!)).not.toEqual(expect.arrayContaining(['parent_id', 'stage', 'waiting_kind', 'also', 'due_precision', 'decision_due_at']));
    expect(r.data.tasks[0]!.last_result).toHaveLength(TEXT_MAX);
    expect(r.data.decisions[0]).toMatchObject({ question: '用哪一版？', title: '用哪一版' });
    expect(r.data.decisions[0]).not.toHaveProperty('reason');
  });

  it('先后只收 1 起的整数', () => {
    const rank = (v: unknown) => normalizeSnapshot(base({ decisions: [{ ...LEGACY.decisions[0], priority_rank: v }] })).decisions[0]!.priority_rank;
    expect([1, RANK_MAX, 0, -1, 1.5, '1', RANK_MAX + 1, null].map(rank)).toEqual([1, RANK_MAX, undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it('效果验证里坏的一条只丢它自己：没有标题、编号重复、链接不安全的', () => {
    const v = (id: string, over: Json = {}) => ({ id, title: '有没有效果', state: 'due', ...over });
    const r = validateSnapshot(base({ verifications: [v('1'), v('1'), v('2', { title: '' }), v('3', { evidence: [{ label: 'x', url: 'javascript:alert(1)' }] }), 5, v('4', { due_at: '2026-01-20' }), v('5')] }));
    expect(r.ok && ids(r.data.verifications)).toEqual(['1', '5']);
    expect(r.ok && r.warnings.map((w) => w.field)).toEqual([1, 2, 3, 4, 5].map((i) => `data.verifications[${i}]`));
  });

  it('also 里不在清单里的项目提醒一句，别的照用', () => {
    const r = validateSnapshot(base({ tasks: [{ ...LEGACY.tasks[0], also: ['p', 'typo'] }, LEGACY.tasks[1]], decisions: [{ ...LEGACY.decisions[0], also: ['nope'] }] }));
    expect(r.ok && r.warnings.map((w) => [w.code, w.field])).toEqual([['unknown_project', 'data.tasks[0].also'], ['unknown_project', 'data.decisions[0].also']]);
    expect(r.ok && r.data.tasks[0]!.also).toEqual(['p', 'typo']);
  });

  it('旧字段还是照旧严格：待决定的 due_at 不带时区仍然拒收', () => {
    const r = validateSnapshot(base({ decisions: [{ ...LEGACY.decisions[0], due_at: '2026-01-20' }] }));
    expect(r.ok).toBe(false);
  });

  it('只改先后、重点、归类、复查时间不算实质变化；问题、理由、建议的变化、最晚决定时间算', () => {
    const d = (over: Json) => materialFacts('decisions', normalizeSnapshot(base({ decisions: [{ ...LEGACY.decisions[0], ...over }] })).decisions[0]!);
    const before = d({});
    for (const over of [{ priority_rank: 2 }, { is_focus: true }, { also: ['q'] }, { next_check_at: '2026-01-16T10:00:00Z' }]) expect(d(over), JSON.stringify(over)).toBe(before);
    for (const over of [{ question: '用哪一版？' }, { reason: '更快' }, { previous_recommendation: '用旧的' }, { change_reason: '旧的停了' }, { decision_due_at: '2026-01-19T10:00:00Z' }]) expect(d(over), JSON.stringify(over)).not.toBe(before);
    const t = (over: Json) => materialFacts('tasks', normalizeSnapshot(base({ tasks: [{ ...LEGACY.tasks[0], ...over }] })).tasks[0]!);
    for (const over of [{ waiting_kind: 'date' }, { parent_id: 'b' }, { deliverable_id: 'x/1' }]) expect(t(over), JSON.stringify(over)).toBe(t({}));
    for (const over of [{ stage: '待验证' }, { last_result: '交了一版' }, { can_prepare: '先写草稿' }]) expect(t(over), JSON.stringify(over)).not.toBe(t({}));
  });

  it('截止的时间没变，只变成只有日期、变成估的，或者反过来：算实质变化；把默认的说法补写出来不算', () => {
    const dues = { due_at: '2026-01-31T00:00:00+08:00', decision_due_at: '2026-01-30T00:00:00+08:00' };
    for (const name of ['tasks', 'decisions'] as const) {
      const f = (over: Json) => materialFacts(name, normalizeSnapshot(base({ [name]: [{ ...LEGACY[name][0], ...dues, ...over }] }))[name][0]!);
      for (const which of ['due', 'decision_due']) {
        for (const over of [{ [`${which}_precision`]: 'day' }, { [`${which}_basis`]: 'estimated' }]) expect(f(over), `${name} ${JSON.stringify(over)}`).not.toBe(f({}));
        for (const over of [{ [`${which}_precision`]: 'minute' }, { [`${which}_basis`]: 'stated' }]) expect(f(over), `${name} ${JSON.stringify(over)}`).toBe(f({}));
      }
    }
  });
});

describe('截止', () => {
  const now = new Date('2026-01-15T10:00:00+08:00');
  const at = (iso: string, over: Json = {}) => ({ at: iso, ...over });

  it('只有日期的不说钟点，北京时间那一天过完才算逾期', () => {
    const day = (iso: string, decide = false) => dueLabel(at(iso, { day: true }), now, decide);
    expect(day('2026-01-15T00:00:00+08:00')).toEqual({ text: '今天截止', soon: true, overdue: false });
    expect(day('2026-01-15T00:00:00+08:00', true)?.text).toBe('今天要定');
    expect(day('2026-01-14T23:59:59+08:00')).toEqual({ text: '已逾期 1 天', soon: true, overdue: true });
    // 同一个北京日期，用 UTC 写也一样
    expect(day('2026-01-14T16:00:00Z')?.text).toBe('今天截止');
    expect(deadlineEnd(at('2026-01-15T00:00:00+08:00', { day: true }))).toBe(Date.parse('2026-01-15T23:59:59.999+08:00'));
    expect(deadlineText(at('2026-01-14T16:00:00Z', { day: true, estimated: true }))).toBe('2026-01-15，估的');
  });

  it('最晚要本人定的说法和业务截止不同；估的写「预计」', () => {
    const say = (iso: string, decide: boolean, over: Json = {}) => dueLabel(at(iso, over), now, decide)?.text;
    expect(say('2026-01-15T18:00:00+08:00', true)).toBe('今天 18:00 前要定');
    expect(say('2026-01-18T18:00:00+08:00', true)).toBe('3 天内要定');
    expect(say('2026-01-15T09:00:00+08:00', true)).toBe('已过 09:00，还没定');
    expect(say('2026-01-13T09:00:00+08:00', true)).toBe('过了 2 天还没定');
    expect(say('2026-01-18T18:00:00+08:00', false, { estimated: true })).toBe('预计 3 天后截止');
    expect(say('2026-01-15T18:00:00+08:00', false, { estimated: true })).toBe('预计今天 18:00 截止');
    expect(say('2026-01-13T09:00:00+08:00', false, { estimated: true })).toBe('已过预计的时间 2 天');
  });

  it('两个截止早的在前；下次复查不算截止；待决定没写的那一个用任务的', () => {
    const d = normalizeSnapshot(
      base({
        tasks: [{ ...LEGACY.tasks[0], due_at: '2026-01-31T18:00:00+08:00', next_check_at: '2026-01-15T11:00:00+08:00' }],
        decisions: [
          { id: 'd1', title: '一', task_id: 'a', decision_due_at: '2026-01-20T10:00:00+08:00', next_check_at: '2026-01-15T11:00:00+08:00' },
          { id: 'd2', title: '二', next_check_at: '2026-01-15T11:00:00+08:00' },
        ],
      }),
    );
    const { asks, tasks } = buildModel(d);
    expect(asks.map(({ ask }) => [ask.id, askDeadlines(ask, tasks).map((x) => [x.kind, x.at.slice(0, 10)])])).toEqual([
      ['d1', [['decision', '2026-01-20'], ['due', '2026-01-31']]],
      ['d2', []],
    ]);
    expect(deadlinesOf(d.tasks[0]!)).toHaveLength(1);
  });
});

describe('等你定的先后', () => {
  const ask = (id: string, over: Partial<DashboardEntry> = {}): Ask => ({
    kind: 'decision',
    id,
    project_id: null,
    entry: { ...normalizeSnapshot(base()).decisions[0]!, id, task_id: null, due_at: null, ...over },
    target: null,
    covers: [],
  });
  const plan = (id: string): Ask => ({ kind: 'plan', id, project_id: null, plan: { id, slug: null, title: id, type: 'plan', item: null, approval: null }, target: { id, answered: false } });
  const order = (...asks: Ask[]) => ids(orderAsks(asks, (a) => a, new Map()));
  const jan = (day: number) => `2026-01-${day}T10:00:00.000Z`;

  it('写了先后的照它排，哪怕截止更晚；同一名次按截止、再按原来的先后', () => {
    expect(order(ask('c', { priority_rank: 3, due_at: jan(16) }), ask('a', { priority_rank: 1 }), ask('b', { priority_rank: 2, due_at: jan(30) }))).toEqual(['a', 'b', 'c']);
    expect(order(ask('x', { priority_rank: 1 }), ask('y', { priority_rank: 1, due_at: jan(20) }), ask('z', { priority_rank: 1 }))).toEqual(['y', 'x', 'z']);
  });

  it('都没写先后（旧快照）：截止早的在前，没写截止的照快照的先后', () => {
    expect(order(ask('n1'), ask('b', { due_at: jan(20) }), ask('n2'), ask('a', { decision_due_at: jan(18), due_at: jan(30) }))).toEqual(['a', 'b', 'n1', 'n2']);
  });

  it('没写先后、有截止的插到比它早到期的后面，没有截止的在最后；一件也不丢', () => {
    const ranked = [ask('r1', { priority_rank: 1, due_at: jan(17) }), ask('r2', { priority_rank: 2, due_at: jan(25) }), ask('r3', { priority_rank: 3 })];
    expect(order(plan('p'), ask('mid', { due_at: jan(20) }), ask('first', { due_at: jan(16) }), ...ranked)).toEqual(['first', 'r1', 'mid', 'r2', 'r3', 'p']);
    expect(order(ask('u', { due_at: jan(20) }), ask('f', { priority_rank: 1, is_focus: true }), ask('g', { priority_rank: 2 }))).toEqual(['f', 'u', 'g']);
  });

  it('跨项目排成一列，件数和各项目加起来一样；只有项目等待、没有任务的也在，挂在它的项目上', () => {
    const m = model({
      projects: [{ id: 'p', name: '一' }, { id: 'q', name: '二' }],
      decisions: [
        { id: 'd1', project_id: 'p', title: '一', priority_rank: 2 },
        { id: 'd2', project_id: 'q', title: '只等项目', priority_rank: 1 },
        { id: 'd3', title: '不属于项目', priority_rank: 3 },
      ],
    });
    expect(m.asks.map((x) => [x.ask.id, x.project.id])).toEqual([['d2', 'q'], ['d1', 'p'], ['d3', null]]);
    expect(m.totals.needsYou).toBe(3);
  });
});

describe('父子任务', () => {
  const t = (id: string, state: string, over: Json = {}) => ({ id, title: id, state, project_id: 'p', ...over });
  const quiet = { decisions: [], events: [], agenda: [], commitments: [], actions: [] };

  it('有没做完的子项时父项只当标题，数的是各份；都做完了，父项自己算一件', () => {
    const m = model({ ...quiet, tasks: [t('top', 'running'), t('one', 'delivered', { parent_id: 'top' }), t('two', 'running', { parent_id: 'top' }), t('three', 'done', { parent_id: 'top' })] });
    expect(m.totals.active).toBe(1);
    expect([...m.headings]).toEqual(['top']);
    expect(ids(m.families.children.get('top')!)).toEqual(['one', 'two', 'three']);
    const done = model({ ...quiet, tasks: [t('top', 'running'), t('one', 'done', { parent_id: 'top' })] });
    expect([done.totals.active, done.headings.size]).toEqual([1, 0]);
  });

  it('多层都归到最上面那件；父项不在、指向自己、成环、在别的项目里的按独立一件', () => {
    const m = model({
      ...quiet,
      projects: [{ id: 'p', name: '一' }, { id: 'q', name: '二' }],
      tasks: [t('a', 'running'), t('b', 'running', { parent_id: 'a' }), t('c', 'running', { parent_id: 'b' }), t('lost', 'running', { parent_id: 'nope' }), t('self', 'running', { parent_id: 'self' }), t('x', 'running', { parent_id: 'y' }), t('y', 'running', { parent_id: 'x' }), t('far', 'running', { parent_id: 'a', project_id: 'q' }), t('near', 'running', { parent_id: 'a', project_id: null })],
    });
    expect([...m.families.parent].map(([k, v]) => [k, v.id])).toEqual([['b', 'a'], ['c', 'a'], ['near', 'a']]);
    expect(ids(m.byId.get('p')!.tasks)).toContain('near');
    // 只有 a 是标题，其余 8 件各算一件
    expect(m.totals.active).toBe(8);
  });

  it('上面还挂着别的项目的事：归到同一个项目里最上面那件，不因为更上一层在别处就认不出来', () => {
    const m = model({
      ...quiet,
      projects: [{ id: 'p', name: '一' }, { id: 'q', name: '二' }],
      tasks: [t('a', 'running'), t('b', 'running', { parent_id: 'a', project_id: 'q' }), t('c', 'running', { parent_id: 'b', project_id: 'q' }), t('d', 'running', { parent_id: 'c', project_id: null }), t('e', 'running', { parent_id: 'd', project_id: 'q' })],
    });
    expect([...m.families.parent].map(([k, v]) => [k, v.id])).toEqual([['c', 'b'], ['d', 'b'], ['e', 'b']]);
    expect([m.byId.get('p')!.groups.active.length, m.byId.get('q')!.groups.active.length]).toEqual([1, 3]);
  });

  it('写了项目、但不在清单里的：和提醒里说的一样按独立事项算，不跟父项；没写的照样跟着上面一层', () => {
    const at = (...tasks: Json[]) => {
      const m = model({ ...quiet, projects: [{ id: 'p', name: '一' }], tasks });
      return [Object.fromEntries([...m.tasks.values()].map((x) => [x.id, homeProject(x, m)])), Object.fromEntries([...m.families.parent].map(([k, v]) => [k, v.id])), m.byId.get('p')?.groups.active.length ?? 0];
    };
    const [top, none, lost] = [t('top', 'running'), { project_id: null }, { project_id: 'nope' }];
    expect(at(top, t('kid', 'running', { parent_id: 'top', ...none }))).toEqual([{ top: 'p', kid: 'p' }, { kid: 'top' }, 1]);
    expect(at(top, t('kid', 'running', { parent_id: 'top', ...lost }))).toEqual([{ top: 'p', kid: null }, {}, 1]);
    // 中间隔着一层没写的
    expect(at(top, t('mid', 'running', { parent_id: 'top', ...none }), t('kid', 'running', { parent_id: 'mid', ...lost }))).toEqual([{ top: 'p', mid: 'p', kid: null }, { mid: 'top' }, 1]);
    // 写错的是中间那层：下面没写的跟着它，不越过它去跟最上面的
    expect(at(top, t('mid', 'running', { parent_id: 'top', ...lost }), t('kid', 'running', { parent_id: 'mid', ...none }))).toEqual([{ top: 'p', mid: null, kid: null }, { kid: 'mid' }, 1]);
    // 项目清单缺了一个，父子还是一件事
    expect(at(t('top', 'running', lost), t('kid', 'running', { parent_id: 'top', ...lost }))).toEqual([{ top: null, kid: null }, { kid: 'top' }, 0]);
  });

  it('你已经处理过、等 Agent 更新的：项目不再写「等你决定」，说它现在真实的样子', () => {
    const page: DashboardPageRef = { id: 'pg_1', slug: 'plan', title: '方案', type: 'plan', status: 'reviewed' };
    const lead = (tasks: Json[]) => buildModel(normalizeSnapshot(base({ ...quiet, tasks, decisions: [{ id: 'd', title: '定哪个', project_id: 'p', task_id: 'one', page: 'plan' }] })), { plan: page }).byId.get('p')!;
    const only = lead([t('one', 'needs_you')]);
    expect([only.asks, only.answered.length, only.lead]).toEqual([[], 1, 'quiet']);
    expect(lead([t('one', 'needs_you'), t('two', 'running')]).lead).toBe('active');
  });

  it('待决定没写项目时跟着它的任务，指着父项、子项、独立一件都一样；写了的照它写的', () => {
    const m = model({
      ...quiet,
      projects: [{ id: 'p', name: '一' }, { id: 'q', name: '二' }],
      tasks: [t('top', 'running'), t('part', 'running', { parent_id: 'top' }), t('solo', 'running')],
      decisions: [...['top', 'part', 'solo'].map((id) => ({ id: `d-${id}`, title: id, task_id: id })), { id: 'd-q', title: '另一个项目的', project_id: 'q', task_id: 'solo' }, { id: 'd-none', title: '没有任务' }],
    });
    expect(Object.fromEntries(m.asks.map((x) => [x.ask.id, x.project.id]))).toEqual({ 'd-top': 'p', 'd-part': 'p', 'd-solo': 'p', 'd-q': 'q', 'd-none': null });
  });

  it('同一件事不重复问：下面有一份在问，父项不单列；决定指着父项，盖住没有单独决定的子项，并写出盖住了哪几份', () => {
    const tasks = [t('top', 'needs_you'), t('one', 'needs_you', { parent_id: 'top' }), t('two', 'needs_you', { parent_id: 'top' })];
    expect(model({ ...quiet, tasks }).asks.map((x) => x.ask.id)).toEqual(['one', 'two']);
    const one = model({ ...quiet, tasks, decisions: [{ id: 'd', title: '定哪份', project_id: 'p', task_id: 'one' }] });
    expect(one.asks.map((x) => x.ask.id)).toEqual(['d', 'two']);
    const top = model({ ...quiet, tasks, decisions: [{ id: 'd', title: '整件怎么定', project_id: 'p', task_id: 'top' }] });
    expect(top.asks.map((x) => [x.ask.id, x.ask.kind === 'decision' && ids(x.ask.covers)])).toEqual([['d', ['one', 'two']]]);
  });

  it('一条代表了别的几份：它们的截止也算它的，逾期的不会因为被代表就排到后面', () => {
    const far = Array.from({ length: 3 }, (_, i) => ({ id: `x${i}`, title: `x${i}`, project_id: 'p', due_at: '2026-03-01T10:00:00+08:00' }));
    const due = (m: ReturnType<typeof model>, id: string) => askDeadlines(m.asks.find((x) => x.ask.id === id)!.ask, m.tasks).map((d) => [d.kind, d.at.slice(0, 10)]);
    // 决定指着父项，下面一份昨天就该定了
    const child = { ...t('one', 'needs_you', { parent_id: 'top' }), decision_due_at: '2026-01-14T10:00:00+08:00' };
    const top = model({ ...quiet, tasks: [t('top', 'needs_you'), child], decisions: [...far, { id: 'd', title: '整件怎么定', project_id: 'p', task_id: 'top' }] });
    expect([top.asks[0]!.ask.id, due(top, 'd')]).toEqual(['d', [['decision', '2026-01-14']]]);
    // 决定自己写了更晚的，取早的那个
    const own = model({ ...quiet, tasks: [t('top', 'needs_you'), child], decisions: [{ id: 'd', title: '整件怎么定', project_id: 'p', task_id: 'top', decision_due_at: '2026-01-20T10:00:00+08:00' }] });
    expect(due(own, 'd')).toEqual([['decision', '2026-01-14']]);
    // 反过来：下面一份在问，父项的截止算它的，只算一次
    const parts = model({ ...quiet, tasks: [{ ...t('top', 'needs_you'), due_at: '2026-01-14T10:00:00+08:00' }, t('one', 'needs_you', { parent_id: 'top' }), t('two', 'needs_you', { parent_id: 'top' })], decisions: far });
    expect([parts.asks.map((x) => x.ask.id), due(parts, 'one'), due(parts, 'two')]).toEqual([['one', 'x0', 'x1', 'x2', 'two'], [['due', '2026-01-14']], []]);
  });

  it('估的更早时，来源写明的那个也留着：真逾期不会被「预计」盖掉；估的更晚就不用再说', () => {
    const deadlines = (own: Json, part: Json) => {
      const m = model({ ...quiet, tasks: [t('top', 'needs_you'), t('one', 'needs_you', { parent_id: 'top', ...part })], decisions: [{ id: 'd', title: '整件怎么定', project_id: 'p', task_id: 'top', ...own }] });
      return askDeadlines(m.asks[0]!.ask, m.tasks).map((d) => [d.kind, d.at.slice(8, 10), d.estimated === true]);
    };
    const due = (day: number, estimated = false) => ({ due_at: `2026-01-${day}T10:00:00+08:00`, ...(estimated ? { due_basis: 'estimated' } : {}) });
    expect(deadlines(due(13), due(10, true))).toEqual([['due', '10', true], ['due', '13', false]]);
    expect(deadlines(due(10, true), due(13))).toEqual([['due', '10', true], ['due', '13', false]]);
    expect(deadlines(due(13), due(20, true))).toEqual([['due', '13', false]]);
    // 同一刻的只说写明的那个
    expect(deadlines(due(13, true), due(13))).toEqual([['due', '13', false]]);
    expect(deadlines(due(13), due(13, true))).toEqual([['due', '13', false]]);
  });

  it('你处理过、等更新的那一条只代表它自己的任务：父项、下面别的几份还在等你的照样列出来', () => {
    const page: DashboardPageRef = { id: 'pg_1', slug: 'plan', title: '方案', type: 'plan', status: 'reviewed' };
    const asks = (task_id: string) =>
      buildModel(normalizeSnapshot(base({ ...quiet, tasks: [t('top', 'needs_you'), t('one', 'needs_you', { parent_id: 'top' })], decisions: [{ id: 'd', title: '定哪个', project_id: 'p', task_id, page: 'plan' }] })), { plan: page }).asks.map((x) => x.ask.id);
    expect(asks('one')).toEqual(['top']);
    expect(asks('top')).toEqual(['one']);
  });

  it('项目里的先后和总的一列一样', () => {
    const m = model({
      ...quiet,
      projects: [{ id: 'p', name: '一' }, { id: 'q', name: '二' }],
      tasks: [],
      decisions: [
        { id: 'r1', title: 'r1', project_id: 'p', priority_rank: 1 },
        { id: 'r2', title: 'r2', project_id: 'q', priority_rank: 2, due_at: '2026-01-16T10:00:00+08:00' },
        { id: 'x', title: 'x', project_id: 'p', due_at: '2026-01-18T10:00:00+08:00' },
      ],
    });
    expect([m.asks.map((x) => x.ask.id), ids(m.byId.get('p')!.asks)]).toEqual([['r1', 'r2', 'x'], ['r1', 'x']]);
  });

  it('父项自己在等你、下面没有一份在问：仍然单独算一件；父项结了、子项还在等你也不丢', () => {
    const alone = model({ ...quiet, tasks: [t('top', 'needs_you'), t('one', 'running', { parent_id: 'top' })] });
    expect([alone.asks.map((x) => x.ask.id), alone.headings.size, alone.totals]).toEqual([['top'], 0, { needsYou: 1, active: 1, blocked: 0, waiting: 0 }]);
    expect(model({ ...quiet, tasks: [t('top', 'done'), t('one', 'needs_you', { parent_id: 'top' })] }).asks.map((x) => x.ask.id)).toEqual(['one']);
    expect(model({ ...quiet, tasks: [t('top', 'done')], decisions: [{ id: 'd', title: '收尾怎么定', project_id: 'p', task_id: 'top' }] }).asks.map((x) => x.ask.id)).toEqual(['d']);
  });
});

describe('在等', () => {
  it('写了等谁的算在等，哪怕还挂着依赖；等你的那种不算进「等你定」', () => {
    const m = model({ decisions: [], tasks: [{ id: 'a', title: 'a', state: 'waiting', waiting_kind: 'owner', blocked_by: ['b'] }, { id: 'b', title: 'b', state: 'waiting', waiting_kind: 'date' }] });
    expect([m.totals.waiting, m.totals.needsYou]).toEqual([2, 0]);
    expect(taskGroup({ ...m.tasks.get('a')!, waiting_kind: undefined, waiting_for: null }, m.tasks)).toBe('blocked');
  });
});

describe('和别的项目有关', () => {
  it('只在自己的项目里计数，别的项目里只列成相关；待决定跟着它的任务', () => {
    const m = model({
      projects: [{ id: 'p', name: '一' }, { id: 'q', name: '二' }, { id: 'r', name: '三' }],
      tasks: [{ id: 'a', project_id: 'p', title: 'a', state: 'running', also: ['q', 'p', '不存在'] }],
      decisions: [{ id: 'd', project_id: 'p', task_id: 'a', title: 'd', also: ['r'] }],
    });
    const [p, q, r] = ['p', 'q', 'r'].map((id) => m.byId.get(id)!);
    expect([p!.related.tasks, p!.related.asks]).toEqual([[], []]);
    expect([ids(q!.related.tasks), ids(q!.related.asks), q!.asks, q!.lead]).toEqual([['a'], ['d'], [], 'quiet']);
    expect([ids(r!.related.tasks), ids(r!.related.asks)]).toEqual([[], ['d']]);
    expect(m.totals).toEqual({ needsYou: 1, active: 1, blocked: 0, waiting: 0 });
  });

  it('等你的任务已经由这个项目里列着的一条代表：不再当相关任务列一遍；代表它的不在这里，照样列', () => {
    const seen = (tasks: Json[], decision: Json) => {
      const q = model({ projects: [{ id: 'p', name: '一' }, { id: 'q', name: '二' }], tasks, decisions: [{ id: 'd', project_id: 'p', task_id: 'a', title: 'd', ...decision }] }).byId.get('q')!;
      return { asks: q.asks.map((a) => a.id), related: [...ids(q.related.asks), ...ids(q.related.tasks)] };
    };
    const t = (id: string, over: Json = {}) => ({ id, project_id: 'p', title: id, state: 'needs_you', ...over });
    expect(seen([t('a', { also: ['q'] })], {})).toEqual({ asks: [], related: ['d'] });
    // 决定就写在这个项目里
    expect(seen([t('a', { also: ['q'] })], { project_id: 'q' })).toEqual({ asks: ['d'], related: [] });
    // 连同下面一份一起等你的
    const family = [t('a'), t('part', { parent_id: 'a', also: ['q'] })];
    expect(seen(family, { also: ['q'] })).toEqual({ asks: [], related: ['d'] });
    expect(seen(family, {})).toEqual({ asks: [], related: ['part'] });
  });
});
