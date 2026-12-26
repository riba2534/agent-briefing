/** 每个人在每个工作台上看到第几次变化：只增不减，几台设备共用。只记「看到哪里」，和批阅、批准无关，不碰任何页面。 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import type { DashboardSection } from '../../shared/dashboard/types';
import type { DashboardRead } from '../../shared/dashboard/web';
import type { DashboardRow } from './store';

export function readOf(db: Db, dashboardId: string, userId: string): DashboardRead | null {
  return db.get<{ revision: number; at: string }>('SELECT revision, read_at AS at FROM dashboard_reads WHERE dashboard_id = ? AND user_id = ?', dashboardId, userId) ?? null;
}

/** 标为已读到 revision；比已读的早时不动，比现在的新时按现在的算。 */
export function markRead(deps: AppDeps, dashboard: DashboardRow, userId: string, revision: number): DashboardRead {
  deps.db.run(
    `INSERT INTO dashboard_reads (dashboard_id, user_id, revision, read_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (dashboard_id, user_id) DO UPDATE SET revision = excluded.revision, read_at = excluded.read_at WHERE excluded.revision > revision`,
    dashboard.id,
    userId,
    Math.min(revision, dashboard.revision),
    deps.now().toISOString(),
  );
  return readOf(deps.db, dashboard.id, userId)!;
}

/** 已读之后变过或新出现的条目 id，按节分开；从没标过已读时为空。 */
export function unreadOf(db: Db, dashboardId: string, read: DashboardRead | null): Partial<Record<DashboardSection, string[]>> {
  const out: Partial<Record<DashboardSection, string[]>> = {};
  if (!read) return out;
  for (const r of db.all<{ section: DashboardSection; item_id: string }>(
    'SELECT section, item_id FROM dashboard_items WHERE dashboard_id = ? AND changed_revision > ? ORDER BY section, item_id',
    dashboardId,
    read.revision,
  )) {
    (out[r.section] ??= []).push(r.item_id);
  }
  return out;
}
