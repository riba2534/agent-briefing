/**
 * 工作台的地址：/s/:spaceId/dashboard/:slug，看哪一块、筛选、搜索都写在查询参数里，可以收藏、转给自己的另一台设备。
 */
import { DASHBOARD_VIEWS, type DashboardViewName } from '../../shared/dashboard/bridge';
import { DEFAULT_DASHBOARD_SLUG, TASK_STATES, type TaskState } from '../../shared/dashboard/types';

/** custom 是自定义视图；project 是某个项目的详情（由 ?project= 决定）。 */
export type DashboardTab = DashboardViewName | 'custom' | 'project';

export interface DashboardQuery {
  /** 没写为 null：有自定义视图时落在自定义视图，否则是概览。 */
  view: DashboardViewName | 'custom' | null;
  /** 项目详情；'-' 是独立事项。 */
  project: string | null;
  /** 要滚到并展开的任务。 */
  task: string | null;
  q: string;
  state: TaskState | 'open' | null;
  owner: string | null;
  kind: string | null;
}

export const EMPTY_QUERY: DashboardQuery = { view: null, project: null, task: null, q: '', state: null, owner: null, kind: null };

export function parseDashboardQuery(search: string | URLSearchParams): DashboardQuery {
  const p = new URLSearchParams(search);
  const view = p.get('view');
  const state = p.get('state');
  return {
    view: view === 'custom' || (DASHBOARD_VIEWS as readonly (string | null)[]).includes(view) ? (view as DashboardQuery['view']) : null,
    project: p.get('project') || null,
    task: p.get('task') || null,
    q: p.get('q') ?? '',
    state: state === 'open' || (TASK_STATES as readonly (string | null)[]).includes(state) ? (state as DashboardQuery['state']) : null,
    owner: p.get('owner') || null,
    kind: p.get('kind') || null,
  };
}

export function dashboardPath(spaceId: string, slug: string = DEFAULT_DASHBOARD_SLUG): string {
  return `/s/${encodeURIComponent(spaceId)}/dashboard/${encodeURIComponent(slug)}`;
}

/** 工作台里的一个地址；只写和默认不同的参数，先后固定。 */
export function dashboardHref(spaceId: string, slug: string, query: Partial<DashboardQuery> = {}): string {
  const p = new URLSearchParams();
  for (const k of ['view', 'project', 'task', 'q', 'state', 'owner', 'kind'] as const) {
    const v = query[k];
    if (v) p.set(k, v);
  }
  const qs = p.toString();
  return `${dashboardPath(spaceId, slug)}${qs ? `?${qs}` : ''}`;
}

/** 现在显示哪一块。写了 project 又没写 view 时是项目详情。 */
export function activeTab(q: DashboardQuery, hasTemplate: boolean): DashboardTab {
  if (q.view === 'custom') return hasTemplate ? 'custom' : 'overview';
  if (q.view) return q.view;
  if (q.project) return 'project';
  if (q.task) return 'tasks';
  return hasTemplate ? 'custom' : 'overview';
}
