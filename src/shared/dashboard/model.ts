/**
 * 把快照整理成界面要用的样子：任务按项目归组，算出每个项目现在在做什么、卡在哪、等不等机主。纯函数，时间从参数传进来。
 * 所有说法只来自快照里写着的事实，不推算进度百分比。
 */
import { deadlineEnd, type Deadline } from './time';
import {
  DASHBOARD_STALE_MS,
  isOpenEntry,
  WAITING_KIND_LABEL,
  type DashboardData,
  type DashboardEntry,
  type DashboardEvent,
  type DashboardProject,
  type DashboardSection,
  type DashboardSource,
  type DashboardTask,
  type Deadlines,
  type TaskState,
  type WaitingKind,
} from './types';
import type { DashboardPageRef, DashboardPendingPage } from './web';

const CLOSED_TASKS: readonly TaskState[] = ['done', 'canceled'];
/** 手上正在做的；交付以后的验证也算在做，但不算又做了一遍。 */
export const WORKING_TASKS: readonly TaskState[] = ['preparing', 'running', 'reviewing', 'rework'];
const ACTIVE_TASKS: readonly TaskState[] = [...WORKING_TASKS, 'verifying'];

export const isOpenTask = (t: Pick<DashboardTask, 'state'>): boolean => !CLOSED_TASKS.includes(t.state);

/** 任务归在哪一组，按该先看的先后排。每条任务只归一组，各处的件数、分组、项目现在怎样都由它得出。 */
export const TASK_GROUPS = ['needs_you', 'blocked', 'active', 'waiting', 'paused', 'delivered', 'todo', 'closed'] as const;
export type TaskGroup = (typeof TASK_GROUPS)[number];

/** 任务被哪些还没完成的任务挡住；快照里找不到的也算（不知道就不能说已经解除）。 */
export function openBlockers(t: DashboardTask, tasks: ReadonlyMap<string, DashboardTask>): string[] {
  if (!isOpenTask(t)) return [];
  return t.blocked_by.filter((id) => {
    const b = tasks.get(id);
    return !b || isOpenTask(b);
  });
}

/** 被别的任务挡住的算受阻，哪怕写着在做；写明了在等谁、等什么的，算在等。 */
export function taskGroup(t: DashboardTask, tasks: ReadonlyMap<string, DashboardTask>): TaskGroup {
  if (!isOpenTask(t)) return 'closed';
  if (t.state === 'needs_you') return 'needs_you';
  if (t.state === 'waiting' && (t.waiting_for !== null || t.waiting_kind !== undefined)) return 'waiting';
  if (openBlockers(t, tasks).length > 0) return 'blocked';
  if (ACTIVE_TASKS.includes(t.state)) return 'active';
  return t.state === 'waiting' || t.state === 'paused' || t.state === 'delivered' ? t.state : 'todo';
}

/** 在等谁、等什么：「等卖家：发货」；没写的不提，在等的任务什么都没写时说一声。 */
export function waitingText(t: Pick<DashboardTask, 'state' | 'waiting_for'>): string | null {
  const what = [t.waiting_for?.who, t.waiting_for?.what].filter(Boolean).join('：');
  if (what) return `等${what}`;
  return t.state === 'waiting' ? '没写在等什么' : null;
}

/** 要等哪几件做完；没被挡住为 null。快照里没有的那件只能写编号。 */
export function blockedText(t: DashboardTask, tasks: ReadonlyMap<string, DashboardTask>): string | null {
  const names = openBlockers(t, tasks).map((id) => `「${tasks.get(id)?.title ?? id}」`);
  return names.length > 0 ? `要等${names.join('、')}做完` : null;
}

/** 在等的分成几类，按该先看的先后；null 是没写等谁，不猜。 */
export const WAITING_ORDER: readonly (WaitingKind | null)[] = ['owner', 'external', 'date', 'internal', null];

/** 这一类在等的叫什么：「等别人」；没写等谁的就叫「在等」。 */
export const waitingLabel = (kind: WaitingKind | null | undefined): string => (kind ? WAITING_KIND_LABEL[kind] : '在等');

/** 项目现在最该先说的一件事：等你 › 受阻 › 在做 › 在等 › 已交付 › 没有动作。 */
export const PROJECT_LEADS = ['needs_you', 'blocked', 'active', 'waiting', 'delivered', 'quiet'] as const;
export type ProjectLead = (typeof PROJECT_LEADS)[number];

export const PROJECT_LEAD_LABEL: Record<ProjectLead, string> = {
  needs_you: '等你决定',
  blocked: '受阻',
  active: '在做',
  waiting: '在等',
  delivered: '已交付',
  quiet: '暂无动作',
};

/** 去哪一页处理。answered：那一页已经批过或归档了，只是快照还没跟上。 */
export interface AskTarget {
  id: string;
  answered: boolean;
}

/**
 * 等你定的一件事：没了结的待决定、等你的任务、快照里没提到的待批方案。target 是去处理的页面，没有就只能在对话里说。
 * 同一件事只有一条：待决定指着的任务、待决定或任务指着的方案，都不再单独列。project_id 是归在哪个项目（见 homeProject）。
 * covers：同一件事里别的也在等你、没有单独写决定的几份（父项或子项），由这一条代表，不另外列。
 */
export type Ask = { id: string; project_id: string | null } & (
  | { kind: 'decision'; entry: DashboardEntry; target: AskTarget | null; covers: DashboardTask[] }
  | { kind: 'task'; task: DashboardTask; target: AskTarget | null; covers: DashboardTask[] }
  | { kind: 'plan'; plan: DashboardPendingPage; target: AskTarget }
);

/** 几种等你定的混在一起时的键。 */
export const askKey = (a: Ask): string => `${a.kind}:${a.id}`;

/** 待决定的标题：写了原问题的用原问题。 */
export const decisionTitle = (d: DashboardEntry): string => d.question ?? d.title;

/** 要定的是什么。 */
export const askTitle = (a: Ask): string => (a.kind === 'decision' ? decisionTitle(a.entry) : a.kind === 'task' ? a.task.title : a.plan.title);

/** 建议变过：写了上一次的建议，而且和现在的不一样。 */
export const isAdviceChanged = (d: DashboardEntry): boolean => d.previous_recommendation !== undefined && d.previous_recommendation !== d.recommendation;

/** 一个截止和它是哪一种：decision 是最晚什么时候要本人定，due 是业务上的截止。 */
export interface KindedDeadline extends Deadline {
  kind: 'decision' | 'due';
}

export const DEADLINE_LABEL: Record<KindedDeadline['kind'], string> = { decision: '最晚决定', due: '业务截止' };

/** 一条里写着的截止，早的在前；同一刻先说要本人定的那个。下次复查（next_check_at）不是截止，不在这里。 */
export function deadlinesOf(x: Deadlines): KindedDeadline[] {
  const out: KindedDeadline[] = [];
  const add = (kind: KindedDeadline['kind'], at: string | null | undefined, precision: Deadlines['due_precision'], basis: Deadlines['due_basis']) => {
    if (at) out.push({ kind, at, ...(precision === 'day' ? { day: true } : {}), ...(basis === 'estimated' ? { estimated: true } : {}) });
  };
  add('decision', x.decision_due_at, x.decision_due_precision, x.decision_due_basis);
  add('due', x.due_at, x.due_precision, x.due_basis);
  return out.sort((a, b) => deadlineEnd(a) - deadlineEnd(b));
}

/**
 * 等你定的一件事的截止，早的在前。待决定自己没写哪一个、但写了是哪件任务的，那一个用任务的；它还代表别的几份时，同一种取最早的那个：
 * 不然被代表的那份逾期了，哪里都看不出来。估的比来源写明的还早时两个都留，真逾期不能被「预计」盖掉。方案没有截止。
 */
export function askDeadlines(a: Ask, tasks: ReadonlyMap<string, DashboardTask>): KindedDeadline[] {
  if (a.kind === 'plan') return [];
  const own = deadlinesOf(a.kind === 'task' ? a.task : a.entry);
  const task = a.kind === 'decision' && a.entry.task_id !== null ? tasks.get(a.entry.task_id) : undefined;
  const filled = [...own, ...(task ? deadlinesOf(task) : []).filter((d) => !own.some((o) => o.kind === d.kind))];
  const byEnd = (x: Deadline, y: Deadline) => deadlineEnd(x) - deadlineEnd(y);
  const all = [...filled, ...a.covers.flatMap(deadlinesOf)].sort(byEnd);
  return (['decision', 'due'] as const)
    .flatMap((kind) => {
      const same = all.filter((d) => d.kind === kind);
      const first = same[0];
      const stated = same.find((d) => !d.estimated);
      if (!first || !stated) return first ?? [];
      return deadlineEnd(first) < deadlineEnd(stated) ? [first, stated] : stated;
    })
    .sort(byEnd);
}

/** 只写得下一个时写哪个：来源写明、已经过了的优先，不然写最早的。没有截止为 null。 */
export const mainDeadline = (list: readonly KindedDeadline[], now: Date): KindedDeadline | null =>
  list.find((d) => !d.estimated && deadlineEnd(d) < now.getTime()) ?? list[0] ?? null;

/**
 * 等你定的先看哪件。发布方写了先后（priority_rank）的照它排，不重新算：卡片、汇总和这里才是同一个顺序。
 * 没写的（旧快照、等你的任务、网站上的待批方案）按较早的那个截止插进去：排在比它早到期的后面；没有截止的在最后，照原来的先后。
 */
export function orderAsks<T>(items: readonly T[], askOf: (x: T) => Ask, tasks: ReadonlyMap<string, DashboardTask>): T[] {
  const all = items.map((item) => {
    const ask = askOf(item);
    const entry = ask.kind === 'decision' ? ask.entry : null;
    const first = askDeadlines(ask, tasks)[0];
    return { item, rank: entry?.priority_rank ?? null, end: first ? deadlineEnd(first) : null, focus: entry?.is_focus === true };
  });
  // 都没有截止时相减是 NaN，排序按「一样」算，留着原来的先后
  const byEnd = (a: { end: number | null }, b: { end: number | null }) => (a.end ?? Infinity) - (b.end ?? Infinity);
  const out = all.filter((x) => x.rank !== null).sort((a, b) => a.rank! - b.rank! || byEnd(a, b));
  for (const x of all.filter((y) => y.rank === null).sort(byEnd)) {
    if (x.end === null) {
      out.push(x);
      continue;
    }
    const earlier = out.findLastIndex((y) => y.end !== null && y.end <= x.end!);
    const later = out.findIndex((y) => y.end !== null && y.end > x.end!);
    // 前面都没写截止时，放在本期重点之后、其余之前
    const at = earlier >= 0 ? earlier + 1 : later >= 0 ? later : out.findLastIndex((y) => y.focus) + 1;
    out.splice(at, 0, x);
  }
  return out.map((x) => x.item);
}

/** 批过、看过了的方案和汇报，或者已经归档的。 */
const isSettled = (ref: DashboardPageRef): boolean => (ref.type === 'plan' || ref.type === 'report') && ref.status !== 'pending';

/**
 * 先认它自己写的 page；没写时，看它的 id 或链接是不是指着一份还没批的方案，再看链接里有没有本空间的页面。
 * 只有写明 page 的才认「已经批过」：链接可能只是背景资料，那份批过了不等于这件事办完了，所以只是不再当成去处，事情照样算着。
 */
export function askTarget(d: DashboardEntry | DashboardTask, refs: Readonly<Record<string, DashboardPageRef>>, pending: readonly DashboardPendingPage[]): AskTarget | null {
  const ref = 'page' in d ? pageRef(refs, d.page) : null;
  if (ref) return { id: ref.id, answered: isSettled(ref) };
  const linked = d.links.flatMap((l) => l.page ?? []);
  const names = new Set([d.id, ...linked]);
  const plan = pending.find((p) => p.type === 'plan' && (names.has(p.id) || (p.slug !== null && names.has(p.slug))));
  const id = plan?.id ?? linked.map((x) => pageRef(refs, x)).find((r) => r !== null && !isSettled(r))?.id;
  return id === undefined ? null : { id, answered: false };
}

/** 快照里写的页面（slug 或 id）解析到哪一页；没写、解析不到为 null。 */
export function pageRef(refs: Readonly<Record<string, DashboardPageRef>>, page: string | null): DashboardPageRef | null {
  return page !== null && Object.hasOwn(refs, page) ? refs[page]! : null;
}

export interface ProjectModel {
  /** 项目 id；不属于任何项目的归到 null 这一组。 */
  id: string | null;
  project: DashboardProject | null;
  name: string;
  /** 这个项目的全部任务，父项、子项都在。 */
  tasks: DashboardTask[];
  /** 其中算一件的：还有没做完的子项的父项不在里面，它只是个标题，数的是下面各份（见 taskFamilies）。数件数、筛选都用它。 */
  units: DashboardTask[];
  /** units 按组分好的，件数也由它得出。 */
  groups: Record<TaskGroup, DashboardTask[]>;
  /** 等你定的，每件一条，按 orderAsks 的先后。 */
  asks: Ask[];
  /** 快照里还写着待决定，但那一页你已经处理过了，等 Agent 更新；不算等你定。 */
  answered: Extract<Ask, { kind: 'decision' }>[];
  /** 挂在这个项目关联的事项下、还没看的汇报：看过就行，不算等你定。 */
  reports: DashboardPendingPage[];
  commitments: DashboardEntry[];
  agenda: DashboardEntry[];
  actions: DashboardEntry[];
  verifications: DashboardEntry[];
  /** 归在别的项目、但写明和这个项目有关的（also）：只列出来，不算进这个项目的件数。等你的任务已经由这里列着的一条代表时，不再列。 */
  related: { tasks: DashboardTask[]; asks: Exclude<Ask, { kind: 'plan' }>[] };
  /** 新的在前。 */
  events: DashboardEvent[];
  /** 关联的已有页面。 */
  page: DashboardPageRef | null;
  lead: ProjectLead;
  /** 最近一条动态或任务更新的时间。 */
  lastAt: string | null;
}

export interface DashboardModel {
  /** 有内容的项目（快照里的顺序），最后是「独立事项」（有才有）。 */
  projects: ProjectModel[];
  byId: Map<string, ProjectModel>;
  tasks: Map<string, DashboardTask>;
  families: TaskFamilies;
  /** 只当标题的父项（下面还有没做完的子项）：不计数、不进分组，列任务时放在子项上面。 */
  headings: ReadonlySet<string>;
  /** 所有项目里等你定的，按 orderAsks 的先后：概览、待决定、导航上的数字都用它，不截断。 */
  asks: { ask: Ask; project: ProjectModel }[];
  /** 任务 id → 直接指着它的那一件等你定的；你已经处理过、等 Agent 更新的也在。 */
  askByTask: ReadonlyMap<string, Ask>;
  /** 各处写件数都用它：needsYou 是 asks 的条数，其余是对应那一组任务的条数。 */
  totals: { needsYou: number; active: number; blocked: number; waiting: number };
}

/** 父子任务：一件事有几份独立交付物时，每份一条，归在同一个父项下面。 */
export interface TaskFamilies {
  /** 子项 id → 同一个项目里最上面那个父项（子项没写项目时跟着父项的，写了不在清单里的不跟）；父项不在、指向自己、成环、在别的项目里的不算。 */
  parent: ReadonlyMap<string, DashboardTask>;
  /** 父项 id → 它的全部子项，快照里的先后。 */
  children: ReadonlyMap<string, readonly DashboardTask[]>;
}

function taskFamilies(list: readonly DashboardTask[], tasks: ReadonlyMap<string, DashboardTask>, projects: { has: (id: string) => boolean }): TaskFamilies {
  const parent = new Map<string, DashboardTask>();
  const children = new Map<string, DashboardTask[]>();
  const homes = new Map<string, string | null>();
  /** 自己写了项目的照它写的（不在清单里的算独立事项，不跟父项），没写的跟着父项，一层层往上。 */
  const homeOf = (t: DashboardTask): string | null => {
    const line = new Set<DashboardTask>();
    let x = t;
    while (!homes.has(x.id) && !line.has(x)) {
      line.add(x);
      const up = x.project_id === null && x.parent_id !== undefined ? tasks.get(x.parent_id) : undefined;
      if (!up) break;
      x = up;
    }
    const home = homes.get(x.id) ?? ownerProject(x, projects);
    for (const y of line) homes.set(y.id, home);
    return home;
  };
  for (const t of list) {
    let top: DashboardTask | undefined;
    const seen = new Set([t.id]);
    for (let id = t.parent_id; id !== undefined; ) {
      const up = tasks.get(id);
      if (!up) break;
      if (seen.has(up.id)) {
        top = undefined;
        break;
      }
      seen.add(up.id);
      // 再往上写明是别的项目的，不归它；没写项目的接着往上看，绕成圈的才认得出来
      if (homeOf(up) === homeOf(t)) top = up;
      else if (up.project_id !== null) break;
      id = up.parent_id;
    }
    if (!top) continue;
    parent.set(t.id, top);
    const c = children.get(top.id);
    if (c) c.push(t);
    else children.set(top.id, [t]);
  }
  return { parent, children };
}

export const LOOSE_NAME = '独立事项';

/** 「不属于任何项目」在地址和接口参数里的写法。 */
export const NO_PROJECT = '-';

/** 项目在地址里的写法。 */
export const projectKey = (id: string | null): string => id ?? NO_PROJECT;

/** 一条内容归在哪个项目：没写、写的项目不在清单里，都算独立事项。 */
export function ownerProject(x: { project_id: string | null }, projects: { has: (id: string) => boolean }): string | null {
  return x.project_id !== null && projects.has(x.project_id) ? x.project_id : null;
}

/** 时间倒序（新的在前）；同一时刻按 id，顺序稳定。 */
export function byAtDesc<T extends { at: string | null; id: string }>(a: T, b: T): number {
  const x = a.at ?? '';
  const y = b.at ?? '';
  return x === y ? (a.id < b.id ? 1 : -1) : x < y ? 1 : -1;
}

/**
 * 一条内容归在哪个项目。自己写了、而且在清单里的照它；没写的跟着它的任务，任务也没写就跟着任务的父项。
 * 动态不走这里，只认自己写的项目：翻更早的那个接口也是这样分的，两边要一致。
 */
export function homeProject(
  x: DashboardTask | DashboardEntry,
  { byId, tasks, families }: { byId: { has: (id: string) => boolean }; tasks: ReadonlyMap<string, DashboardTask>; families: TaskFamilies },
): string | null {
  const own = ownerProject(x, byId);
  if (own !== null) return own;
  const task = 'blocked_by' in x ? x : x.project_id === null && x.task_id !== null ? tasks.get(x.task_id) : undefined;
  if (!task) return null;
  const top = families.parent.get(task.id);
  return ownerProject(task, byId) ?? (top ? ownerProject(top, byId) : null);
}

export function buildModel(
  data: DashboardData,
  refs: Readonly<Record<string, DashboardPageRef>> = {},
  pending: readonly DashboardPendingPage[] = [],
): DashboardModel {
  const known = new Set(data.projects.map((p) => p.id));
  const tasks = new Map(data.tasks.map((t) => [t.id, t]));
  const families = taskFamilies(data.tasks, tasks, known);
  const homeOf = (x: DashboardTask | DashboardEntry) => homeProject(x, { byId: known, tasks, families });
  const byProject = <T>(items: readonly T[], home: (x: T) => string | null): Map<string | null, T[]> => {
    const out = new Map<string | null, T[]>();
    for (const x of items) {
      const key = home(x);
      const list = out.get(key);
      if (list) list.push(x);
      else out.set(key, [x]);
    }
    return out;
  };

  const open = data.decisions.filter(isOpenEntry).map((entry) => ({ entry, target: askTarget(entry, refs, pending) }));
  // 有决定的任务不再单列，哪怕那一页你已经处理过、等 Agent 更新
  const told = new Set(open.flatMap((d) => d.entry.task_id ?? []));
  // 还等着你的决定才能代表同一件事里别的几份：处理过的只代表它自己那份，不能让还在等的跟着消失
  const live = new Set(open.flatMap((d) => (d.target?.answered ? [] : (d.entry.task_id ?? []))));
  const partsOf = (t: DashboardTask): readonly DashboardTask[] => families.children.get(t.id) ?? [];
  const isMute = (t: DashboardTask) => t.state === 'needs_you' && !told.has(t.id);
  const isAsking = (t: DashboardTask) => live.has(t.id) || isMute(t);
  // 父子两层说的是同一件事时只列一条：决定指着父项，代表没有单独决定的子项；下面有一份在问，父项就由最先的那份代表
  const isCovered = (t: DashboardTask): boolean => live.has(families.parent.get(t.id)?.id ?? '') || partsOf(t).some(isAsking);
  const coversOf = (t: DashboardTask | undefined): DashboardTask[] => {
    if (!t) return [];
    const top = families.parent.get(t.id);
    return [...partsOf(t).filter(isMute), ...(top && isMute(top) && partsOf(top).find(isAsking) === t ? [top] : [])];
  };
  // 一件任务有几条决定时，由最先的那条代表
  const speaker = new Map<string, string>();
  for (const { entry, target } of open) if (entry.task_id !== null && !target?.answered && !speaker.has(entry.task_id)) speaker.set(entry.task_id, entry.id);
  const decisions = open.map(({ entry, target }) => ({
    kind: 'decision' as const,
    id: entry.id,
    project_id: homeOf(entry),
    entry,
    target,
    covers: entry.task_id !== null && speaker.get(entry.task_id) === entry.id ? coversOf(tasks.get(entry.task_id)) : [],
  }));
  const mine = data.tasks
    .filter((t) => isMute(t) && !isCovered(t))
    .map((task) => ({ kind: 'task' as const, id: task.id, project_id: homeOf(task), task, target: askTarget(task, refs, pending), covers: coversOf(task) }));
  const covered = new Set([...decisions, ...mine].flatMap((a) => a.target?.id ?? []));
  const queue = pending.filter((p) => !covered.has(p.id));

  const by = {
    tasks: byProject(data.tasks, homeOf),
    events: byProject([...data.events].sort(byAtDesc), (e) => ownerProject(e, known)),
    asks: byProject<(typeof decisions)[number] | (typeof mine)[number]>([...decisions, ...mine], (a) => a.project_id),
    commitments: byProject(data.commitments, homeOf),
    agenda: byProject(data.agenda, homeOf),
    actions: byProject([...data.actions].sort(byAtDesc), homeOf),
    verifications: byProject(data.verifications, homeOf),
  };
  // 还有没做完的子项的父项只是标题；自己也在等你、下面又没有一份在问的除外，不能因为当了标题就没人看见
  const lone = new Set(mine.map((a) => a.id));
  const isUnit = (t: DashboardTask) => lone.has(t.id) || !(families.children.get(t.id) ?? []).some(isOpenTask);
  // 写明还和别的项目有关的，多数快照里没有几件，先挑出来
  const alsoOf = (a: (typeof decisions)[number] | (typeof mine)[number]): readonly string[] =>
    a.kind === 'task' ? (a.task.also ?? []) : [...(a.entry.also ?? []), ...(a.entry.task_id === null ? [] : (tasks.get(a.entry.task_id)?.also ?? []))];
  const sharedTasks = data.tasks.filter((t) => t.also !== undefined && isOpenTask(t) && isUnit(t));
  const sharedAsks = [...decisions, ...mine].filter((a) => !a.target?.answered && alsoOf(a).length > 0);
  const claimed = new Set<string>();

  const make = (id: string | null, project: DashboardProject | null): ProjectModel => {
    const list = by.tasks.get(id) ?? [];
    const events = by.events.get(id) ?? [];
    const page = project ? (pageRef(refs, project.page) ?? pageRef(refs, project.id)) : null;
    // 方案、汇报用事项的 slug 挂上来；项目里写的可能是 slug，也可能是 id
    const keys = project ? [project.id, project.page, page?.slug].filter((x): x is string => !!x) : [];
    // 两个项目关联同一件事项时归前一个，不列两遍；没被任何项目认领的归独立事项
    const attached = queue.filter((p) => !claimed.has(p.id) && (!project || (p.item !== null && keys.includes(p.item))));
    for (const p of attached) claimed.add(p.id);

    const groups = Object.fromEntries(TASK_GROUPS.map((g) => [g, []])) as unknown as Record<TaskGroup, DashboardTask[]>;
    const units = list.filter(isUnit);
    for (const t of units) groups[taskGroup(t, tasks)].push(t);
    const own = by.asks.get(id) ?? [];
    // 先后等所有项目齐了一起排，见下面
    const asks: Ask[] = [
      ...own.filter((a) => !a.target?.answered),
      ...attached.filter((p) => p.type === 'plan').map((plan): Ask => ({ kind: 'plan', id: plan.id, project_id: id, plan, target: { id: plan.id, answered: false } })),
    ];
    const relatedAsks = id === null ? [] : sharedAsks.filter((a) => alsoOf(a).includes(id) && a.project_id !== id);
    // 这个项目里已经列了的等你定的，代表着哪几件任务：它们自己不再当相关任务列一遍
    const spoken = new Set([...asks, ...relatedAsks].flatMap((a) => (a.kind === 'plan' ? [] : [a.kind === 'decision' ? a.entry.task_id : a.id, ...a.covers.map((t) => t.id)])));
    const related = {
      tasks: id === null ? [] : sharedTasks.filter((t) => t.also!.includes(id) && homeOf(t) !== id && !(t.state === 'needs_you' && spoken.has(t.id))),
      asks: relatedAsks,
    };
    // 等你的只看 asks：组里的 needs_you 可能已经由别处的决定代表，或者你处理过了、等 Agent 更新
    const lead: ProjectLead = asks.length > 0 ? 'needs_you' : (PROJECT_LEADS.find((l) => l !== 'needs_you' && l !== 'quiet' && groups[l].length > 0) ?? 'quiet');
    const times = [events[0]?.at, project?.updated_at, ...list.map((t) => t.updated_at)].filter((x): x is string => !!x).sort();
    return {
      id,
      project,
      name: project?.name ?? LOOSE_NAME,
      tasks: list,
      units,
      groups,
      asks,
      answered: own.flatMap((a) => (a.kind === 'decision' && a.target?.answered ? [a] : [])),
      reports: attached.filter((p) => p.type === 'report'),
      commitments: by.commitments.get(id) ?? [],
      agenda: by.agenda.get(id) ?? [],
      actions: by.actions.get(id) ?? [],
      verifications: by.verifications.get(id) ?? [],
      related,
      events,
      page,
      lead,
      lastAt: times.at(-1) ?? null,
    };
  };

  const projects = data.projects.map((p) => make(p.id, p));
  // 独立事项放最后算：没被任何项目认领的待处理页面归到这里
  const loose = make(null, null);
  const any = [loose.tasks, loose.events, loose.asks, loose.answered, loose.reports, loose.commitments, loose.agenda, loose.actions, loose.verifications].some((l) => l.length > 0);
  const all = any ? [...projects, loose] : projects;
  const asks = orderAsks(
    all.flatMap((project) => project.asks.map((ask) => ({ ask, project }))),
    (x) => x.ask,
    tasks,
  );
  // 各项目里的先后照总的来，两处不会一处在前一处在后
  for (const p of all) p.asks = [];
  for (const { ask, project } of asks) project.asks.push(ask);
  const askByTask = new Map<string, Ask>();
  for (const a of all.flatMap((p) => [...p.asks, ...p.answered])) {
    const task = a.kind === 'decision' ? a.entry.task_id : a.kind === 'task' ? a.id : null;
    if (task !== null && !askByTask.has(task)) askByTask.set(task, a);
  }
  const sum = (f: (p: ProjectModel) => number) => all.reduce((n, p) => n + f(p), 0);
  return {
    projects: all,
    byId: new Map(projects.map((p) => [p.id!, p])),
    tasks,
    families,
    headings: new Set(data.tasks.filter((t) => !isUnit(t)).map((t) => t.id)),
    asks,
    askByTask,
    totals: {
      needsYou: sum((p) => p.asks.length),
      active: sum((p) => p.groups.active.length),
      blocked: sum((p) => p.groups.blocked.length),
      waiting: sum((p) => p.groups.waiting.length),
    },
  };
}

/** 数据是不是太久没核对：超过 15 分钟。还没有数据时不算。 */
export function isDashboardStale(checkedAt: string | null, now: Date): boolean {
  return checkedAt !== null && now.getTime() - Date.parse(checkedAt) > DASHBOARD_STALE_MS;
}

/** 负责这一节、现在取不到的来源。 */
export function brokenSources(data: Pick<DashboardData, 'health'>, section: DashboardSection): DashboardSource[] {
  return data.health.sources.filter((s) => (s.state === 'error' || s.state === 'unknown') && s.sections.includes(section));
}

/** 第一版就有的字段：每一项都写进指纹，没写的是 null。改动这张表会让升级前的指纹全部对不上，所有条目都会变成「新」。 */
const FACT_KEYS: Record<DashboardSection, readonly string[]> = {
  projects: ['name', 'stage', 'summary', 'next', 'owner', 'due_at'],
  tasks: ['project_id', 'title', 'state', 'summary', 'next', 'owner', 'due_at', 'waiting_for', 'blocked_by'],
  events: ['project_id', 'kind', 'at', 'title', 'detail'],
  decisions: ['project_id', 'title', 'summary', 'state', 'due_at', 'recommendation', 'impact', 'page'],
  commitments: ['project_id', 'title', 'summary', 'state', 'due_at', 'actor', 'next'],
  agenda: ['project_id', 'title', 'summary', 'state', 'starts_at', 'ends_at'],
  actions: ['project_id', 'title', 'summary', 'state', 'kind', 'object', 'authority'],
  verifications: ['project_id', 'title', 'summary', 'state', 'due_at', 'next'],
};

/** 一种条目里可以不写的键：第一版之后加的字段都是。 */
type AddedKey<T> = { [K in keyof T]-?: undefined extends T[K] ? K : never }[keyof T];

/**
 * 后来加的字段算不算实质变化。每加一个字段都要在这里写明，漏了通不过类型检查。
 * 算的那些写了才进指纹，照这里的先后、连着名字放在最后：没写的条目指纹和以前一样。
 * 写着一个词的，只有是这个词才算：另一个词和没写是同一个意思（截止没写精度就是有钟点，没写来历就不是估的），补写出来不算变。
 */
type Counts = boolean | string;
const ADDED_FACTS: { tasks: Record<AddedKey<DashboardTask>, Counts>; decisions: Record<AddedKey<DashboardEntry>, Counts> } = {
  tasks: {
    stage: true,
    last_result: true,
    can_prepare: true,
    decision_due_at: true,
    due_precision: 'day',
    due_basis: 'estimated',
    decision_due_precision: 'day',
    decision_due_basis: 'estimated',
    parent_id: false,
    deliverable_id: false,
    waiting_kind: false,
    also: false,
  },
  decisions: {
    question: true,
    reason: true,
    previous_recommendation: true,
    change_reason: true,
    decision_due_at: true,
    due_precision: 'day',
    due_basis: 'estimated',
    decision_due_precision: 'day',
    decision_due_basis: 'estimated',
    next_check_at: false,
    priority_rank: false,
    is_focus: false,
    also: false,
  },
};
const addedFacts = (section: DashboardSection): [key: string, counts: Counts][] => (section === 'tasks' || section === 'decisions' ? Object.entries(ADDED_FACTS[section]).filter(([, counts]) => counts !== false) : []);

/** 指纹是按哪些字段算的：它变了，库里以前记的指纹就不能直接拿来比（见 server/dashboards/parts.ts 的 recount）。 */
export const FACT_RULES = JSON.stringify(Object.entries(FACT_KEYS).map(([s, keys]) => [s, keys, addedFacts(s as DashboardSection)]));

/**
 * 一条内容里算得上「实质变化」的部分：它变了才提示「有更新」。更新时间、下次检查时间、先后、归类、材料链接变了不算。
 */
export function materialFacts(section: DashboardSection, item: DashboardData[DashboardSection][number]): string {
  const o = item as unknown as Record<string, unknown>;
  const added = addedFacts(section).flatMap(([k, counts]) => (o[k] === undefined || (counts !== true && o[k] !== counts) ? [] : [[k, o[k]]]));
  return JSON.stringify([...FACT_KEYS[section].map((k) => o[k] ?? null), ...added]);
}
