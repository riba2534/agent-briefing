/** 工作台各块的纯函数：筛选、分组、日程切天、承诺排序、材料去重、数据核对。 */
import { describe, expect, it } from 'vitest';
import { buildModel } from '../../../shared/dashboard/model';
import type { DashboardData, DashboardEntry } from '../../../shared/dashboard/types';
import type { DashboardPageRef, DashboardPendingPage } from '../../../shared/dashboard/web';
import { EMPTY_QUERY } from '../url';
import {
  agendaSlot,
  askTarget,
  checkData,
  dividerIndex,
  filterTasks,
  groupActions,
  groupByDay,
  projectMaterials,
  sortCommitments,
  sortWaiting,
  splitAgenda,
  stateCounts,
  taskGroup,
  taskOwners,
  waitingText,
} from './lib';
import { EMPTY, NOW, snapshot } from './test-fixtures';

const data = snapshot();
const model = buildModel(data);
const ids = (groups: ReturnType<typeof filterTasks>) => groups.flatMap((g) => g.tasks.map((t) => t.id));
/** 只有一节内容的快照里的那一节。 */
const agenda = (...items: object[]): DashboardEntry[] => snapshot({ ...EMPTY, agenda: items.map((x, i) => ({ id: `a${i}`, title: `日程 ${i}`, ...x })) }).agenda;

describe('任务', () => {
  it('分组：等你 › 受阻和等外部 › 在做 › 还没开始；被没做完的任务挡住的，写着在做也算受阻', () => {
    const d = snapshot({
      ...EMPTY,
      tasks: [
        { id: 'a', title: 'a', state: 'running' },
        { id: 'b', title: 'b', state: 'running', blocked_by: ['a'] },
        { id: 'c', title: 'c', state: 'running', blocked_by: ['z'] },
        { id: 'd', title: 'd', state: 'needs_you', blocked_by: ['a'] },
        { id: 'e', title: 'e', state: 'discovered' },
        { id: 'f', title: 'f', state: 'delivered' },
        { id: 'g', title: 'g', state: 'paused' },
        { id: 'z', title: 'z', state: 'done', blocked_by: ['a'] },
      ],
    });
    const m = buildModel(d);
    expect(d.tasks.map((t) => taskGroup(t, m.tasks))).toEqual(['doing', 'held', 'doing', 'needs_you', 'todo', 'doing', 'held', 'finished']);
  });

  it('默认只有没做完的，做完的单独放；选了状态就只有那个状态', () => {
    const all = filterTasks(model, EMPTY_QUERY);
    expect(ids(all)).not.toContain('blog-home');
    expect(all.flatMap((g) => g.finished.map((t) => t.id))).toEqual(['blog-home']);
    expect(filterTasks(model, { ...EMPTY_QUERY, state: 'open' })).toEqual(all);
    const done = filterTasks(model, { ...EMPTY_QUERY, state: 'done' });
    expect(ids(done)).toEqual(['blog-home']);
    expect(done[0]!.finished).toEqual([]);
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

  it('等外部：该问的在前，没写的在后；「谁：什么」只写了一个时只有那一个', () => {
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
    const say = (state: 'waiting' | 'running', who: string | null, what: string | null) => waitingText({ state, waiting_for: { who, what, since: null } });
    expect(say('waiting', '卖家', '发货')).toBe('等卖家：发货');
    expect(say('running', null, '发货')).toBe('等发货');
    expect(say('waiting', null, null)).toBe('等外部，没写在等什么');
    expect(waitingText({ state: 'running', waiting_for: null })).toBeNull();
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

describe('待决定去哪里处理', () => {
  const refs: Record<string, DashboardPageRef> = {
    'photo-storage': { id: 'pg_1', title: 't', type: 'plan', status: 'pending' },
    old: { id: 'pg_2', title: 't', type: 'plan', status: 'collected' },
    item: { id: 'pg_3', title: 't', type: 'item', status: 'collected' },
  };
  const plan: DashboardPendingPage = { id: 'pg_9', slug: 'pick-font', title: 't', type: 'plan', item: null, approval: null };
  const ask = (over: object) => snapshot({ ...EMPTY, decisions: [{ id: 'd', title: 't', ...over }] }).decisions[0]!;

  it('先认 page；那一页批过了要说明；事项页没有批阅状态，照常去', () => {
    expect(askTarget(ask({ page: 'photo-storage' }), refs, [])).toEqual({ id: 'pg_1', answered: false });
    expect(askTarget(ask({ page: 'old' }), refs, [])).toEqual({ id: 'pg_2', answered: true });
    expect(askTarget(ask({ page: 'item' }), refs, [])).toEqual({ id: 'pg_3', answered: false });
  });

  it('没写 page 时认链接里或同名的待批方案，再认链接里的页面；汇报不算待批；都没有为 null', () => {
    expect(askTarget(ask({ links: [{ label: '方案', page: 'pick-font' }] }), {}, [plan])?.id).toBe('pg_9');
    expect(askTarget(ask({ id: 'pick-font' }), {}, [plan])?.id).toBe('pg_9');
    expect(askTarget(ask({ id: 'pick-font' }), {}, [{ ...plan, type: 'report' }])).toBeNull();
    expect(askTarget(ask({ links: [{ label: '说明', page: 'item' }] }), refs, [plan])?.id).toBe('pg_3');
    expect(askTarget(ask({ links: [{ label: '说明', page: 'item' }, { label: '方案', page: 'pick-font' }] }), refs, [plan])?.id).toBe('pg_9');
    expect(askTarget(ask({ page: 'nowhere' }), refs, [plan])).toBeNull();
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
  const refs: Record<string, DashboardPageRef> = { 'plan-a': { id: 'pg_a', title: 't', type: 'plan', status: 'pending' } };
  const m = buildModel(d, refs);
  expect(projectMaterials(m.byId.get('p')!, d, m, refs).map((x) => [x.key, x.from, x.at])).toEqual([
    [`url:${same}`, ['项目说明', '任务「任务一」的证据'], '2026-01-15T01:00:00.000Z'],
    ['page:pg_a', ['任务「任务一」', '待决定「定过的」'], '2026-01-15T01:00:00.000Z'],
  ]);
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
