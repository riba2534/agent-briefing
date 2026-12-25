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
export const isActiveTask = (t: Pick<DashboardTask, 'state'>): boolean => ACTIVE_TASKS.includes(t.state);

/** 项目现在最该先说的一件事：等你 › 受阻 › 在做 › 等外部 › 没有动作。 */
export type ProjectLead = 'needs_you' | 'blocked' | 'active' | 'waiting' | 'quiet';

export const PROJECT_LEAD_LABEL: Record<ProjectLead, string> = {
  needs_you: '等你决定',
  blocked: '受阻',
  active: '在做',
  waiting: '等外部',
  quiet: '暂无动作',
};

export interface ProjectModel {
  /** 项目 id；不属于任何项目的归到 null 这一组。 */
  id: string | null;
  project: DashboardProject | null;
  name: string;
  tasks: DashboardTask[];
  /** 正在做的（准备、在做、复核、返工、验证）。 */
  active: DashboardTask[];
  /** 被还没完成的任务挡住的。 */
  blocked: DashboardTask[];
  waiting: DashboardTask[];
  /** 等机主的任务；已经有一条没定的待决定指着它的不重复列。 */
  needsYou: DashboardTask[];
  /** 还没定的。 */
  decisions: DashboardEntry[];
  commitments: DashboardEntry[];
  agenda: DashboardEntry[];
  actions: DashboardEntry[];
  /** 新的在前。 */
  events: DashboardEvent[];
  /** 挂在这个项目关联的事项下、还没处理的方案和汇报；已经写进 decisions 的不重复列。 */
  pending: DashboardPendingPage[];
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
  /** needsYou 是各处「等你定」的唯一口径：没定的待决定 + 等你的任务 + 待批的方案，每件事只算一次。 */
  totals: { needsYou: number; active: number; blocked: number; waiting: number };
}

export const LOOSE_NAME = '独立事项';

/** 时间倒序（新的在前）；同一时刻按 id，顺序稳定。 */
export function byAtDesc<T extends { at: string | null; id: string }>(a: T, b: T): number {
  const x = a.at ?? '';
  const y = b.at ?? '';
  return x === y ? (a.id < b.id ? 1 : -1) : x < y ? 1 : -1;
}

/** 任务被哪些还没完成的任务挡住；快照里找不到的也算（不知道就不能说已经解除）。 */
export function openBlockers(t: DashboardTask, tasks: ReadonlyMap<string, DashboardTask>): string[] {
  if (!isOpenTask(t)) return [];
  return t.blocked_by.filter((id) => {
    const b = tasks.get(id);
    return !b || isOpenTask(b);
  });
}

function group<T extends { project_id: string | null }>(items: readonly T[], known: ReadonlySet<string>): Map<string | null, T[]> {
  const out = new Map<string | null, T[]>();
  for (const x of items) {
    const key = x.project_id !== null && known.has(x.project_id) ? x.project_id : null;
    const list = out.get(key);
    if (list) list.push(x);
    else out.set(key, [x]);
  }
  return out;
}

export function buildModel(
  data: DashboardData,
  refs: Readonly<Record<string, DashboardPageRef>> = {},
  pending: readonly DashboardPendingPage[] = [],
): DashboardModel {
  const known = new Set(data.projects.map((p) => p.id));
  const tasks = new Map(data.tasks.map((t) => [t.id, t]));
  const own = <K extends string>(o: Readonly<Record<K, DashboardPageRef>>, k: K | null): DashboardPageRef | null => (k !== null && Object.hasOwn(o, k) ? o[k] : null);
  const by = {
    tasks: group(data.tasks, known),
    events: group([...data.events].sort(byAtDesc), known),
    decisions: group(data.decisions.filter(isOpenEntry), known),
    commitments: group(data.commitments, known),
    agenda: group(data.agenda, known),
    actions: group([...data.actions].sort(byAtDesc), known),
  };
  // 待决定里已经写明去哪一页处理的，不再从待处理队列里列一遍
  const covered = new Set(data.decisions.flatMap((d) => own(refs, d.page)?.id ?? []));
  const queue = pending.filter((p) => !covered.has(p.id));
  const claimed = new Set<string>();
  // 同一件事既是等你的任务、又写了待决定：只算待决定那一条
  const asked = new Set(data.decisions.filter(isOpenEntry).flatMap((d) => d.task_id ?? []));

  const make = (id: string | null, project: DashboardProject | null): ProjectModel => {
    const list = by.tasks.get(id) ?? [];
    const events = by.events.get(id) ?? [];
    const decisions = by.decisions.get(id) ?? [];
    const page = project ? (own(refs, project.page) ?? own(refs, project.id)) : null;
    const keys = project ? [project.id, project.page, page?.id].filter((x): x is string => !!x) : [];
    const mine = project ? queue.filter((p) => p.item !== null && keys.includes(p.item)) : queue.filter((p) => !claimed.has(p.id));
    for (const p of mine) claimed.add(p.id);
    const needsYou = list.filter((t) => t.state === 'needs_you' && !asked.has(t.id));
    const blocked = list.filter((t) => openBlockers(t, tasks).length > 0);
    const active = list.filter(isActiveTask);
    const waiting = list.filter((t) => t.state === 'waiting');
    const lead: ProjectLead =
      needsYou.length + decisions.length + mine.filter((p) => p.type === 'plan').length > 0
        ? 'needs_you'
        : blocked.length > 0
          ? 'blocked'
          : active.length > 0
            ? 'active'
            : waiting.length > 0
              ? 'waiting'
              : 'quiet';
    const times = [events[0]?.at, project?.updated_at, ...list.map((t) => t.updated_at)].filter((x): x is string => !!x).sort();
    return {
      id,
      project,
      name: project?.name ?? LOOSE_NAME,
      tasks: list,
      active,
      blocked,
      waiting,
      needsYou,
      decisions,
      commitments: by.commitments.get(id) ?? [],
      agenda: by.agenda.get(id) ?? [],
      actions: by.actions.get(id) ?? [],
      events,
      pending: mine,
      page,
      lead,
      lastAt: times.at(-1) ?? null,
    };
  };

  const projects = data.projects.map((p) => make(p.id, p));
  // 独立事项放最后算：没被任何项目认领的待处理页面归到这里
  const loose = make(null, null);
  const any = [loose.tasks, loose.events, loose.decisions, loose.commitments, loose.agenda, loose.actions, loose.pending].some((l) => l.length > 0);
  const all = any ? [...projects, loose] : projects;
  const sum = (f: (p: ProjectModel) => number) => all.reduce((n, p) => n + f(p), 0);
  return {
    projects: all,
    byId: new Map(projects.map((p) => [p.id!, p])),
    tasks,
    totals: {
      needsYou: sum((p) => p.decisions.length + p.needsYou.length + p.pending.filter((x) => x.type === 'plan').length),
      active: sum((p) => p.active.length),
      blocked: sum((p) => p.blocked.length),
      waiting: sum((p) => p.waiting.length),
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
