/**
 * 工作台各块的纯函数：任务筛选和分组、动态按天、日程排到哪一天、材料归拢、数据核对。时间从参数传进来，一律按北京时间算。
 */
import { bjClock, bjDay, bjDayLabel } from '../../../shared/dashboard/time';
import { isActiveTask, isOpenTask, openBlockers, type DashboardModel, type ProjectModel } from '../../../shared/dashboard/model';
import {
  DASHBOARD_SECTIONS,
  entryWord,
  isOpenEntry,
  type DashboardData,
  type DashboardEntry,
  type DashboardLink,
  type DashboardSection,
  type DashboardTask,
  type TaskState,
} from '../../../shared/dashboard/types';
import type { DashboardPageRef, DashboardPendingPage } from '../../../shared/dashboard/web';
import type { DashboardQuery } from '../url';

export const SECTION_LABEL: Record<DashboardSection, string> = {
  projects: '项目',
  tasks: '任务',
  events: '动态',
  decisions: '待决定',
  commitments: '承诺',
  agenda: '日程',
  actions: '自动代办',
};

/** 地址里「不属于任何项目」「没写执行者」的写法。 */
export const NONE = '-';

/** 项目在地址里的写法。 */
export const projectKey = (id: string | null): string => id ?? NONE;

/** 一条内容归在哪个项目：没写、写的项目不在清单里，都算独立事项（和 buildModel 一致）。 */
export function ownerProject(x: { project_id: string | null }, model: Pick<DashboardModel, 'byId'>): string | null {
  return x.project_id !== null && model.byId.has(x.project_id) ? x.project_id : null;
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

/** 任务分解的几组，按这个先后显示。 */
export const TASK_GROUPS = ['doing', 'needs_you', 'held', 'todo', 'finished'] as const;
export type TaskGroup = (typeof TASK_GROUPS)[number];

export const TASK_GROUP_LABEL: Record<TaskGroup, string> = {
  doing: '在做',
  needs_you: '等你',
  held: '受阻、等外部',
  todo: '还没开始',
  finished: '已完成',
};

/** 被别的任务挡住的一律算受阻，哪怕写着在做：和概览上「受阻」的件数是同一个口径。 */
export function taskGroup(t: DashboardTask, tasks: ReadonlyMap<string, DashboardTask>): TaskGroup {
  if (!isOpenTask(t)) return 'finished';
  if (t.state === 'needs_you') return 'needs_you';
  if (t.state === 'waiting' || t.state === 'paused' || openBlockers(t, tasks).length > 0) return 'held';
  return isActiveTask(t) || t.state === 'delivered' ? 'doing' : 'todo';
}

/** 按组排，组内最近更新的在前。 */
export function sortTasks(list: readonly DashboardTask[], tasks: ReadonlyMap<string, DashboardTask>): DashboardTask[] {
  const rank = new Map(list.map((t) => [t.id, TASK_GROUPS.indexOf(taskGroup(t, tasks))]));
  return [...list].sort((a, b) => rank.get(a.id)! - rank.get(b.id)! || byTime(a.updated_at, b.updated_at, -1));
}

export type TaskFilter = Pick<DashboardQuery, 'q' | 'state' | 'owner' | 'project' | 'task'>;

/** 除状态以外的条件（状态那一排的数字按它算）。 */
export function matchTask(t: DashboardTask, project: string | null, f: TaskFilter): boolean {
  if (f.project && projectKey(project) !== f.project) return false;
  if (f.owner && (t.owner ?? NONE) !== f.owner) return false;
  return hasText(f.q, [t.title, t.summary, t.next, t.waiting_for?.who, t.waiting_for?.what]);
}

export interface TaskListGroup {
  project: ProjectModel;
  /** 符合条件的；没选状态时只有没做完的。 */
  tasks: DashboardTask[];
  /** 没选状态时，符合别的条件、已经做完或取消的：收在这一组最后。 */
  finished: DashboardTask[];
}

/** 任务页按项目分组。地址里指着的那条任务（task）不管筛选条件都在，免得点了链接却看不到它。 */
export function filterTasks(model: DashboardModel, f: TaskFilter): TaskListGroup[] {
  const all = f.state === null || f.state === 'open';
  return model.projects.flatMap((project) => {
    const mine = sortTasks(
      project.tasks.filter((t) => t.id === f.task || (matchTask(t, project.id, f) && (all || t.state === f.state))),
      model.tasks,
    );
    const tasks = all ? mine.filter(isOpenTask) : mine;
    const finished = all ? mine.filter((t) => !isOpenTask(t)) : [];
    return tasks.length + finished.length > 0 ? [{ project, tasks, finished }] : [];
  });
}

/** 各状态有几件（其余条件不变时）。 */
export function stateCounts(model: DashboardModel, f: TaskFilter): { open: number; by: Partial<Record<TaskState, number>> } {
  const by: Partial<Record<TaskState, number>> = {};
  let open = 0;
  for (const p of model.projects) {
    for (const t of p.tasks) {
      if (!matchTask(t, p.id, f)) continue;
      by[t.state] = (by[t.state] ?? 0) + 1;
      if (isOpenTask(t)) open++;
    }
  }
  return { open, by };
}

/** 出现过的执行者，按任务多少排；有没写的，最后加一个「没写」。 */
export function taskOwners(tasks: Iterable<DashboardTask>): string[] {
  const n = new Map<string, number>();
  for (const t of tasks) n.set(t.owner ?? NONE, (n.get(t.owner ?? NONE) ?? 0) + 1);
  const names = [...n.keys()].filter((k) => k !== NONE).sort((a, b) => n.get(b)! - n.get(a)! || (a < b ? -1 : 1));
  return n.has(NONE) ? [...names, NONE] : names;
}

/** 在等谁、等什么：「等卖家：发货」，和概览上的说法一样；没写的不提，等外部的任务什么都没写时说一声。 */
export function waitingText(t: Pick<DashboardTask, 'state' | 'waiting_for'>): string | null {
  const what = [t.waiting_for?.who, t.waiting_for?.what].filter(Boolean).join('：');
  if (what) return `等${what}`;
  return t.state === 'waiting' ? '等外部，没写在等什么' : null;
}

/** 等外部的：该问的在前，没写什么时候问的按等得久的在前。 */
export function sortWaiting(list: readonly DashboardTask[]): DashboardTask[] {
  return [...list].sort((a, b) => byTime(a.next_check_at, b.next_check_at, 1) || byTime(a.waiting_for?.since ?? null, b.waiting_for?.since ?? null, 1));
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

/* ---------------- 待决定 ---------------- */

/** 待决定去哪里处理。answered：那一页已经批过或归档了，只是快照还没跟上。 */
export interface AskTarget {
  id: string;
  answered: boolean;
}

/** 先认它自己写的 page；没写时，看它的 id 或链接是不是指着一份还没批的方案，再看链接里有没有本空间的页面。都没有就只能在对话里说。 */
export function askTarget(d: DashboardEntry | DashboardTask, refs: Readonly<Record<string, DashboardPageRef>>, pending: readonly DashboardPendingPage[]): AskTarget | null {
  const page = 'page' in d ? d.page : null;
  const ref = page !== null && Object.hasOwn(refs, page) ? refs[page]! : null;
  if (ref) return { id: ref.id, answered: (ref.type === 'plan' || ref.type === 'report') && ref.status !== 'pending' };
  const linked = d.links.flatMap((l) => l.page ?? []);
  const names = new Set([d.id, ...linked]);
  const plan = pending.find((p) => p.type === 'plan' && (names.has(p.id) || (p.slug !== null && names.has(p.slug))));
  const first = linked.find((x) => Object.hasOwn(refs, x));
  const id = plan?.id ?? (first === undefined ? undefined : refs[first]!.id);
  return id === undefined ? null : { id, answered: false };
}

export const pendingPlans = (p: Pick<ProjectModel, 'pending'>): DashboardPendingPage[] => p.pending.filter((x) => x.type === 'plan');
export const pendingReports = (p: Pick<ProjectModel, 'pending'>): DashboardPendingPage[] => p.pending.filter((x) => x.type === 'report');

/** 这个项目等你定的有几件，和 totals.needsYou 同一个口径。 */
export const askCount = (p: ProjectModel): number => p.decisions.length + p.needsYou.length + pendingPlans(p).length;

/* ---------------- 日程、承诺 ---------------- */

/** 1 月 15 日 周四，不写今天、明天。 */
export function dayDate(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : `${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日 ${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getUTCDay()]}`;
}

export interface AgendaSlot {
  entry: DashboardEntry;
  /** 排在哪一天；跨天、已经开始的排在今天。没写时间为空串。 */
  day: string;
  /** 几点到几点；跨天的两头都带日期。 */
  when: string;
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
    return { entry, day, when: end ? `到 ${bjClock(end)}` : '', running: false, over: end !== null && time(end) <= now.getTime(), start: end };
  }
  const first = bjDay(start);
  if (end === null) return { entry, day: first, when: bjClock(start), running: false, over: first < today, start };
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
  return { entry, day: first < today && last >= today ? today : first, when, running, over: time(end) <= now.getTime(), start };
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
      const page = link.page === null ? null : Object.hasOwn(refs, link.page) ? refs[link.page]!.id : link.page;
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
  for (const d of data.decisions) if (ownerProject(d, model) === p.id) item(SECTION_LABEL.decisions, d, d.at);
  for (const c of p.commitments) item(SECTION_LABEL.commitments, c, c.at);
  for (const a of p.agenda) item(SECTION_LABEL.agenda, a, a.starts_at ?? a.at);
  for (const a of p.actions) item(SECTION_LABEL.actions, a, a.at);
  return [...out.values()].sort((a, b) => byTime(a.at, b.at, -1));
}

/* ---------------- 数据核对 ---------------- */

export interface DataCheck {
  projects: number;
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
  const out: DataCheck = { projects: data.projects.length, tasks: data.tasks.length, events: data.events.length, lostProject: 0, lostTask: 0, oldEvents: 0 };
  const lost = (id: string | null) => id !== null && !model.tasks.has(id);
  for (const s of DASHBOARD_SECTIONS) {
    if (s === 'projects') continue;
    for (const x of data[s]) {
      const noProject = x.project_id !== null && !model.byId.has(x.project_id);
      const noTask = 'blocked_by' in x ? x.blocked_by.some(lost) : lost(x.task_id);
      if (s === 'events') out.oldEvents += noProject || noTask ? 1 : 0;
      else {
        out.lostProject += noProject ? 1 : 0;
        out.lostTask += noTask ? 1 : 0;
      }
    }
  }
  return out;
}
