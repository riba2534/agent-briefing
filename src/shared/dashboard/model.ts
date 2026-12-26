/**
 * 把快照整理成界面要用的样子：任务按项目归组，算出每个项目现在在做什么、卡在哪、等不等机主。纯函数，时间从参数传进来。
 * 所有说法只来自快照里写着的事实，不推算进度百分比。
 */
import {
  DASHBOARD_STALE_MS,
  isOpenEntry,
  type DashboardData,
  type DashboardEntry,
  type DashboardEvent,
  type DashboardProject,
  type DashboardSection,
  type DashboardSource,
  type DashboardTask,
  type TaskState,
} from './types';
import type { DashboardPageRef, DashboardPendingPage } from './web';

const CLOSED_TASKS: readonly TaskState[] = ['done', 'canceled'];
const ACTIVE_TASKS: readonly TaskState[] = ['preparing', 'running', 'reviewing', 'rework', 'verifying'];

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

/** 被别的任务挡住的算受阻，哪怕写着在做；写明了在等外面的谁、等什么的，算等外部。 */
export function taskGroup(t: DashboardTask, tasks: ReadonlyMap<string, DashboardTask>): TaskGroup {
  if (!isOpenTask(t)) return 'closed';
  if (t.state === 'needs_you') return 'needs_you';
  if (t.state === 'waiting' && t.waiting_for !== null) return 'waiting';
  if (openBlockers(t, tasks).length > 0) return 'blocked';
  if (ACTIVE_TASKS.includes(t.state)) return 'active';
  return t.state === 'waiting' || t.state === 'paused' || t.state === 'delivered' ? t.state : 'todo';
}

/** 在等谁、等什么：「等卖家：发货」；没写的不提，等外部的任务什么都没写时说一声。 */
export function waitingText(t: Pick<DashboardTask, 'state' | 'waiting_for'>): string | null {
  const what = [t.waiting_for?.who, t.waiting_for?.what].filter(Boolean).join('：');
  if (what) return `等${what}`;
  return t.state === 'waiting' ? '等外部，没写在等什么' : null;
}

/** 要等哪几件做完；没被挡住为 null。快照里没有的那件只能写编号。 */
export function blockedText(t: DashboardTask, tasks: ReadonlyMap<string, DashboardTask>): string | null {
  const names = openBlockers(t, tasks).map((id) => `「${tasks.get(id)?.title ?? id}」`);
  return names.length > 0 ? `要等${names.join('、')}做完` : null;
}

/** 项目现在最该先说的一件事：等你 › 受阻 › 在做 › 等外部 › 已交付 › 没有动作。 */
export type ProjectLead = 'needs_you' | 'blocked' | 'active' | 'waiting' | 'delivered' | 'quiet';

export const PROJECT_LEAD_LABEL: Record<ProjectLead, string> = {
  needs_you: '等你决定',
  blocked: '受阻',
  active: '在做',
  waiting: '等外部',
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
 * 同一件事只有一条：待决定指着的任务、待决定或任务指着的方案，都不再单独列。
 */
export type Ask =
  | { kind: 'decision'; id: string; entry: DashboardEntry; target: AskTarget | null }
  | { kind: 'task'; id: string; task: DashboardTask; target: AskTarget | null }
  | { kind: 'plan'; id: string; plan: DashboardPendingPage; target: AskTarget };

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
  tasks: DashboardTask[];
  groups: Record<TaskGroup, DashboardTask[]>;
  /** 等你定的，每件一条。 */
  asks: Ask[];
  /** 快照里还写着待决定，但那一页你已经处理过了，等 Agent 更新；不算等你定。 */
  answered: Extract<Ask, { kind: 'decision' }>[];
  /** 挂在这个项目关联的事项下、还没看的汇报：看过就行，不算等你定。 */
  reports: DashboardPendingPage[];
  commitments: DashboardEntry[];
  agenda: DashboardEntry[];
  actions: DashboardEntry[];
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
  /** 各处写件数都用它：needsYou 是 asks 的条数，其余是对应那一组任务的条数。 */
  totals: { needsYou: number; active: number; blocked: number; waiting: number };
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

export function buildModel(
  data: DashboardData,
  refs: Readonly<Record<string, DashboardPageRef>> = {},
  pending: readonly DashboardPendingPage[] = [],
): DashboardModel {
  const known = new Set(data.projects.map((p) => p.id));
  const tasks = new Map(data.tasks.map((t) => [t.id, t]));
  const byProject = <T extends { project_id: string | null }>(items: readonly T[]): Map<string | null, T[]> => {
    const out = new Map<string | null, T[]>();
    for (const x of items) {
      const key = ownerProject(x, known);
      const list = out.get(key);
      if (list) list.push(x);
      else out.set(key, [x]);
    }
    return out;
  };

  const decisions = data.decisions.filter(isOpenEntry).map((entry) => ({ kind: 'decision' as const, id: entry.id, project_id: entry.project_id, entry, target: askTarget(entry, refs, pending) }));
  const told = new Set(decisions.flatMap((d) => d.entry.task_id ?? []));
  const mine = data.tasks
    .filter((t) => t.state === 'needs_you' && !told.has(t.id))
    .map((task) => ({ kind: 'task' as const, id: task.id, project_id: task.project_id, task, target: askTarget(task, refs, pending) }));
  const covered = new Set([...decisions, ...mine].flatMap((a) => a.target?.id ?? []));
  const queue = pending.filter((p) => !covered.has(p.id));

  const by = {
    tasks: byProject(data.tasks),
    events: byProject([...data.events].sort(byAtDesc)),
    asks: byProject<(typeof decisions)[number] | (typeof mine)[number]>([...decisions, ...mine]),
    commitments: byProject(data.commitments),
    agenda: byProject(data.agenda),
    actions: byProject([...data.actions].sort(byAtDesc)),
  };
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
    for (const t of list) groups[taskGroup(t, tasks)].push(t);
    const own = by.asks.get(id) ?? [];
    const asks: Ask[] = [
      ...own.filter((a) => !a.target?.answered),
      ...attached.filter((p) => p.type === 'plan').map((plan): Ask => ({ kind: 'plan', id: plan.id, plan, target: { id: plan.id, answered: false } })),
    ];
    const lead: ProjectLead = asks.length > 0 ? 'needs_you' : ((['blocked', 'active', 'waiting', 'delivered'] as const).find((g) => groups[g].length > 0) ?? 'quiet');
    const times = [events[0]?.at, project?.updated_at, ...list.map((t) => t.updated_at)].filter((x): x is string => !!x).sort();
    return {
      id,
      project,
      name: project?.name ?? LOOSE_NAME,
      tasks: list,
      groups,
      asks,
      answered: own.flatMap((a) => (a.kind === 'decision' && a.target?.answered ? [a] : [])),
      reports: attached.filter((p) => p.type === 'report'),
      commitments: by.commitments.get(id) ?? [],
      agenda: by.agenda.get(id) ?? [],
      actions: by.actions.get(id) ?? [],
      events,
      page,
      lead,
      lastAt: times.at(-1) ?? null,
    };
  };

  const projects = data.projects.map((p) => make(p.id, p));
  // 独立事项放最后算：没被任何项目认领的待处理页面归到这里
  const loose = make(null, null);
  const any = [loose.tasks, loose.events, loose.asks, loose.answered, loose.reports, loose.commitments, loose.agenda, loose.actions].some((l) => l.length > 0);
  const all = any ? [...projects, loose] : projects;
  const sum = (f: (p: ProjectModel) => number) => all.reduce((n, p) => n + f(p), 0);
  return {
    projects: all,
    byId: new Map(projects.map((p) => [p.id!, p])),
    tasks,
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

/**
 * 一条内容里算得上「实质变化」的部分：它变了才提示「有更新」。更新时间、下次检查时间、材料链接变了不算。
 */
export function materialFacts(section: DashboardSection, item: DashboardData[DashboardSection][number]): string {
  const o = item as unknown as Record<string, unknown>;
  const keys: Record<DashboardSection, readonly string[]> = {
    projects: ['name', 'stage', 'summary', 'next', 'owner', 'due_at'],
    tasks: ['project_id', 'title', 'state', 'summary', 'next', 'owner', 'due_at', 'waiting_for', 'blocked_by'],
    events: ['project_id', 'kind', 'at', 'title', 'detail'],
    decisions: ['project_id', 'title', 'summary', 'state', 'due_at', 'recommendation', 'impact', 'page'],
    commitments: ['project_id', 'title', 'summary', 'state', 'due_at', 'actor', 'next'],
    agenda: ['project_id', 'title', 'summary', 'state', 'starts_at', 'ends_at'],
    actions: ['project_id', 'title', 'summary', 'state', 'kind', 'object', 'authority'],
  };
  return JSON.stringify(keys[section].map((k) => o[k] ?? null));
}
