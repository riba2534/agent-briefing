/** 空间和 API key 的服务函数。调用方先用 auth/access.ts 做归属检查，再把行传进来。 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import { createApiKey, MAX_ACTIVE_KEYS_PER_SPACE } from '../auth/api-keys';
import type { ApiKeyRow, SpaceRow, UserRow } from '../auth/rows';
import { badRequest, conflict } from '../lib/errors';
import { newId } from '../lib/ids';
import type { ApiKeyDTO, CreateApiKeyResponse, SpaceDTO } from '../../shared/web-api';
import { liveCounts, type LiveCounts } from '../pages/live';
import { currentPageType } from '../pages/page-type';
import { toApiKeyDTO } from './dto';

type SpaceWithCounts = SpaceRow & {
  c_pages: number;
  c_pending: number;
  c_reviewed: number;
  c_archived: number;
  c_folders: number;
  c_keys: number;
  c_unseen_notes: number;
};

const SPACE_SELECT = `SELECT s.*,
  (SELECT COUNT(*) FROM pages p WHERE p.space_id = s.id AND p.archived_at IS NULL) AS c_pages,
  (SELECT COUNT(*) FROM pages p WHERE p.space_id = s.id AND p.archived_at IS NULL AND p.status = 'pending') AS c_pending,
  (SELECT COUNT(*) FROM pages p WHERE p.space_id = s.id AND p.archived_at IS NULL AND p.status = 'reviewed') AS c_reviewed,
  (SELECT COUNT(*) FROM pages p WHERE p.space_id = s.id AND p.archived_at IS NOT NULL) AS c_archived,
  (SELECT COUNT(*) FROM folders f WHERE f.space_id = s.id) AS c_folders,
  (SELECT COUNT(*) FROM api_keys k WHERE k.space_id = s.id AND k.revoked_at IS NULL) AS c_keys,
  (SELECT COUNT(*) FROM pages p WHERE p.space_id = s.id AND p.archived_at IS NULL
     AND EXISTS (SELECT 1 FROM agent_notes n WHERE n.page_id = p.id AND n.seen_at IS NULL)) AS c_unseen_notes
FROM spaces s`;

/**
 * 各空间待处理（未归档、pending）的页面里当前版本是汇报的有多少。类型不在库里（见 pages/page-type.ts），
 * 取出这些页面逐个查（按 (页面, 版本) 缓存）。where 限定空间范围（条件里只有一个参数）。
 */
function pendingReportCounts(db: Db, where: string, param: string): Map<string, number> {
  const rows = db.all<{ space_id: string; id: string; current_version: number }>(
    `SELECT p.space_id, p.id, p.current_version FROM pages p
     WHERE ${where} AND p.archived_at IS NULL AND p.status = 'pending'`,
    param,
  );
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (currentPageType(db, row) === 'report') counts.set(row.space_id, (counts.get(row.space_id) ?? 0) + 1);
  }
  return counts;
}

/** 各空间的工作台，先建的在前。where 限定空间范围（条件里只有一个参数）。 */
function spaceDashboards(db: Db, where: string, param: string): Map<string, NonNullable<SpaceDTO['dashboards']>> {
  const out = new Map<string, NonNullable<SpaceDTO['dashboards']>>();
  for (const r of db.all<{ space_id: string; slug: string; revision: number }>(
    `SELECT p.space_id, p.slug, p.revision FROM dashboards p WHERE ${where} ORDER BY p.created_at, p.id`,
    param,
  )) {
    const dashboard = { slug: r.slug, hasSnapshot: r.revision > 0 };
    const list = out.get(r.space_id);
    if (list) list.push(dashboard);
    else out.set(r.space_id, [dashboard]);
  }
  return out;
}

function toSpaceDTO(row: SpaceWithCounts, pendingReports: number, live: LiveCounts | undefined, dashboards: SpaceDTO['dashboards']): SpaceDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    counts: {
      pages: row.c_pages,
      pending: row.c_pending,
      pendingReports,
      reviewed: row.c_reviewed,
      archived: row.c_archived,
      folders: row.c_folders,
      keys: row.c_keys,
      unseenNotes: row.c_unseen_notes,
      // 没有活页的空间不带这三项（和以前的响应一样），前端按 0 处理
      ...(live ? { live: live.live, items: live.items, itemsNeedYou: live.needsYou } : {}),
    },
    ...(dashboards ? { dashboards } : {}),
  };
}

/* ---------------- 空间 ---------------- */

export function listSpaces(db: Db, owner: UserRow): SpaceDTO[] {
  const scope = 'p.space_id IN (SELECT id FROM spaces WHERE owner_id = ?)';
  const reports = pendingReportCounts(db, scope, owner.id);
  const live = liveCounts(db, scope, owner.id);
  const dashboards = spaceDashboards(db, scope, owner.id);
  return db
    .all<SpaceWithCounts>(`${SPACE_SELECT} WHERE s.owner_id = ? ORDER BY s.updated_at DESC, s.rowid DESC`, owner.id)
    .map((row) => toSpaceDTO(row, reports.get(row.id) ?? 0, live.get(row.id), dashboards.get(row.id)));
}

/** 空间 DTO（带计数）。调用前必须已经用 getOwnedSpace 做过归属检查。 */
export function spaceDTO(db: Db, space: SpaceRow): SpaceDTO {
  const row = db.get<SpaceWithCounts>(`${SPACE_SELECT} WHERE s.id = ?`, space.id);
  if (!row) throw new Error(`空间 ${space.id} 在归属检查之后消失了`);
  const scope = 'p.space_id = ?';
  return toSpaceDTO(
    row,
    pendingReportCounts(db, scope, space.id).get(space.id) ?? 0,
    liveCounts(db, scope, space.id).get(space.id),
    spaceDashboards(db, scope, space.id).get(space.id),
  );
}

export function createSpace(deps: AppDeps, owner: UserRow, input: { name: string; description?: string }): SpaceDTO {
  const now = deps.now().toISOString();
  const row: SpaceRow = {
    id: newId('sp'),
    owner_id: owner.id,
    name: input.name,
    description: input.description ?? '',
    created_at: now,
    updated_at: now,
  };
  deps.db.run(
    `INSERT INTO spaces (id, owner_id, name, description, created_at, updated_at)
     VALUES (:id, :owner_id, :name, :description, :created_at, :updated_at)`,
    { ...row },
  );
  return spaceDTO(deps.db, row);
}

export function updateSpace(deps: AppDeps, space: SpaceRow, input: { name?: string; description?: string }): SpaceDTO {
  if (input.name !== undefined || input.description !== undefined) {
    deps.db.run(
      'UPDATE spaces SET name = ?, description = ?, updated_at = ? WHERE id = ?',
      input.name ?? space.name,
      input.description ?? space.description,
      deps.now().toISOString(),
      space.id,
    );
  }
  return spaceDTO(deps.db, space);
}

/** 删除空间：confirmName 必须等于空间名。目录、页面、版本、批阅、批注、key 由外键级联删除。 */
export function deleteSpace(deps: AppDeps, space: SpaceRow, confirmName: string): void {
  if (confirmName.trim() !== space.name) {
    throw badRequest('confirm_mismatch', '输入的名称和空间名称不一致', {
      field: 'confirmName',
      hint: `请输入空间名称「${space.name}」确认删除`,
    });
  }
  deps.db.tx(() => {
    deps.db.run('DELETE FROM spaces WHERE id = ?', space.id);
  });
}

/* ---------------- API key ---------------- */

/** 有效的在前，各自按创建时间倒序。 */
export function listKeys(db: Db, space: SpaceRow): ApiKeyDTO[] {
  return db
    .all<ApiKeyRow>(
      `SELECT * FROM api_keys WHERE space_id = ?
       ORDER BY (revoked_at IS NOT NULL) ASC, created_at DESC, rowid DESC`,
      space.id,
    )
    .map(toApiKeyDTO);
}

/** 新建 key；每个空间最多 MAX_ACTIVE_KEYS_PER_SPACE 个有效 key。完整 key 只在返回值里出现一次。 */
export function createKeyForSpace(deps: AppDeps, space: SpaceRow, user: UserRow, name: string): CreateApiKeyResponse {
  return deps.db.tx(() => {
    const active =
      deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM api_keys WHERE space_id = ? AND revoked_at IS NULL', space.id)
        ?.n ?? 0;
    if (active >= MAX_ACTIVE_KEYS_PER_SPACE) {
      throw conflict('key_limit', `每个空间最多 ${MAX_ACTIVE_KEYS_PER_SPACE} 个有效 API key`, {
        hint: '先吊销不再使用的 key，再新建',
      });
    }
    const { row, secret } = createApiKey(deps, { spaceId: space.id, name, createdBy: user.id });
    return { key: toApiKeyDTO(row), secret };
  });
}

/** 吊销 key；已吊销的直接返回。 */
export function revokeKey(deps: AppDeps, key: ApiKeyRow): ApiKeyDTO {
  if (key.revoked_at) return toApiKeyDTO(key);
  const now = deps.now().toISOString();
  deps.db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now, key.id);
  const row = deps.db.get<ApiKeyRow>('SELECT * FROM api_keys WHERE id = ?', key.id);
  return toApiKeyDTO(row ?? { ...key, revoked_at: now });
}
