import type { PageListResponse, PageStatusDTO } from '../../../shared/web-api';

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

export function parseScope(raw: string | null | undefined): FolderScope {
  if (raw === 'root') return { kind: 'root' };
  if (raw && /^fd_[A-Za-z0-9_-]+$/.test(raw)) return { kind: 'folder', id: raw };
  return { kind: 'all' };
}

/** 网站内的空间地址：/s/:spaceId?folder=…&status=… */
export function spaceHref(spaceId: string, scope: FolderScope, status: StatusFilter = 'all'): string {
  const q = new URLSearchParams();
  if (scope.kind === 'root') q.set('folder', 'root');
  if (scope.kind === 'folder') q.set('folder', scope.id);
  if (status !== 'all') q.set('status', status);
  const qs = q.toString();
  return `/s/${encodeURIComponent(spaceId)}${qs ? `?${qs}` : ''}`;
}

/** 空间设置页：/s/:spaceId/settings?tab=overview|keys */
export function spaceSettingsHref(spaceId: string, tab: 'overview' | 'keys'): string {
  return `/s/${encodeURIComponent(spaceId)}/settings?tab=${tab}`;
}

/** 批阅视图：/p/:pageId，看旧版本时带 ?v=版本号。 */
export function pageHref(pageId: string, version: number | null = null): string {
  return `/p/${encodeURIComponent(pageId)}${version === null ? '' : `?v=${version}`}`;
}

/** 页面列表接口：GET /api/web/spaces/:spaceId/pages?folderId=&status= */
export function pageListPath(spaceId: string, scope: FolderScope, status: StatusFilter): string {
  const q = new URLSearchParams();
  if (scope.kind === 'root') q.set('folderId', 'root');
  if (scope.kind === 'folder') q.set('folderId', scope.id);
  if (status !== 'all') q.set('status', status);
  const qs = q.toString();
  return `/api/web/spaces/${encodeURIComponent(spaceId)}/pages${qs ? `?${qs}` : ''}`;
}

export interface StatusTab {
  key: StatusFilter;
  label: string;
  count: number;
}

/**
 * 列表上方的状态标签页：全部 / 待批阅 / 已批阅 / 已被取走。
 * 「已归档」只在这个范围里确实有归档页面、或者正在看归档时才出现。
 */
export function statusTabs(counts: PageListResponse['counts'], current: StatusFilter): StatusTab[] {
  const tabs: StatusTab[] = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'pending', label: '待批阅', count: counts.pending },
    { key: 'reviewed', label: '已批阅', count: counts.reviewed },
    { key: 'collected', label: '已被取走', count: counts.collected },
  ];
  if (counts.archived > 0 || current === 'archived') {
    tabs.push({ key: 'archived', label: '已归档', count: counts.archived });
  }
  return tabs;
}

/** 不按目录看时（左侧「视图」）的标题。 */
export function viewTitle(status: StatusFilter): string {
  switch (status) {
    case 'pending':
      return '待批阅';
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

/** 列表为空时的说明。 */
export function emptyListText(status: StatusFilter): string {
  switch (status) {
    case 'pending':
      return '没有待批阅的页面。';
    case 'reviewed':
      return '没有等 Agent 取走的页面。';
    case 'collected':
      return '没有已被取走的页面。';
    case 'archived':
      return '没有已归档的页面。';
    default:
      return '这里还没有页面。';
  }
}
