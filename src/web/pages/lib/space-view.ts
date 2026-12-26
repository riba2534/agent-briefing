import { PAGE_TYPE_NOUN } from '../../../shared/briefing/types';
import { DEFAULT_DASHBOARD_SLUG } from '../../../shared/dashboard/types';
import { isPageTypeFilter, type PageListResponse, type PageStatusDTO, type PageTypeFilter, type SpaceDTO } from '../../../shared/web-api';
import { dashboardPath } from '../../dashboard/url';

/** 空间名称和说明的长度上限（与接口一致）。 */
export const SPACE_NAME_MAX = 60;
export const SPACE_DESC_MAX = 200;

/** 列表的状态筛选：all 表示全部未归档页面。 */
export type StatusFilter = 'all' | PageStatusDTO;

/** 列表范围：整个空间（递归）、只看根目录、只看某个目录。 */
export type FolderScope = { kind: 'all' } | { kind: 'root' } | { kind: 'folder'; id: string };

const STATUSES: readonly StatusFilter[] = ['all', 'pending', 'reviewed', 'collected', 'archived'];

export function parseStatus(raw: string | null | undefined): StatusFilter {
  return raw && (STATUSES as readonly string[]).includes(raw) ? (raw as StatusFilter) : 'all';
}


/** 地址里的类型筛选（?type=plan|report），其他值按全部。 */
export function parseType(raw: string | null | undefined): PageTypeFilter {
  return raw && isPageTypeFilter(raw) ? raw : 'all';
}

export function parseScope(raw: string | null | undefined): FolderScope {
  if (raw === 'root') return { kind: 'root' };
  if (raw && /^fd_[A-Za-z0-9_-]+$/.test(raw)) return { kind: 'folder', id: raw };
  return { kind: 'all' };
}

/** 网站内的空间地址：/s/:spaceId?folder=…&status=…&type=… */
export function spaceHref(spaceId: string, scope: FolderScope, status: StatusFilter = 'all', type: PageTypeFilter = 'all'): string {
  const q = new URLSearchParams();
  if (scope.kind === 'root') q.set('folder', 'root');
  if (scope.kind === 'folder') q.set('folder', scope.id);
  if (status !== 'all') q.set('status', status);
  if (type !== 'all') q.set('type', type);
  const qs = q.toString();
  return `/s/${encodeURIComponent(spaceId)}${qs ? `?${qs}` : ''}`;
}

/** 「全部页面」写明了参数的地址：不带参数的 /s/:spaceId 可能换到工作台或看板，这个不会，刷新也还是列表。 */
export function allPagesHref(spaceId: string): string {
  return `/s/${encodeURIComponent(spaceId)}?status=all`;
}

/** 空间页里点了要停在列表上的链接：和 spaceHref 一样，只是空间有工作台时，全部页面写明参数。 */
export function listHref(space: Pick<SpaceDTO, 'id' | 'dashboards'>, scope: FolderScope, status: StatusFilter = 'all', type: PageTypeFilter = 'all'): string {
  const bare = scope.kind === 'all' && status === 'all' && type === 'all';
  return bare && homeDashboard(space.dashboards) !== null ? allPagesHref(space.id) : spaceHref(space.id, scope, status, type);
}

/** 空间的看板：/s/:spaceId/board */
export function boardHref(spaceId: string): string {
  return `/s/${encodeURIComponent(spaceId)}/board`;
}

/**
 * 空间的日常进度看哪个工作台：发过快照的里面，work-progress 优先，没有就用最早建的那个；一个都没有为 null。
 * 旧服务端不返回 hasSnapshot，当作发过。
 */
export function homeDashboard(dashboards: SpaceDTO['dashboards']): string | null {
  const ready = (dashboards ?? []).filter((d) => d.hasSnapshot !== false);
  return (ready.find((d) => d.slug === DEFAULT_DASHBOARD_SLUG) ?? ready[0])?.slug ?? null;
}

/** 看板的叫法：日常进度已经在工作台上看的空间里，它只留作批阅和历史查询。 */
export function boardName(dashboards: SpaceDTO['dashboards']): string {
  return homeDashboard(dashboards) === null ? '看板' : '历史看板';
}

/**
 * 打开 /s/:spaceId 时换到哪里；留在页面列表为 null。地址带任何参数都不换。
 * 有工作台时每次都换到它：空间卡片、空间切换、面包屑都是这个地址，要看列表走 listHref。
 * 没有工作台时，有事项、展示页的空间换到看板，只在刚进空间（first）时换，之后点「全部页面」照常看列表。
 */
export function landingHref(space: Pick<SpaceDTO, 'id' | 'counts' | 'dashboards'>, search: string, first: boolean): string | null {
  if (new URLSearchParams(search).toString() !== '') return null;
  const home = homeDashboard(space.dashboards);
  if (home !== null) return dashboardPath(space.id, home);
  return first && landsOnBoard(search, space.counts) ? boardHref(space.id) : null;
}

/**
 * 没有工作台的空间，进入时要不要落在看板：地址就是 /s/:spaceId（没有目录、状态、类型筛选），并且空间里有事项或展示页。
 * 旧服务端不返回 counts.live，按没有处理（和以前一样落在页面列表）。
 */
export function landsOnBoard(search: string, counts: Pick<SpaceDTO['counts'], 'live'>): boolean {
  return new URLSearchParams(search).toString() === '' && (counts.live ?? 0) > 0;
}

/** 空间设置页：/s/:spaceId/settings?tab=overview|keys */
export function spaceSettingsHref(spaceId: string, tab: 'overview' | 'keys'): string {
  return `/s/${encodeURIComponent(spaceId)}/settings?tab=${tab}`;
}

/** 批阅视图：/p/:pageId，看旧版本时带 ?v=版本号。 */
export function pageHref(pageId: string, version: number | null = null): string {
  return `/p/${encodeURIComponent(pageId)}${version === null ? '' : `?v=${version}`}`;
}

/** 页面列表接口：GET /api/web/spaces/:spaceId/pages?folderId=&status=&type= */
export function pageListPath(spaceId: string, scope: FolderScope, status: StatusFilter, type: PageTypeFilter = 'all'): string {
  const q = new URLSearchParams();
  if (scope.kind === 'root') q.set('folderId', 'root');
  if (scope.kind === 'folder') q.set('folderId', scope.id);
  if (status !== 'all') q.set('status', status);
  if (type !== 'all') q.set('type', type);
  const qs = q.toString();
  return `/api/web/spaces/${encodeURIComponent(spaceId)}/pages${qs ? `?${qs}` : ''}`;
}

/**
 * 状态的说法：plan 方案（待批阅、已批阅），report 汇报（待阅、已阅），
 * mixed 方案和汇报混在一起（待处理、已处理）。只用方案的空间一律是 plan，和以前一样。
 */
export type StatusWording = 'plan' | 'report' | 'mixed';

/** 按类型筛选和「这个空间有没有汇报」定说法：筛了汇报用汇报的说法；看全部、并且有汇报时用两类都通顺的说法。 */
export function statusWording(type: PageTypeFilter, hasReports: boolean): StatusWording {
  if (type === 'report') return 'report';
  return type === 'all' && hasReports ? 'mixed' : 'plan';
}

const PENDING_WORD: Record<StatusWording, string> = { plan: '待批阅', report: '待阅', mixed: '待处理' };
const REVIEWED_WORD: Record<StatusWording, string> = { plan: '已批阅', report: '已阅', mixed: '已处理' };

/** 待处理这一档的叫法：待批阅 / 待阅 / 待处理。 */
export function pendingWord(wording: StatusWording): string {
  return PENDING_WORD[wording];
}

export interface StatusTab {
  key: StatusFilter;
  label: string;
  count: number;
}

/**
 * 列表上方的状态标签页：全部 / 待批阅 / 已批阅 / 已被取走（汇报是待阅 / 已阅，两类都有时是待处理 / 已处理）。
 * 「已归档」只在这个范围里确实有归档页面、或者正在看归档时才出现。
 */
export function statusTabs(counts: PageListResponse['counts'], current: StatusFilter, wording: StatusWording = 'plan'): StatusTab[] {
  const tabs: StatusTab[] = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'pending', label: PENDING_WORD[wording], count: counts.pending },
    { key: 'reviewed', label: REVIEWED_WORD[wording], count: counts.reviewed },
    { key: 'collected', label: '已被取走', count: counts.collected },
  ];
  if (counts.archived > 0 || current === 'archived') {
    tabs.push({ key: 'archived', label: '已归档', count: counts.archived });
  }
  return tabs;
}

export interface TypeTab {
  key: PageTypeFilter;
  label: string;
  count: number;
}

/**
 * 状态标签页旁边的类型筛选：全部 / 方案 / 汇报，数字是同一状态范围内的数量（接口的 typeCounts）。
 * 范围里有事项、展示页（或者正在筛它们）时再加「事项」「展示」。
 */
export function typeTabs(typeCounts: NonNullable<PageListResponse['typeCounts']>, current: PageTypeFilter = 'all'): TypeTab[] {
  const item = typeCounts.item ?? 0;
  const display = typeCounts.display ?? 0;
  const tabs: TypeTab[] = [
    { key: 'all', label: '全部', count: typeCounts.plan + typeCounts.report + item + display },
    { key: 'plan', label: '方案', count: typeCounts.plan },
    { key: 'report', label: '汇报', count: typeCounts.report },
  ];
  if (item > 0 || current === 'item') tabs.push({ key: 'item', label: '事项', count: item });
  if (display > 0 || current === 'display') tabs.push({ key: 'display', label: '展示', count: display });
  return tabs;
}

/** 这一屏有没有事项、展示页：有的话也显示类型筛选（说法不变，活页不进待处理 / 已处理）。 */
export function liveInView(list: Pick<PageListResponse, 'typeCounts'> | null, type: PageTypeFilter): boolean {
  if (type === 'item' || type === 'display') return true;
  return (list?.typeCounts?.item ?? 0) + (list?.typeCounts?.display ?? 0) > 0;
}

/**
 * 这一屏有没有汇报的迹象：地址里在筛汇报、空间里有待阅的汇报，或者这个范围里有汇报（接口的 typeCounts，旧服务端没有）。
 * 有的话显示类型筛选（还要接口给了 typeCounts）、用两类都通顺的说法；只用方案的空间一律没有，列表和以前一样。
 * 筛的是方案、事项、展示页时不算：只有方案和活页的空间，筛完叫法还是待批阅、已批阅（活页不进待处理 / 已处理）。
 */
export function reportsInView(list: Pick<PageListResponse, 'typeCounts'> | null, type: PageTypeFilter, pendingReports: number | undefined): boolean {
  if (type === 'report' || (pendingReports ?? 0) > 0) return true;
  return (list?.typeCounts?.report ?? 0) > 0;
}

/** 不按目录看时（左侧「视图」）的标题。待处理这一档按空间有没有汇报取说法。 */
export function viewTitle(status: StatusFilter, wording: StatusWording = 'plan'): string {
  switch (status) {
    case 'pending':
      return PENDING_WORD[wording];
    case 'reviewed':
      return '等 Agent 取走';
    case 'collected':
      return '已被取走';
    case 'archived':
      return '已归档';
    default:
      return '全部页面';
  }
}

const TYPE_NOUN: Record<PageTypeFilter, string> = { all: '页面', ...PAGE_TYPE_NOUN };

/** 列表为空时的说明。筛了类型时说「方案」「汇报」「事项」「展示页」，否则说「页面」。 */
export function emptyListText(status: StatusFilter, type: PageTypeFilter = 'all', wording: StatusWording = 'plan'): string {
  const noun = TYPE_NOUN[type];
  switch (status) {
    case 'pending':
      return `没有${PENDING_WORD[wording]}的${noun}。`;
    case 'reviewed':
      return `没有等 Agent 取走的${noun}。`;
    case 'collected':
      return `没有已被取走的${noun}。`;
    case 'archived':
      return `没有已归档的${noun}。`;
    default:
      return `这里还没有${noun}。`;
  }
}

/** 待处理数分成要做决定的方案和只要看一眼的汇报。旧服务端没有 pendingReports 时为 null。 */
export function pendingSplit(counts: Pick<SpaceDTO['counts'], 'pending' | 'pendingReports'>): { plans: number; reports: number } | null {
  if (counts.pendingReports === undefined) return null;
  const reports = Math.min(Math.max(0, counts.pendingReports), Math.max(0, counts.pending));
  return { plans: Math.max(0, counts.pending - reports), reports };
}

/**
 * 待处理数的完整写法：「3 份待批阅 · 2 份待阅」「3 份待批阅」「2 份待阅」；没有待处理为空字符串。
 * 旧服务端（没有 pendingReports）按以前的「n 份待批阅」。
 */
export function pendingSummary(counts: Pick<SpaceDTO['counts'], 'pending' | 'pendingReports'>): string {
  const split = pendingSplit(counts) ?? { plans: Math.max(0, counts.pending), reports: 0 };
  const parts: string[] = [];
  if (split.plans > 0) parts.push(`${split.plans} 份待批阅`);
  if (split.reports > 0) parts.push(`${split.reports} 份待阅`);
  return parts.join(' · ');
}

/** 窄处的短写法：「3 · 2 待阅」「3」「2 待阅」；没有待处理为空字符串。完整写法放 title 和读屏文字里。 */
export function pendingShort(counts: Pick<SpaceDTO['counts'], 'pending' | 'pendingReports'>): string {
  const split = pendingSplit(counts) ?? { plans: Math.max(0, counts.pending), reports: 0 };
  if (split.reports === 0) return split.plans > 0 ? String(split.plans) : '';
  return split.plans > 0 ? `${split.plans} · ${split.reports} 待阅` : `${split.reports} 待阅`;
}
