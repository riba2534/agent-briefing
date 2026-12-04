/**
 * 页面列表和目录树：网页接口的空间页面列表、Agent API 的分页列表和目录树。
 */
import type { AppDeps } from '../context';
import type { Db, SqlParam } from '../db/db';
import type { FolderRow } from '../auth/rows';
import type { PageListResponse } from '../../shared/web-api';
import { PAGE_LIST_SELECT, toPageListItem, type PageListRow } from './dto';
import { effectiveStatus, pageRef, pageUrl } from './common';

export const STATUS_FILTERS = ['all', 'pending', 'reviewed', 'collected', 'archived'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export function isStatusFilter(v: string): v is StatusFilter {
  return (STATUS_FILTERS as readonly string[]).includes(v);
}

function statusCondition(status: StatusFilter): string {
  switch (status) {
    case 'all':
      return 'p.archived_at IS NULL';
    case 'archived':
      return 'p.archived_at IS NOT NULL';
    default:
      return `p.archived_at IS NULL AND p.status = '${status}'`;
  }
}

/* ---------------- 网页：GET /spaces/:spaceId/pages ---------------- */

export const WEB_LIST_LIMIT = 500;

/** folder：undefined 为整个空间，null 为空间根下直接放的页面，字符串为某个目录下直接放的页面。 */
export function listPagesForWeb(db: Db, spaceId: string, folder: string | null | undefined, status: StatusFilter): PageListResponse {
  const conds = ['p.space_id = ?'];
  const params: SqlParam[] = [spaceId];
  if (folder === null) conds.push('p.folder_id IS NULL');
  else if (folder !== undefined) {
    conds.push('p.folder_id = ?');
    params.push(folder);
  }
  const where = conds.join(' AND ');
  const counts = db.get<{ all_n: number | null; pending: number | null; reviewed: number | null; collected: number | null; archived: number | null }>(
    `SELECT
       SUM(CASE WHEN p.archived_at IS NULL THEN 1 ELSE 0 END) AS all_n,
       SUM(CASE WHEN p.archived_at IS NULL AND p.status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN p.archived_at IS NULL AND p.status = 'reviewed' THEN 1 ELSE 0 END) AS reviewed,
       SUM(CASE WHEN p.archived_at IS NULL AND p.status = 'collected' THEN 1 ELSE 0 END) AS collected,
       SUM(CASE WHEN p.archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived
     FROM pages p WHERE ${where}`,
    ...params,
  );
  const rows = db.all<PageListRow>(
    `${PAGE_LIST_SELECT} WHERE ${where} AND ${statusCondition(status)} ORDER BY p.updated_at DESC, p.id DESC LIMIT ${WEB_LIST_LIMIT}`,
    ...params,
  );
  return {
    items: rows.map(toPageListItem),
    counts: {
      all: counts?.all_n ?? 0,
      pending: counts?.pending ?? 0,
      reviewed: counts?.reviewed ?? 0,
      collected: counts?.collected ?? 0,
      archived: counts?.archived ?? 0,
    },
  };
}

/* ---------------- Agent：GET /api/v1/pages ---------------- */

export interface AgentListQuery {
  /** 规范化后的路径；undefined 表示整个空间。 */
  path: string | undefined;
  recursive: boolean;
  status: StatusFilter;
  cursor: { u: string; i: string } | null;
  limit: number;
}

export function encodeCursor(updatedAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ u: updatedAt, i: id }), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): { u: string; i: string } | null {
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { u?: unknown; i?: unknown };
    if (typeof v.u === 'string' && typeof v.i === 'string') return { u: v.u, i: v.i };
  } catch {
    /* 落到 null */
  }
  return null;
}

export function listPagesForAgent(deps: AppDeps, spaceId: string, q: AgentListQuery) {
  const { db } = deps;
  const conds = ['p.space_id = ?'];
  const params: SqlParam[] = [spaceId];
  let missingFolder = false;
  if (q.path !== undefined && !(q.path === '/' && q.recursive)) {
    if (q.path === '/') {
      conds.push('p.folder_id IS NULL');
    } else {
      const lower = q.path.toLowerCase();
      const folder = db.get<FolderRow>('SELECT * FROM folders WHERE space_id = ? AND path_lower = ?', spaceId, lower);
      if (!folder) missingFolder = true;
      else if (q.recursive) {
        conds.push(
          `p.folder_id IN (SELECT id FROM folders WHERE space_id = ? AND (path_lower = ? OR substr(path_lower, 1, ?) = ?))`,
        );
        params.push(spaceId, lower, lower.length + 1, `${lower}/`);
      } else {
        conds.push('p.folder_id = ?');
        params.push(folder.id);
      }
    }
  }
  conds.push(statusCondition(q.status));
  if (q.cursor) {
    conds.push('(p.updated_at < ? OR (p.updated_at = ? AND p.id < ?))');
    params.push(q.cursor.u, q.cursor.u, q.cursor.i);
  }
  const rows = missingFolder
    ? []
    : db.all<PageListRow>(
        `${PAGE_LIST_SELECT} WHERE ${conds.join(' AND ')} ORDER BY p.updated_at DESC, p.id DESC LIMIT ${q.limit + 1}`,
        ...params,
      );
  const hasMore = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const items = page.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    path: r.folder_path ?? '/',
    status: effectiveStatus(r),
    version: r.current_version,
    updated_at: r.updated_at,
    url: pageUrl(deps, r.id),
  }));
  const last = page[page.length - 1];
  const nextCursor = hasMore && last ? encodeCursor(last.updated_at, last.id) : null;

  let next: string;
  if (missingFolder) next = `目录 ${q.path} 不存在。用 GET /api/v1/folders 查看已有目录。`;
  else if (items.length === 0) next = '没有符合条件的页面。用 POST /api/v1/pages 新建。';
  else {
    const first = page[0]!;
    next = `用 GET /api/v1/pages/${pageRef(first)} 查看某个页面的状态，用 GET /api/v1/pages/${pageRef(first)}/review 取批阅结果。`;
  }
  if (nextCursor) next += ' 还有更多，带上 cursor=<next_cursor> 再取下一页。';
  return { items, next_cursor: nextCursor, next };
}

/* ---------------- Agent：GET /api/v1/folders ---------------- */

export interface AgentFolderNode {
  path: string;
  pages: number;
  children: AgentFolderNode[];
}

export function folderTreeForAgent(db: Db, spaceId: string, path: string) {
  const folders = db.all<FolderRow>('SELECT * FROM folders WHERE space_id = ? ORDER BY path_lower', spaceId);
  const counts = new Map<string | null, number>();
  for (const r of db.all<{ folder_id: string | null; n: number }>(
    'SELECT folder_id, COUNT(*) AS n FROM pages WHERE space_id = ? AND archived_at IS NULL GROUP BY folder_id',
    spaceId,
  )) {
    counts.set(r.folder_id, r.n);
  }
  const byParent = new Map<string | null, FolderRow[]>();
  for (const f of folders) {
    const list = byParent.get(f.parent_id) ?? [];
    list.push(f);
    byParent.set(f.parent_id, list);
  }
  const build = (parentId: string | null): AgentFolderNode[] =>
    (byParent.get(parentId) ?? []).map((f) => ({ path: f.path, pages: counts.get(f.id) ?? 0, children: build(f.id) }));

  if (path === '/') {
    return { path: '/', exists: true, pages: counts.get(null) ?? 0, folders: build(null) };
  }
  const root = folders.find((f) => f.path_lower === path.toLowerCase());
  if (!root) return { path, exists: false, pages: 0, folders: [] as AgentFolderNode[] };
  return { path: root.path, exists: true, pages: counts.get(root.id) ?? 0, folders: build(root.id) };
}
