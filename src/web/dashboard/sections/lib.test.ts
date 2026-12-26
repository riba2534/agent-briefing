/** 工作台各块的纯函数：筛选、分组、日程切天、承诺排序、材料去重、数据核对。 */
import { describe, expect, it } from 'vitest';
import { buildModel, homeProject } from '../../../shared/dashboard/model';
import type { DashboardData, DashboardEntry } from '../../../shared/dashboard/types';
import type { DashboardPageRef } from '../../../shared/dashboard/web';
import { EMPTY_QUERY } from '../url';
import {
  agendaSlot,
  checkData,
  decisionOf,
  dividerIndex,
  entrySize,
  filterTasks,
  groupActions,
  groupByDay,
  groupWaiting,
  nestTasks,
  partsText,
  projectMaterials,
  sortCommitments,
  sortVerifications,
  sortWaiting,
  splitAgenda,
  splitEntries,
  stateCounts,
  taskName,
  taskOwners,
  verificationLabel,
  verificationsOf,
  type TaskEntry,
} from './lib';
import { EMPTY, NOW, snapshot } from './test-fixtures';

const data = snapshot();
const model = buildModel(data);
const ids = (groups: ReturnType<typeof filterTasks>) => groups.flatMap((g) => g.tasks.map((t) => t.id));
/** 只有一节内容的快照里的那一节。 */
const agenda = (...items: object[]): DashboardEntry[] => snapshot({ ...EMPTY, agenda: items.map((x, i) => ({ id: `a${i}`, title: `日程 ${i}`, ...x })) }).agenda;

describe('任务', () => {
  it('默认只有没做完的，做完的单独放；选了状态就只有那个状态', () => {
    const all = filterTasks(model, EMPTY_QUERY);
    expect(ids(all)).not.toContain('blog-home');
    expect(all.flatMap((g) => g.closed.map((e) => e.task.id))).toEqual(['blog-home']);
    expect(filterTasks(model, { ...EMPTY_QUERY, state: 'open' })).toEqual(all);
    const done = filterTasks(model, { ...EMPTY_QUERY, state: 'done' });
    expect(ids(done)).toEqual(['blog-home']);
    expect(done[0]!.closed).toEqual([]);
  });

  it('搜索标题、现状、下一步、在等什么，不分大小写；项目和执行者「-」是没写的', () => {
    const q = (text: string) => ids(filterTasks(model, { ...EMPTY_QUERY, q: text }));
    expect(q('  湿度 ')).toEqual(['garden-probe']);
    expect(q('横屏')).toEqual(['blog-toc']);
    expect(q('改成点开')).toEqual(['blog-toc']);
    expect(q('卖家')).toEqual(['garden-probe']);
    expect(ids(filterTasks(model, { ...EMPTY_QUERY, project: '-' }))).toEqual(['loose-domain']);
    expect(ids(filterTasks(model, { ...EMPTY_QUERY, owner: '-' })).sort()).toEqual(['garden-probe', 'loose-domain', 'photo-verify']);
    expect(taskOwners(data.tasks)).toEqual(['前端助手', '整理助手', '-']);
  });

  it('地址里指着的任务不管筛选条件都在', () => {
    const f = { ...EMPTY_QUERY, project: 'photo-archive', state: 'running' as const };
    expect(ids(filterTasks(model, f))).toEqual(['photo-copy']);
    expect(ids(filterTasks(model, { ...f, task: 'blog-toc' })).sort()).toEqual(['blog-toc', 'photo-copy']);
  });

  it('状态那一排的数字跟着别的条件变，不受选中的状态影响', () => {
    expect(stateCounts(model, { ...EMPTY_QUERY, project: 'blog-redesign', state: 'done' })).toEqual({ open: 1, by: { rework: 1, done: 1 } });
  });

  it('在等的：该核对的在前，没写的在后', () => {
    const d = snapshot({
      ...EMPTY,
      tasks: [
        { id: 'none', title: 'x', state: 'waiting' },
        { id: 'late', title: 'x', state: 'waiting', next_check_at: '2026-01-20T10:00:00+08:00' },
        { id: 'soon', title: 'x', state: 'waiting', next_check_at: '2026-01-14T10:00:00+08:00' },
        { id: 'since', title: 'x', state: 'waiting', waiting_for: { who: '快递', since: '2026-01-10T10:00:00+08:00' } },
      ],
    });
    expect(sortWaiting(d.tasks).map((t) => t.id)).toEqual(['soon', 'late', 'since', 'none']);
  });
});

describe('一件事和它下面的几份', () => {
  const t = (id: string, state: string, over: object = {}) => ({ id, title: `标题 ${id}`, state, project_id: 'p', ...over });
  const build = (tasks: object[], over: object = {}) => buildModel(snapshot({ ...EMPTY, projects: [{ id: 'p', name: '一' }, { id: 'q', name: '二' }], tasks, ...over }));
  const m = build([
    t('solo', 'running', { updated_at: '2026-01-15T09:00:00+08:00' }),
    t('top', 'running', { title: '整理相册', summary: '分四份交' }),
    t('b', 'done', { parent_id: 'top' }),
    t('a', 'needs_you', { parent_id: 'top', owner: '甲' }),
    t('c', 'delivered', { parent_id: 'top' }),
    t('d', 'canceled', { parent_id: 'top' }),
    t('old', 'done'),
    t('old-1', 'done', { parent_id: 'old' }),
  ]);
  const shape = (l: readonly TaskEntry[]) => l.map((e) => [e.task.id, e.counted, e.parts.map((x) => x.id), e.finished.map((x) => x.id)]);
  const find = (f: object) => {
    const [g] = filterTasks(m, { ...EMPTY_QUERY, ...f });
    return g && { tasks: g.tasks.map((x) => x.id), live: shape(g.live), closed: shape(g.closed) };
  };

  it('几份收在标题下面、照快照的先后；标题不计数；做完的收在这件事里，整件都了结的在最后', () => {
    expect(find({})).toEqual({
      tasks: ['a', 'solo', 'c'],
      live: [
        ['top', false, ['a', 'c'], ['b', 'd']],
        ['solo', true, [], []],
      ],
      closed: [['old', true, ['old-1'], []]],
    });
    expect(entrySize(filterTasks(m, EMPTY_QUERY)[0]!.closed)).toBe(2);
    expect(stateCounts(m, EMPTY_QUERY)).toEqual({ open: 3, by: { running: 1, done: 3, needs_you: 1, delivered: 1, canceled: 1 } });
  });

  it('按状态、按谁在做筛选：符合条件的那几份仍带着标题，标题不因此算一件', () => {
    expect(find({ state: 'done' })).toEqual({ tasks: ['b', 'old', 'old-1'], live: [['top', false, ['b'], []], ['old', true, ['old-1'], []]], closed: [] });
    expect(find({ owner: '甲' })).toEqual({ tasks: ['a'], live: [['top', false, ['a'], []]], closed: [] });
    // 只有标题自己是「在做」：不算
    expect(find({ state: 'running' })!.tasks).toEqual(['solo']);
  });

  it('搜标题那件事的名字、现状，找到它下面的几份；搜一份的名字只有那一份', () => {
    expect(find({ q: '整理相册' })!.live).toEqual([['top', false, ['a', 'c'], ['b', 'd']]]);
    expect(find({ q: '分四份' })!.tasks).toEqual(['a', 'c']);
    expect(find({ q: '标题 b' })).toEqual({ tasks: [], live: [['top', false, [], ['b']]], closed: [] });
  });

  it('地址里指着标题那件事：不管筛选条件，下面几份都在；指着一份时只多它', () => {
    expect(find({ state: 'running', task: 'top' })!.live).toEqual([['top', false, ['b', 'a', 'c', 'd'], []], ['solo', true, [], []]]);
    expect(find({ state: 'running', task: 'c' })!.live).toEqual([['solo', true, [], []], ['top', false, ['c'], []]]);
  });

  it('下面都做完了，它自己算一件；它自己在等你、下面没人在问，也算一件', () => {
    const live = (tasks: object[]) => {
      const model = build(tasks);
      return shape(splitEntries(nestTasks(model.byId.get('p')!.tasks, model, true), model.headings).live);
    };
    expect(live([t('x', 'verifying'), t('x1', 'done', { parent_id: 'x' })])).toEqual([['x', true, [], ['x1']]]);
    expect(live([t('x', 'needs_you'), t('x1', 'running', { parent_id: 'x' })])).toEqual([['x', true, ['x1'], []]]);
    // 它自己结了、下面还有没做完的：还是标题，不收走
    expect(live([t('x', 'done'), t('x1', 'running', { parent_id: 'x' })])).toEqual([['x', false, ['x1'], []]]);
  });

  it('各份的小结按各处同一套分类数：在做、等你、受阻……', () => {
    const parts = m.families.children.get('top')!;
    expect(partsText(parts, m.tasks)).toBe('4 份：1 等你、1 已交付、1 已完成、1 已取消');
    const mixed = build([t('x', 'running'), ...['running', 'reviewing', 'needs_you', 'delivered', 'discovered', 'paused'].map((s, i) => t(`x${i}`, s, { parent_id: 'x' })), t('x9', 'running', { parent_id: 'x', blocked_by: ['x0'] })]);
    expect(partsText(mixed.families.children.get('x')!, mixed.tasks)).toBe('7 份：2 在做、1 等你、1 受阻、1 已暂停、1 已交付、1 还没开始');
  });

  it('没写项目的一份跟着那件事的项目，写了是哪一份的承诺、验证也跟着；单独提到时带上那件事的标题', () => {
    const model = build([t('x', 'running'), t('x1', 'running', { parent_id: 'x', project_id: null }), t('y', 'running', { project_id: null })], { verifications: [{ id: 'v', title: 'v', task_id: 'x1' }, { id: 'w', title: 'w', task_id: 'y' }] });
    expect(['x', 'x1', 'y'].map((id) => homeProject(model.tasks.get(id)!, model))).toEqual(['p', 'p', null]);
    expect(model.byId.get('p')!.verifications.map((v) => homeProject(v, model))).toEqual(['p']);
    expect(['x1', 'y'].map((id) => taskName(model.tasks.get(id)!, model))).toEqual(['标题 x：标题 x1', '标题 y']);
  });
});

describe('在等的和它的待决定', () => {
  const w = (id: string, kind?: string, over: object = {}) => ({ id, title: id, state: 'waiting', waiting_kind: kind, ...over });
  it('按等你、等别人、等日子、内部在做、没写等谁分开；空的类不列', () => {
    const list = snapshot({ ...EMPTY, tasks: [w('n'), w('i', 'internal'), w('e2', 'external', { next_check_at: '2026-01-20T10:00:00+08:00' }), w('e1', 'external', { next_check_at: '2026-01-16T10:00:00+08:00' }), w('o', 'owner')] }).tasks;
    expect(groupWaiting(list).map((g) => [g.kind, g.tasks.map((t) => t.id)])).toEqual([
      ['owner', ['o']],
      ['external', ['e1', 'e2']],
      ['internal', ['i']],
      [null, ['n']],
    ]);
  });

  it('待决定认它自己的，没有就认那件事的；兄弟的不算', () => {
    const model = buildModel(
      snapshot({
        ...EMPTY,
        tasks: [w('top'), w('a', 'owner', { parent_id: 'top' }), w('b', 'owner', { parent_id: 'top' }), w('up'), w('c', 'owner', { parent_id: 'up' }), w('d', 'owner', { parent_id: 'up' })],
        decisions: [{ id: 'da', title: 'a 怎么定', task_id: 'a' }, { id: 'dup', title: '整件怎么定', task_id: 'up' }],
      }),
    );
    expect(['a', 'b', 'c'].map((id) => decisionOf(model.tasks.get(id)!, model)?.id ?? null)).toEqual(['da', null, 'dup']);
  });
});

describe('效果验证', () => {
  const v = (id: string, state: string | undefined, over: object = {}) => ({ id, title: id, state, ...over });
  it('该验证的在前，再是没有效果、说不准、没写标准、没到时候，不认识的在后；有效的单独放', () => {
    const list = snapshot({
      ...EMPTY,
      verifications: [v('ok', 'effective'), v('later', 'not_due', { due_at: '2026-01-20T10:00:00+08:00' }), v('sooner', 'not_due', { due_at: '2026-01-17T10:00:00+08:00' }), v('else', 'planned'), v('none', undefined), v('std', 'no_standard'), v('unk', 'unknown'), v('bad', 'not_effective'), v('due', 'due')],
    }).verifications;
    const r = sortVerifications(list);
    expect(r.open.map((x) => x.id)).toEqual(['due', 'bad', 'unk', 'std', 'sooner', 'later', 'else', 'none']);
    expect(r.closed.map((x) => x.id)).toEqual(['ok']);
    expect(['due', 'planned', 'approved', 'toString', null].map(verificationLabel)).toEqual(['该验证了', 'planned', 'approved', 'toString', '没写结论']);
  });

  it('一件任务只认指着它自己的，该先看的在前', () => {
    const list = snapshot({ ...EMPTY, verifications: [v('1', 'effective', { task_id: 't' }), v('2', 'due', { task_id: 't' }), v('3', 'due', { task_id: 'top' }), v('4', 'due')] }).verifications;
    expect(verificationsOf('t', list).map((x) => x.id)).toEqual(['2', '1']);
    expect(verificationsOf('x', list)).toEqual([]);
  });
});

describe('动态', () => {
  it('按北京时间分天：零点前后各算各的', () => {
    const g = groupByDay([{ at: '2026-01-14T16:00:00.000Z' }, { at: '2026-01-14T15:59:59.000Z' }, { at: '2026-01-14T01:00:00.000Z' }]);
    expect(g.map((x) => [x.day, x.items.length])).toEqual([
      ['2026-01-15', 1],
      ['2026-01-14', 2],
    ]);
  });

  it('「上次看到这里」画在连着的几条新动态后面；没有新的、全是新的都不画；中间补记的不挪线', () => {
    const list = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
    const at = (...fresh: string[]) => dividerIndex(list, (id) => fresh.includes(id));
    expect(at('a', 'b')).toBe(2);
    expect(at('a', 'c')).toBe(1);
    expect(at()).toBeNull();
    expect(at('c')).toBeNull();
    expect(at('a', 'b', 'c', 'd')).toBeNull();
  });
});

describe('日程', () => {
  const slot = (x: object) => agendaSlot(agenda(x)[0]!, NOW);

  it('同一天写起止；只有开始时间只写开始；到第二天零点整的不算跨天', () => {
    expect(slot({ starts_at: '2026-01-15T15:00:00+08:00', ends_at: '2026-01-15T15:30:00+08:00' })).toMatchObject({ day: '2026-01-15', when: '15:00–15:30', running: false, over: false });
    expect(slot({ starts_at: '2026-01-15T09:00:00+08:00' })).toMatchObject({ day: '2026-01-15', when: '09:00', running: false, over: false });
    expect(slot({ at: '2026-01-16T09:00:00+08:00' })).toMatchObject({ day: '2026-01-16', when: '09:00' });
    expect(slot({ starts_at: '2026-01-16T22:00:00+08:00', ends_at: '2026-01-17T00:00:00+08:00' })).toMatchObject({ day: '2026-01-16', when: '22:00–24:00' });
    expect(slot({ starts_at: '2026-01-16T00:00:00+08:00', ends_at: '2026-01-17T00:00:00+08:00' }).when).toBe('全天');
  });

  it('跨天的两头都带日期；已经开始、还没结束的排在今天', () => {
    expect(slot({ starts_at: '2026-01-14T22:00:00+08:00', ends_at: '2026-01-16T10:00:00+08:00' })).toMatchObject({ day: '2026-01-15', when: '昨天 22:00 – 明天 10:00', running: true });
    expect(slot({ starts_at: '2026-01-17T00:00:00+08:00', ends_at: '2026-01-19T00:00:00+08:00' })).toMatchObject({ day: '2026-01-17', when: '1 月 17 日 周六 – 1 月 18 日 周日，全天' });
  });

  it('结束早于开始的只用开始时间；只有结束时间写「到几点」；都没有的归到没写时间', () => {
    expect(slot({ starts_at: '2026-01-16T10:00:00+08:00', ends_at: '2026-01-16T09:00:00+08:00' }).when).toBe('10:00');
    expect(slot({ ends_at: '2026-01-16T09:00:00+08:00' })).toMatchObject({ day: '2026-01-16', when: '到 09:00' });
    expect(slot({})).toMatchObject({ day: '', when: '' });
  });

  it('今天在最前、往后按天；今天早些时候结束的还在今天；昨天的收进过去的，近的在前', () => {
    const list = agenda(
      { starts_at: '2026-01-17T09:00:00+08:00' },
      { starts_at: '2026-01-12T09:00:00+08:00' },
      { starts_at: '2026-01-15T08:00:00+08:00', ends_at: '2026-01-15T09:00:00+08:00' },
      { starts_at: '2026-01-14T23:59:00+08:00' },
      {},
      { starts_at: '2026-01-13T09:00:00+08:00', ends_at: '2026-01-15T00:00:00+08:00' },
    );
    const r = splitAgenda(list, NOW);
    expect(r.days.map((d) => [d.day, d.slots.map((s) => s.entry.id)])).toEqual([
      ['2026-01-15', ['a2']],
      ['2026-01-17', ['a0']],
    ]);
    expect(r.days[0]!.slots[0]!.over).toBe(true);
    expect(r.past.map((s) => s.entry.id)).toEqual(['a3', 'a5', 'a1']);
    expect(r.undated.map((s) => s.entry.id)).toEqual(['a4']);
  });

  it('北京时间零点一过，昨天的就算过去的', () => {
    const list = agenda({ starts_at: '2026-01-15T20:00:00+08:00' });
    expect(splitAgenda(list, new Date('2026-01-15T15:59:00Z')).past).toHaveLength(0);
    expect(splitAgenda(list, new Date('2026-01-15T16:00:00Z')).past).toHaveLength(1);
  });
});

it('承诺：逾期的最前，没写截止的在后，已了结的单独放', () => {
  const list = snapshot({
    ...EMPTY,
    commitments: [
      { id: 'none', title: 'x' },
      { id: 'later', title: 'x', due_at: '2026-01-20T10:00:00+08:00' },
      { id: 'kept', title: 'x', state: 'fulfilled', due_at: '2026-01-01T10:00:00+08:00' },
      { id: 'over', title: 'x', due_at: '2026-01-13T10:00:00+08:00' },
    ],
  }).commitments;
  const r = sortCommitments(list);
  expect(r.open.map((c) => c.id)).toEqual(['over', 'later', 'none']);
  expect(r.closed.map((c) => c.id)).toEqual(['kept']);
});

it('自动代办按类型归组：多的在前，没写类型的归到「其他」、排最后', () => {
  const list = snapshot({
    ...EMPTY,
    actions: [
      { id: '1', title: 'x' },
      { id: '2', title: 'x' },
      { id: '3', title: 'x', kind: 'conclusion', at: '2026-01-14T10:00:00+08:00' },
      { id: '4', title: 'x', kind: 'conclusion', at: '2026-01-15T09:00:00+08:00' },
      { id: '5', title: 'x', kind: '整理文件' },
      { id: '6', title: 'x' },
    ],
  }).actions;
  expect(groupActions(list).map((g) => [g.kind, g.items.map((a) => a.id)])).toEqual([
    ['给出结论', ['4', '3']],
    ['整理文件', ['5']],
    ['其他', ['1', '2', '6']],
  ]);
});

it('材料按地址去重、写明各处出处；同一页的不同写法算一份；了结的待决定里的也在', () => {
  const same = 'https://example.com/a';
  const d: DashboardData = snapshot({
    ...EMPTY,
    projects: [{ id: 'p', name: '项目', links: [{ label: '说明', url: same }] }],
    tasks: [{ id: 't', project_id: 'p', title: '任务一', state: 'running', updated_at: '2026-01-15T09:00:00+08:00', evidence: [{ label: '截图', url: same }], links: [{ label: '方案', page: 'plan-a' }] }],
    decisions: [{ id: 'd', project_id: 'p', title: '定过的', state: 'decided', at: '2026-01-14T09:00:00+08:00', links: [{ label: '方案', page: 'pg_a' }] }],
    events: [{ id: 'e', project_id: 'gone', title: '别处的', at: '2026-01-15T09:00:00+08:00', links: [{ label: '别处', url: 'https://example.com/b' }] }],
  });
  const refs: Record<string, DashboardPageRef> = { 'plan-a': { id: 'pg_a', slug: null, title: 't', type: 'plan', status: 'pending' } };
  const m = buildModel(d, refs);
  expect(projectMaterials(m.byId.get('p')!, d, m, refs).map((x) => [x.key, x.from, x.at])).toEqual([
    [`url:${same}`, ['项目说明', '任务「任务一」的证据'], '2026-01-15T01:00:00.000Z'],
    ['page:pg_a', ['任务「任务一」', '待决定「定过的」'], '2026-01-15T01:00:00.000Z'],
  ]);
});

it('材料里有效果验证的证据；待决定没写项目、写了是哪一份时，归到那件事的项目', () => {
  const link = (x: string) => [{ label: x, url: `https://example.com/${x}` }];
  const d = snapshot({
    ...EMPTY,
    projects: [{ id: 'p', name: '项目' }],
    tasks: [{ id: 't', project_id: 'p', title: '相册', state: 'running' }, { id: 't1', parent_id: 't', title: '挑照片', state: 'done' }],
    decisions: [{ id: 'd', task_id: 't1', title: '挑几张', state: 'decided', links: link('how-many') }],
    verifications: [{ id: 'v', project_id: 'p', title: '家人满意', state: 'effective', evidence: link('replies') }],
  });
  const m = buildModel(d);
  expect(projectMaterials(m.byId.get('p')!, d, m, {}).flatMap((x) => x.from)).toEqual(['待决定「挑几张」', '效果验证「家人满意」的证据']);
});

it('数据核对：指向不存在的项目、任务各数一遍；历史动态里的单独数', () => {
  const d = snapshot({
    ...EMPTY,
    projects: [{ id: 'p', name: '项目' }],
    tasks: [
      { id: 't', project_id: 'p', title: 'x', state: 'running', blocked_by: ['gone', 'gone2'] },
      { id: 't2', project_id: 'lost', title: 'x', state: 'running' },
    ],
    actions: [{ id: 'a', project_id: 'lost', task_id: 'gone', title: 'x' }],
    events: [
      { id: 'e', project_id: 'lost', task_id: 'gone', title: 'x', at: '2026-01-15T09:00:00+08:00' },
      { id: 'e2', project_id: 'p', task_id: 't', title: 'x', at: '2026-01-15T09:00:00+08:00' },
    ],
  });
  expect(checkData(d, buildModel(d))).toEqual({ projects: 1, tasks: 2, events: 2, lostProject: 2, lostTask: 2, oldEvents: 1 });
});
