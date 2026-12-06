/**
 * 页面列表和目录树：网页接口的空间页面列表、Agent API 的分页列表和目录树。
 */
import type { AppDeps } from '../context';
import type { Db, SqlParam } from '../db/db';
import type { FolderRow, PageRow } from '../auth/rows';
import { findFolderByPath } from '../folders';
import type { PageType } from '../../shared/briefing/types';
import type { PageListResponse, PageStatusDTO, PageTypeFilter } from '../../shared/web-api';
import { PAGE_LIST_SELECT, toPageListItem, type PageListRow } from './dto';
import { effectiveStatus, pageRef, pageUrl } from './common';
import { currentPageType, reportTypeField } from './page-type';

export const STATUS_FILTERS = ['all', 'pending', 'reviewed', 'collected', 'archived'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export function isStatusFilter(v: string): v is StatusFilter {
  return (STATUS_FILTERS as readonly string[]).includes(v);
}

/** 类型筛选：all（不传）为全部，plan 只看方案，report 只看汇报（按当前版本的类型）。 */
export const TYPE_FILTERS = ['all', 'plan', 'report'] as const satisfies readonly PageTypeFilter[];

export function isTypeFilter(v: string): v is PageTypeFilter {
  return (TYPE_FILTERS as readonly string[]).includes(v);
}

/** 页面的有效状态（已归档优先）是否落在状态筛选里。和 statusCondition 的 SQL 条件一致。 */
function matchesStatus(status: PageStatusDTO, filter: StatusFilter): boolean {
  if (filter === 'all') return status !== 'archived';
  return status === filter;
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

/**
 * folder：undefined 为整个空间，null 为空间根下直接放的页面，字符串为某个目录下直接放的页面。
 * 类型不在库里（见 page-type.ts），所以先取出范围内每个页面的状态和当前版本的哈希，在这里算
 * counts（同一个 type 范围内各状态的数量）和 typeCounts（同一个 status 范围内方案和汇报各多少），再按筛选取列表项。
 */
export function listPagesForWeb(
  db: Db,
  spaceId: string,
  folder: string | null | undefined,
  status: StatusFilter,
  type: PageTypeFilter = 'all',
): PageListResponse {
  const conds = ['p.space_id = ?'];
  const params: SqlParam[] = [spaceId];
  if (folder === null) conds.push('p.folder_id IS NULL');
  else if (folder !== undefined) {
    conds.push('p.folder_id = ?');
    params.push(folder);
  }
  const where = conds.join(' AND ');
  const scope = db.all<{ id: string; status: PageRow['status']; archived_at: string | null; current_version: number; content_hash: string | null }>(
    `SELECT p.id, p.status, p.archived_at, p.current_version, v.content_hash
     FROM pages p LEFT JOIN page_versions v ON v.page_id = p.id AND v.version = p.current_version
     WHERE ${where}`,
    ...params,
  );
  const counts = { all: 0, pending: 0, reviewed: 0, collected: 0, archived: 0 };
  const typeCounts = { plan: 0, report: 0 };
  const types = new Map<string, PageType>();
  const matched: string[] = [];
  for (const row of scope) {
    const rowType = currentPageType(db, row);
    types.set(row.id, rowType);
    const rowStatus = effectiveStatus(row);
    const typeOk = type === 'all' || rowType === type;
    const statusOk = matchesStatus(rowStatus, status);
    if (typeOk) {
      if (rowStatus === 'archived') counts.archived++;
      else {
        counts.all++;
        counts[rowStatus]++;
      }
    }
    if (statusOk) typeCounts[rowType]++;
    if (typeOk && statusOk) matched.push(row.id);
  }
  // 按类型筛选时，把这次算出的页面 id 交给 SQL，排序和条数上限照旧在 SQL 里做
  const typeCond = type === 'all' ? '' : ' AND p.id IN (SELECT value FROM json_each(?))';
  const rows =
    type !== 'all' && matched.length === 0
      ? []
      : db.all<PageListRow>(
          `${PAGE_LIST_SELECT} WHERE ${where} AND ${statusCondition(status)}${typeCond} ORDER BY p.updated_at DESC, p.id DESC LIMIT ${WEB_LIST_LIMIT}`,
          ...params,
          ...(type === 'all' ? [] : [JSON.stringify(matched)]),
        );
  return {
    items: rows.map((r) => toPageListItem(db, r, types.get(r.id))),
    counts,
    typeCounts,
  };
}

/* ---------------- Agent：GET /api/v1/pages ---------------- */

export interface AgentListQuery {
  /** 规范化后的路径；undefined 表示整个空间。 */
  path: string | undefined;
  recursive: boolean;
  status: StatusFilter;
  /** 按当前版本的类型筛选；all 为全部。 */
  type: PageTypeFilter;
  cursor: { c: string; i: string } | null;
  limit: number;
}

/** 游标记录上一页最后一条的 (created_at, id)；这两个字段不会变，翻页期间页面状态变化不会造成漏项或重复。 */
export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ c: createdAt, i: id }), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): { c: string; i: string } | null {
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { c?: unknown; i?: unknown };
    if (typeof v.c === 'string' && typeof v.i === 'string') return { c: v.c, i: v.i };
  } catch {
    /* 落到 null */
  }
  return null;
}

/** 按类型筛选时每次从库里多读的行数下限：不符合类型的行在内存里跳过，读够 limit + 1 条符合的为止。 */
const TYPE_SCAN_BATCH = 100;

export function listPagesForAgent(deps: AppDeps, spaceId: string, q: AgentListQuery) {
  const { db } = deps;
  const conds = ['p.space_id = ?'];
  const params: SqlParam[] = [spaceId];
  let missingFolder = false;
  if (q.path !== undefined && !(q.path === '/' && q.recursive)) {
    if (q.path === '/') {
      conds.push('p.folder_id IS NULL');
    } else {
      const folder = findFolderByPath(db, spaceId, q.path);
      if (!folder) missingFolder = true;
      else if (q.recursive) {
        // 按 parent_id 走真实的树取全部子孙目录，不依赖路径字符串的前缀匹配
        conds.push(
          `p.folder_id IN (
             WITH RECURSIVE sub(id) AS (
               SELECT ?
               UNION ALL
               SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id WHERE f.space_id = ?
             )
             SELECT id FROM sub)`,
        );
        params.push(folder.id, spaceId);
      } else {
        conds.push('p.folder_id = ?');
        params.push(folder.id);
      }
    }
  }
  conds.push(statusCondition(q.status));
  // 按创建时间倒序：排序键不随取走、发版、归档变化，游标翻页不会漏项
  const fetch = (after: { c: string; i: string } | null, limit: number): PageListRow[] =>
    db.all<PageListRow>(
      `${PAGE_LIST_SELECT} WHERE ${[...conds, ...(after ? ['(p.created_at < ? OR (p.created_at = ? AND p.id < ?))'] : [])].join(' AND ')}
       ORDER BY p.created_at DESC, p.id DESC LIMIT ${limit}`,
      ...params,
      ...(after ? [after.c, after.c, after.i] : []),
    );
  const typeOf = (r: PageListRow): PageType => currentPageType(db, r);
  let rows: PageListRow[] = [];
  if (missingFolder) {
    /* 目录不存在：空列表 */
  } else if (q.type === 'all') rows = fetch(q.cursor, q.limit + 1);
  else {
    // 类型不在库里：一批批往后读，在内存里筛，凑够 limit + 1 条（多的一条只用来判断还有没有下一页）
    const batch = Math.max(q.limit + 1, TYPE_SCAN_BATCH);
    let after = q.cursor;
    for (;;) {
      const chunk = fetch(after, batch);
      for (const r of chunk) {
        if (typeOf(r) === q.type) rows.push(r);
        if (rows.length > q.limit) break;
      }
      const last = chunk[chunk.length - 1];
      if (rows.length > q.limit || chunk.length < batch || !last) break;
      after = { c: last.created_at, i: last.id };
    }
  }
  const hasMore = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const items = page.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    ...reportTypeField(typeOf(r)),
    path: r.folder_path ?? '/',
    status: effectiveStatus(r),
    version: r.current_version,
    updated_at: r.updated_at,
    url: pageUrl(deps, r.id),
  }));
  // 游标指向这一页最后返回的一条：按类型筛选时，中间跳过的不符合类型的行下一页也不会出现
  const last = page[page.length - 1];
  const nextCursor = hasMore && last ? encodeCursor(last.created_at, last.id) : null;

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
