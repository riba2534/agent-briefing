/**
 * 工作台各块的纯函数：任务筛选和分组、动态按天、日程排到哪一天、材料归拢、数据核对。时间从参数传进来，一律按北京时间算。
 */
import { bjClock, bjDay, bjDayLabel } from '../../../shared/dashboard/time';
import {
  isOpenTask,
  ownerProject,
  pageRef,
  projectKey,
  TASK_GROUPS,
  taskGroup,
  WAITING_ORDER,
  type Ask,
  type DashboardModel,
  type ProjectModel,
  type TaskGroup,
} from '../../../shared/dashboard/model';
import {
  DASHBOARD_SECTIONS,
  entryWord,
  isOpenEntry,
  SECTION_LABEL,
  VERIFICATION_LABEL,
  type DashboardData,
  type DashboardEntry,
  type DashboardLink,
  type DashboardTask,
  type TaskState,
  type WaitingKind,
} from '../../../shared/dashboard/types';
import type { DashboardPageRef } from '../../../shared/dashboard/web';
import type { DashboardQuery } from '../url';

/** 筛选里「没写执行者」的写法。 */
export const NO_OWNER = '-';

/** 按地址里的写法找项目。 */
export function findProject(model: Pick<DashboardModel, 'projects'>, key: string | null): ProjectModel | undefined {
  return model.projects.find((p) => projectKey(p.id) === key);
}

/** 一条内容归在哪个项目，和 buildModel 同一个算法：自己没写项目、但属于哪件事的某一份时，跟着那件事。 */
export function homeProject(x: DashboardTask | DashboardEntry, model: Pick<DashboardModel, 'byId' | 'tasks' | 'families'>): string | null {
  const own = ownerProject(x, model.byId);
  if (own !== null) return own;
  const task = 'blocked_by' in x ? x : x.project_id === null && x.task_id !== null ? model.tasks.get(x.task_id) : undefined;
  const top = task && model.families.parent.get(task.id);
  return top ? ownerProject(top, model.byId) : null;
}

/** 单独提到一件任务时怎么叫：是哪件事的一份时带上那件事的标题。 */
export function taskName(t: DashboardTask, model: Pick<DashboardModel, 'families'>): string {
  const parent = model.families.parent.get(t.id);
  return parent ? `${parent.title}：${t.title}` : t.title;
}

/** 搜索：不分大小写的子串，前后空白不算。 */
export function hasText(q: string, fields: readonly (string | null | undefined)[]): boolean {
  const s = q.trim().toLowerCase();
  return s === '' || fields.some((f) => !!f && f.toLowerCase().includes(s));
}

const time = (iso: string | null): number => (iso === null ? NaN : Date.parse(iso));

/** 时间先后；没写时间的排最后。 */
function byTime(a: string | null, b: string | null, dir: 1 | -1): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -dir : dir;
}

/* ---------------- 任务 ---------------- */

/** 项目详情里任务分解的几段，按这个先后显示；一段可以合着几组。 */
export const BREAKDOWN: readonly { label: string; groups: readonly TaskGroup[] }[] = [
  { label: '在做', groups: ['active'] },
  { label: '等你', groups: ['needs_you'] },
  { label: '受阻、在等', groups: ['blocked', 'waiting', 'paused'] },
  { label: '已交付', groups: ['delivered'] },
  { label: '还没开始', groups: ['todo'] },
];

/** 按组排，组内最近更新的在前。 */
export function sortTasks(list: readonly DashboardTask[], tasks: ReadonlyMap<string, DashboardTask>): DashboardTask[] {
  const rank = new Map(list.map((t) => [t.id, TASK_GROUPS.indexOf(taskGroup(t, tasks))]));
  return [...list].sort((a, b) => rank.get(a.id)! - rank.get(b.id)! || byTime(a.updated_at, b.updated_at, -1));
}

export type TaskFilter = Pick<DashboardQuery, 'q' | 'state' | 'owner' | 'project' | 'task'>;

/** 除状态以外的条件（状态那一排的数字按它算）。parent 是它属于的那件事：那件事的标题和现状写在它上面，搜得到。 */
export function matchTask(t: DashboardTask, project: string | null, f: TaskFilter, parent?: DashboardTask): boolean {
  if (f.project && projectKey(project) !== f.project) return false;
  if (f.owner && (t.owner ?? NO_OWNER) !== f.owner) return false;
  return hasText(f.q, [t.title, t.summary, t.next, t.stage, t.last_result, t.can_prepare, t.waiting_for?.who, t.waiting_for?.what, parent?.title, parent?.summary]);
}

/** 列表里的一件事：独立的一条；或者一件事和它下面的几份，几份放在一起，不按状态拆开。 */
export interface TaskEntry {
  task: DashboardTask;
  /** 它自己算一件，列成一行。false 是只当标题：不计数，或者它自己不符合筛选条件，列出来只为说明下面几份是哪件事的。 */
  counted: boolean;
  /** 下面的几份，照快照里的先后。 */
  parts: DashboardTask[];
  /** 下面已经做完、取消的几份：收在这件事里。 */
  finished: DashboardTask[];
}

/** 把排好的一列任务按「哪件事的」收拢，排在它最先出现的地方。fold：做完的几份另放在 finished。 */
export function nestTasks(list: readonly DashboardTask[], model: Pick<DashboardModel, 'families' | 'headings'>, fold: boolean): TaskEntry[] {
  const { parent, children } = model.families;
  const out = new Map<string, TaskEntry>();
  for (const t of list) {
    const top = parent.get(t.id) ?? t;
    let e = out.get(top.id);
    if (!e) out.set(top.id, (e = { task: top, counted: false, parts: [], finished: [] }));
    if (top === t) e.counted = !model.headings.has(t.id);
    else (fold && !isOpenTask(t) ? e.finished : e.parts).push(t);
  }
  for (const e of out.values()) {
    const at = (t: DashboardTask) => children.get(e.task.id)!.indexOf(t);
    for (const l of [e.parts, e.finished]) l.sort((a, b) => at(a) - at(b));
  }
  return [...out.values()];
}

/** 收拢以后分成两段：还有没做完的，和整件都了结的（最后收起来的那一段，里面的几份不用再收一层）。 */
export function splitEntries(entries: readonly TaskEntry[], headings: ReadonlySet<string>): { live: TaskEntry[]; closed: TaskEntry[] } {
  const isLive = (e: TaskEntry) => isOpenTask(e.task) || headings.has(e.task.id);
  return {
    live: entries.filter(isLive),
    closed: entries.filter((e) => !isLive(e)).map((e) => ({ ...e, parts: e.finished, finished: [] })),
  };
}

/** 几件事里一共数出几件。 */
export const entrySize = (list: readonly TaskEntry[]): number => list.reduce((n, e) => n + Number(e.counted) + e.parts.length + e.finished.length, 0);

/** 这几件事里有没有这一条：它自己、下面的哪一份。 */
export const entriesHave = (list: readonly TaskEntry[], id: string | null): boolean => id !== null && list.some((e) => [e.task, ...e.parts, ...e.finished].some((t) => t.id === id));

const PART_WORDS: readonly [TaskGroup, string][] = [
  ['active', '在做'],
  ['needs_you', '等你'],
  ['blocked', '受阻'],
  ['waiting', '在等'],
  ['paused', '已暂停'],
  ['delivered', '已交付'],
  ['todo', '还没开始'],
];

/** 一件事下面各份的状态小结：「3 份：1 在做、1 等你、1 已交付」。分类和各处的件数用同一套。 */
export function partsText(parts: readonly DashboardTask[], tasks: ReadonlyMap<string, DashboardTask>): string {
  const n = (f: (t: DashboardTask) => boolean) => parts.filter(f).length;
  const words: [number, string][] = [
    ...PART_WORDS.map(([g, word]): [number, string] => [n((t) => taskGroup(t, tasks) === g), word]),
    [n((t) => t.state === 'done'), '已完成'],
    [n((t) => t.state === 'canceled'), '已取消'],
  ];
  return `${parts.length} 份：${words.flatMap(([k, word]) => (k > 0 ? [`${k} ${word}`] : [])).join('、')}`;
}

export interface TaskListGroup {
  project: ProjectModel;
  /** 符合条件的；没选状态时只有没做完的。只当标题的父项不在里面。 */
  tasks: DashboardTask[];
  /** 没选状态时，符合别的条件、已经做完或取消的。 */
  finished: DashboardTask[];
  /** 上面两列按「哪件事的」收拢以后，怎么列：live 直接列，closed 收在这一组最后。 */
  live: TaskEntry[];
  closed: TaskEntry[];
}

/** 任务页按项目分组。地址里指着的那条任务（task）不管筛选条件都在，免得点了链接却看不到它；指着父项时，下面的几份都在。 */
export function filterTasks(model: DashboardModel, f: TaskFilter): TaskListGroup[] {
  const all = f.state === null || f.state === 'open';
  return model.projects.flatMap((project) => {
    const picked = (t: DashboardTask): boolean => {
      const parent = model.families.parent.get(t.id);
      if (f.task !== null && (t.id === f.task || parent?.id === f.task)) return true;
      return matchTask(t, project.id, f, parent) && (all || t.state === f.state);
    };
    const mine = sortTasks(
      project.tasks.filter((t) => !model.headings.has(t.id) && picked(t)),
      model.tasks,
    );
    const tasks = all ? mine.filter(isOpenTask) : mine;
    const finished = all ? mine.filter((t) => !isOpenTask(t)) : [];
    const entries = nestTasks(mine, model, all);
    return mine.length > 0 ? [{ project, tasks, finished, ...(all ? splitEntries(entries, model.headings) : { live: entries, closed: [] }) }] : [];
  });
}

/** 各状态有几件（其余条件不变时）。 */
export function stateCounts(model: DashboardModel, f: TaskFilter): { open: number; by: Partial<Record<TaskState, number>> } {
  const by: Partial<Record<TaskState, number>> = {};
  let open = 0;
  for (const p of model.projects) {
    for (const t of p.tasks) {
      if (model.headings.has(t.id) || !matchTask(t, p.id, f, model.families.parent.get(t.id))) continue;
      by[t.state] = (by[t.state] ?? 0) + 1;
      if (isOpenTask(t)) open++;
    }
  }
  return { open, by };
}

/** 出现过的执行者，按任务多少排；有没写的，最后加一个「没写」。 */
export function taskOwners(tasks: Iterable<DashboardTask>): string[] {
  const n = new Map<string, number>();
  for (const t of tasks) n.set(t.owner ?? NO_OWNER, (n.get(t.owner ?? NO_OWNER) ?? 0) + 1);
  const names = [...n.keys()].filter((k) => k !== NO_OWNER).sort((a, b) => n.get(b)! - n.get(a)! || (a < b ? -1 : 1));
  return n.has(NO_OWNER) ? [...names, NO_OWNER] : names;
}

/** 在等的：该核对的在前，没写什么时候核对的按等得久的在前。 */
export function sortWaiting(list: readonly DashboardTask[]): DashboardTask[] {
  return [...list].sort((a, b) => byTime(a.next_check_at, b.next_check_at, 1) || byTime(a.waiting_for?.since ?? null, b.waiting_for?.since ?? null, 1));
}

/** 在等的按等谁分开，空的类不列。 */
export function groupWaiting(list: readonly DashboardTask[]): { kind: WaitingKind | null; tasks: DashboardTask[] }[] {
  return WAITING_ORDER.map((kind) => ({ kind, tasks: sortWaiting(list.filter((t) => (t.waiting_kind ?? null) === kind)) })).filter((g) => g.tasks.length > 0);
}

/** 这件任务（或者它属于的那件事）对应的待决定；那一页你已经处理过、等 Agent 更新的也算。 */
export function decisionOf(t: DashboardTask, model: DashboardModel): Extract<Ask, { kind: 'decision' }> | null {
  const all = model.projects.flatMap((p) => [...p.asks, ...p.answered]).filter((a) => a.kind === 'decision');
  const of = (id: string | undefined) => (id === undefined ? undefined : all.find((a) => a.entry.task_id === id));
  return of(t.id) ?? of(model.families.parent.get(t.id)?.id) ?? null;
}

/* ---------------- 效果验证 ---------------- */

/** 该先看的在前；表里没有的状态排在「有效」前面。 */
const VERIFICATION_ORDER = ['due', 'not_effective', 'unknown', 'no_standard', 'not_due'];

/** 结论怎么说：不认识的状态原样显示，没写就说没写。 */
export function verificationLabel(state: string | null): string {
  if (state === null) return '没写结论';
  return Object.hasOwn(VERIFICATION_LABEL, state) ? VERIFICATION_LABEL[state]! : entryWord(state);
}

/** 效果验证：还要看的按该看的先后，同一种的到时候早的在前；有效的、不用再看的单独放，近的在前。 */
export function sortVerifications(list: readonly DashboardEntry[]): { open: DashboardEntry[]; closed: DashboardEntry[] } {
  const rank = (v: DashboardEntry) => {
    const i = VERIFICATION_ORDER.indexOf(v.state ?? '');
    return i < 0 ? VERIFICATION_ORDER.length : i;
  };
  return {
    open: list.filter(isOpenEntry).sort((a, b) => rank(a) - rank(b) || byTime(a.due_at, b.due_at, 1) || byTime(a.at, b.at, -1)),
    closed: list.filter((v) => !isOpenEntry(v)).sort((a, b) => byTime(a.at, b.at, -1)),
  };
}

/** 一件任务的效果验证，该先看的在前。只认指着它自己的：指着父项、兄弟的不算它的。 */
export function verificationsOf(id: string, list: readonly DashboardEntry[]): DashboardEntry[] {
  const { open, closed } = sortVerifications(list.filter((v) => v.task_id === id));
  return [...open, ...closed];
}

/* ---------------- 动态 ---------------- */

/** 连着的同一天归到一组；传进来的已经按时间排好。 */
export function groupByDay<T extends { at: string }>(items: readonly T[]): { day: string; items: T[] }[] {
  const out: { day: string; items: T[] }[] = [];
  for (const x of items) {
    const day = bjDay(x.at);
    const last = out.at(-1);
    if (last?.day === day) last.items.push(x);
    else out.push({ day, items: [x] });
  }
  return out;
}

/**
 * 「上次看到这里」画在第几条前面：从最新的往下数，连着没看过的到哪里为止。
 * 一条新的都没有、或者手上的全是新的（还没翻到看过的）时不画。更早的位置上补记、更正的动态各自标「新」，不挪这条线。
 */
export function dividerIndex<T extends { id: string }>(events: readonly T[], isNew: (id: string) => boolean): number | null {
  const i = events.findIndex((e) => !isNew(e.id));
  return i > 0 ? i : null;
}

/* ---------------- 日程、承诺 ---------------- */

export interface AgendaSlot {
  entry: DashboardEntry;
  /** 排在哪一天；跨天、已经开始的排在今天。没写时间为空串。 */
  day: string;
  /** 几点到几点；跨天的两头都带日期（dated）。 */
  when: string;
  dated: boolean;
  /** 开始了还没结束（写了结束时间才知道）。 */
  running: boolean;
  /** 结束了，或者只写了开始时间而那一天已经过去。 */
  over: boolean;
  start: string | null;
}

export function agendaSlot(entry: DashboardEntry, now: Date): AgendaSlot {
  const start = entry.starts_at ?? entry.at;
  // 结束早于开始的不可信，只用开始时间
  const end = entry.ends_at !== null && (start === null || entry.ends_at > start) ? entry.ends_at : null;
  const today = bjDay(now.toISOString());
  if (start === null) {
    const day = bjDay(end);
    return { entry, day, when: end ? `到 ${bjClock(end)}` : '', dated: false, running: false, over: end !== null && time(end) <= now.getTime(), start: end };
  }
  const first = bjDay(start);
  if (end === null) return { entry, day: first, when: bjClock(start), dated: false, running: false, over: first < today, start };
  // 到 24:00（第二天零点整）为止的算前一天结束，不算跨天
  const midnight = bjClock(end) === '00:00';
  const last = midnight ? bjDay(new Date(time(end) - 1).toISOString()) : bjDay(end);
  const whole = midnight && bjClock(start) === '00:00';
  const endClock = midnight ? '24:00' : bjClock(end);
  const running = time(start) <= now.getTime() && now.getTime() < time(end);
  const when =
    first === last
      ? whole
        ? '全天'
        : `${bjClock(start)}–${endClock}`
      : whole
        ? `${bjDayLabel(first, now)} – ${bjDayLabel(last, now)}，全天`
        : `${bjDayLabel(first, now)} ${bjClock(start)} – ${bjDayLabel(last, now)} ${endClock}`;
  return { entry, day: first < today && last >= today ? today : first, when, dated: first !== last, running, over: time(end) <= now.getTime(), start };
}

export interface AgendaDays {
  /** 今天和以后，按天；今天有才有。 */
  days: { day: string; slots: AgendaSlot[] }[];
  undated: AgendaSlot[];
  /** 今天以前就结束的，近的在前。 */
  past: AgendaSlot[];
}

export function splitAgenda(list: readonly DashboardEntry[], now: Date): AgendaDays {
  const today = bjDay(now.toISOString());
  const slots = list.map((e) => agendaSlot(e, now)).sort((a, b) => byTime(a.start, b.start, 1));
  const days = new Map<string, AgendaSlot[]>();
  for (const s of slots) {
    if (s.day === '' || s.day < today) continue;
    const l = days.get(s.day);
    if (l) l.push(s);
    else days.set(s.day, [s]);
  }
  return {
    days: [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, s]) => ({ day, slots: s })),
    undated: slots.filter((s) => s.day === ''),
    past: slots.filter((s) => s.day !== '' && s.day < today).reverse(),
  };
}

/** 没了结的承诺：截止早的在前（逾期的自然最前），没写截止的在后。 */
export function sortCommitments(list: readonly DashboardEntry[]): { open: DashboardEntry[]; closed: DashboardEntry[] } {
  return {
    open: list.filter(isOpenEntry).sort((a, b) => byTime(a.due_at, b.due_at, 1) || byTime(a.at, b.at, -1)),
    closed: list.filter((e) => !isOpenEntry(e)).sort((a, b) => byTime(a.at ?? a.due_at, b.at ?? b.due_at, -1)),
  };
}

/* ---------------- 自动代办 ---------------- */

export const OTHER_KIND = '其他';

/** 按类型分组，条数多的在前，「其他」在最后。 */
export function groupActions(list: readonly DashboardEntry[]): { kind: string; items: DashboardEntry[] }[] {
  const by = new Map<string, DashboardEntry[]>();
  for (const a of list) {
    const kind = a.kind ? entryWord(a.kind) : OTHER_KIND;
    const l = by.get(kind);
    if (l) l.push(a);
    else by.set(kind, [a]);
  }
  return [...by]
    .map(([kind, items]) => ({ kind, items: items.sort((a, b) => byTime(a.at, b.at, -1)) }))
    .sort((a, b) => Number(a.kind === OTHER_KIND) - Number(b.kind === OTHER_KIND) || b.items.length - a.items.length || (a.kind < b.kind ? -1 : 1));
}

/* ---------------- 资料 ---------------- */

export interface Material {
  key: string;
  link: DashboardLink;
  /** 出处：「任务「…」的证据」。 */
  from: string[];
  /** 最近一次出现的时间。 */
  at: string | null;
}

/** 一个项目各处的 links、evidence，按地址去重（本空间页面按解析到的那一页），最近出现的在前。 */
export function projectMaterials(p: ProjectModel, data: DashboardData, model: DashboardModel, refs: Readonly<Record<string, DashboardPageRef>>): Material[] {
  const out = new Map<string, Material>();
  const add = (links: readonly DashboardLink[], from: string, at: string | null) => {
    for (const link of links) {
      const page = pageRef(refs, link.page)?.id ?? link.page;
      const key = page === null ? `url:${link.url}` : `page:${page}`;
      const had = out.get(key);
      if (!had) out.set(key, { key, link, from: [from], at });
      else {
        if (!had.from.includes(from)) had.from.push(from);
        if (byTime(had.at, at, -1) > 0) had.at = at;
      }
    }
  };
  const item = (word: string, x: { title: string; links: DashboardLink[]; evidence: DashboardLink[] }, at: string | null) => {
    add(x.links, `${word}「${x.title}」`, at);
    add(x.evidence, `${word}「${x.title}」的证据`, at);
  };
  if (p.project) {
    add(p.project.links, '项目说明', p.project.updated_at);
    add(p.project.evidence, '项目的证据', p.project.updated_at);
  }
  for (const t of p.tasks) item(SECTION_LABEL.tasks, t, t.updated_at);
  for (const e of p.events) item(SECTION_LABEL.events, e, e.at);
  for (const d of data.decisions) if (homeProject(d, model) === p.id) item(SECTION_LABEL.decisions, d, d.at);
  for (const c of p.commitments) item(SECTION_LABEL.commitments, c, c.at);
  for (const a of p.agenda) item(SECTION_LABEL.agenda, a, a.starts_at ?? a.at);
  for (const a of p.actions) item(SECTION_LABEL.actions, a, a.at);
  for (const v of p.verifications) item(SECTION_LABEL.verifications, v, v.at);
  return [...out.values()].sort((a, b) => byTime(a.at, b.at, -1));
}

/* ---------------- 数据核对 ---------------- */

export interface DataCheck {
  projects: number;
  /** 只当标题的父项不算，和任务页、概览数的一样。 */
  tasks: number;
  events: number;
  /** 除动态以外，写的项目不在清单里的有几条。 */
  lostProject: number;
  /** 除动态以外，提到的任务不在清单里的有几条。 */
  lostTask: number;
  /** 动态是历史，提到的项目、任务后来不在清单里很正常，单独数。 */
  oldEvents: number;
}

export function checkData(data: DashboardData, model: DashboardModel): DataCheck {
  const out: DataCheck = { projects: data.projects.length, tasks: data.tasks.length - model.headings.size, events: data.events.length, lostProject: 0, lostTask: 0, oldEvents: 0 };
  const lost = (id: string | null) => id !== null && !model.tasks.has(id);
  for (const s of DASHBOARD_SECTIONS) {
    if (s === 'projects') continue;
    for (const x of data[s]) {
      const noProject = x.project_id !== null && !model.byId.has(x.project_id);
      const noTask = 'blocked_by' in x ? [...x.blocked_by, x.parent_id ?? null].some(lost) : lost(x.task_id);
      if (s === 'events') out.oldEvents += noProject || noTask ? 1 : 0;
      else {
        out.lostProject += noProject ? 1 : 0;
        out.lostTask += noTask ? 1 : 0;
      }
    }
  }
  return out;
}
