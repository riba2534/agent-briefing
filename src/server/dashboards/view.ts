/** 工作台的网页数据（GET /api/web/spaces/:spaceId/dashboards/:slug）：快照、上次好的内容、个人已读和空间里的页面拼在一起。 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import type { PageRow } from '../auth/rows';
import { VersionCache } from '../lib/version-cache';
import { effectiveStatus } from '../pages/common';
import { pendingQueue } from '../pages/live';
import { currentPageType } from '../pages/page-type';
import { DASHBOARD_PARTS, DASHBOARD_SECTIONS, type DashboardLists, type DashboardPart } from '../../shared/dashboard/types';
import { normalizeSnapshot } from '../../shared/dashboard/validate';
import type { DashboardPageRef, DashboardResponse } from '../../shared/dashboard/web';
import { shownData, type ShownData } from './parts';
import { readOf, unreadOf } from './reads';
import { readSnapshotData, type DashboardRow } from './store';
import { issueDashboardUrl } from './templates';

/**
 * 解析好的快照，按（工作台，revision）缓存：开着的每个页面每 20 秒来取一次，绝大多数时候内容没变，不用每次把整份快照重新解析一遍。
 * 同一个 revision 显示出来的东西不变（顶上来的旧内容只在来源恢复、也就是内容变了时才换）。一份可能有几 MB，只留最近几份。
 */
const shownCache = new VersionCache<ShownData>(8);

function shownOf(db: Db, { id, revision }: DashboardRow): ShownData {
  const cached = shownCache.get(db, id, revision);
  if (cached) return cached;
  const shown = shownData(db, id, normalizeSnapshot(readSnapshotData(db, id)));
  shownCache.set(db, id, revision, shown);
  return shown;
}

/** since 是对方手上那份的 revision：只带之后变过的节；不传、或者比现在的还大（库恢复过备份）时全带。 */
export function dashboardForWeb(deps: AppDeps, dashboard: DashboardRow, userId: string, since: number | undefined): DashboardResponse {
  const { db } = deps;
  const { id, space_id: spaceId, revision, template_version: version } = dashboard;
  const { data, fallback, eventsCursor } = shownOf(db, dashboard);
  const saved = db.all<{ part: DashboardPart; hash: string; changed_revision: number }>('SELECT part, hash, changed_revision FROM dashboard_parts WHERE dashboard_id = ?', id);
  const parts = since === undefined || since > revision ? DASHBOARD_PARTS : saved.filter((p) => p.changed_revision > since).map((p) => p.part);
  const read = readOf(db, id, userId);
  return {
    slug: dashboard.slug,
    serverNow: deps.now().toISOString(),
    revision,
    checkedAt: dashboard.checked_at,
    updatedAt: dashboard.updated_at,
    parts: Object.fromEntries(parts.map((p) => [p, data[p]])),
    hashes: Object.fromEntries(saved.map((p) => [p.part, p.hash.slice(0, 16)])),
    fallback,
    unread: unreadOf(db, id, read),
    read,
    refs: pageRefs(db, spaceId, data),
    pending: pendingQueue(db, spaceId),
    eventsCursor,
    template: version === null ? null : { version, url: issueDashboardUrl(deps, id, version) },
  };
}

/** 这些内容里提到的本空间页面（slug 或 pg_ id），以及和项目 id 同名的事项；已归档的也给，找不到的不列。 */
export function pageRefs(db: Db, spaceId: string, data: Partial<DashboardLists>): Record<string, DashboardPageRef> {
  const named = new Set<string>();
  for (const section of DASHBOARD_SECTIONS) {
    for (const item of data[section] ?? []) {
      if ('page' in item && item.page) named.add(item.page);
      for (const link of [...item.links, ...item.evidence]) if (link.page) named.add(link.page);
    }
  }
  const projects = new Set(data.projects?.map((p) => p.id));
  const keys = JSON.stringify([...new Set([...named, ...projects])]);
  const refs: Record<string, DashboardPageRef> = {};
  for (const row of db.all<Pick<PageRow, 'id' | 'slug' | 'title' | 'status' | 'archived_at' | 'current_version'>>(
    `SELECT id, slug, title, status, archived_at, current_version FROM pages
     WHERE space_id = ? AND (slug IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?)))`,
    spaceId,
    keys,
    keys,
  )) {
    const type = currentPageType(db, row);
    const ref: DashboardPageRef = { id: row.id, slug: row.slug, title: row.title, type, status: effectiveStatus(row) };
    if (named.has(row.id)) refs[row.id] = ref;
    if (row.slug && (named.has(row.slug) || (type === 'item' && projects.has(row.slug)))) refs[row.slug] = ref;
  }
  return refs;
}
