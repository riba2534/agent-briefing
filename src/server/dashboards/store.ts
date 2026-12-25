/**
 * 工作台的存取：按空间和 slug 找、没有就建。所有查询都带空间 id，别的空间里同名的工作台看不到、也碰不到。
 */
import type { AppDeps } from '../context';
import { guideUrl } from '../context';
import type { Db } from '../db/db';
import { badRequest, conflict, notFound, type ApiError } from '../lib/errors';
import { newId } from '../lib/ids';
import { SLUG_RE } from '../../shared/briefing/types';

export interface DashboardRow {
  id: string;
  space_id: string;
  slug: string;
  /** 现在用的自定义视图是第几版；null 用默认视图。 */
  template_version: number | null;
  /** 内容变化的次数；0 表示还没有快照。 */
  revision: number;
  content_hash: string | null;
  checked_at: string | null;
  updated_at: string | null;
}

/** 一个空间最多几个工作台。 */
export const DASHBOARDS_PER_SPACE_MAX = 20;

/** 不读 data：它可能有 1 MiB，要用时再单独取（见 readSnapshotData）。 */
const COLUMNS = 'id, space_id, slug, template_version, revision, content_hash, checked_at, updated_at';

export function findDashboard(db: Db, spaceId: string, slug: string): DashboardRow | undefined {
  return db.get<DashboardRow>(`SELECT ${COLUMNS} FROM dashboards WHERE space_id = ? AND slug = ?`, spaceId, slug);
}

export function listDashboards(db: Db, spaceId: string): DashboardRow[] {
  return db.all<DashboardRow>(`SELECT ${COLUMNS} FROM dashboards WHERE space_id = ? ORDER BY created_at, id`, spaceId);
}

/** 快照原文；还没有为 null。 */
export function readSnapshotData(db: Db, id: string): unknown {
  const row = db.get<{ data: string | null }>('SELECT data FROM dashboards WHERE id = ?', id);
  return row?.data ? (JSON.parse(row.data) as unknown) : null;
}

export function dashboardNotFound(deps: AppDeps, slug: string): ApiError {
  return notFound('dashboard_not_found', `这个空间里没有工作台 ${slug}`, {
    hint: `用 PUT /api/v1/dashboards/${SLUG_RE.test(slug) ? slug : '<slug>'}/snapshot 发第一份快照就会建好`,
    docs: guideUrl(deps, 'dashboard'),
  });
}

/** 这个空间里的工作台；没有时 404。 */
export function requireDashboard(deps: AppDeps, spaceId: string, slug: string): DashboardRow {
  const dashboard = findDashboard(deps.db, spaceId, slug);
  if (!dashboard) throw dashboardNotFound(deps, slug);
  return dashboard;
}

export function assertDashboardSlug(deps: AppDeps, slug: string): void {
  if (SLUG_RE.test(slug)) return;
  throw badRequest('invalid_request', '工作台的 slug 只能用小写字母、数字和连字符，1–80 个字符，首尾是字母或数字', {
    field: 'slug',
    hint: '没有特别要求就用 work-progress',
    docs: guideUrl(deps, 'dashboard'),
  });
}

/** 找到这个工作台，没有就建一行空的。在写事务里调用。 */
export function ensureDashboard(deps: AppDeps, spaceId: string, slug: string): DashboardRow {
  const found = findDashboard(deps.db, spaceId, slug);
  if (found) return found;
  const n = deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM dashboards WHERE space_id = ?', spaceId)!.n;
  if (n >= DASHBOARDS_PER_SPACE_MAX) {
    throw conflict('too_many_dashboards', `一个空间最多 ${DASHBOARDS_PER_SPACE_MAX} 个工作台`, {
      hint: '更新已有的工作台，不要每次换一个 slug',
      docs: guideUrl(deps, 'dashboard'),
    });
  }
  deps.db.run('INSERT INTO dashboards (id, space_id, slug, created_at) VALUES (?, ?, ?, ?)', newId('db'), spaceId, slug, deps.now().toISOString());
  return findDashboard(deps.db, spaceId, slug)!;
}
