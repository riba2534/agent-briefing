/**
 * 网页接口的归属检查。所有按 id 访问空间、目录、页面、批注、key 的路由都必须经过这里，
 * 不属于当前用户的对象一律返回和「不存在」相同的 404，不泄露存在性。
 */
import { notFound } from '../lib/errors';
import type { Db } from '../db/db';
import type { AnnotationRow, ApiKeyRow, FolderRow, PageRow, SpaceRow, UserRow } from './rows';

export function getOwnedSpace(db: Db, user: UserRow, spaceId: string): SpaceRow {
  const row = db.get<SpaceRow>('SELECT * FROM spaces WHERE id = ? AND owner_id = ?', spaceId, user.id);
  if (!row) throw notFound('space_not_found', '空间不存在');
  return row;
}

export function getOwnedFolder(db: Db, user: UserRow, folderId: string): FolderRow {
  const row = db.get<FolderRow>(
    `SELECT f.* FROM folders f JOIN spaces s ON s.id = f.space_id WHERE f.id = ? AND s.owner_id = ?`,
    folderId,
    user.id,
  );
  if (!row) throw notFound('folder_not_found', '目录不存在');
  return row;
}

export function getOwnedPage(db: Db, user: UserRow, pageId: string): PageRow {
  const row = db.get<PageRow>(
    `SELECT p.* FROM pages p JOIN spaces s ON s.id = p.space_id WHERE p.id = ? AND s.owner_id = ?`,
    pageId,
    user.id,
  );
  if (!row) throw notFound('page_not_found', '页面不存在');
  return row;
}

export function getOwnedAnnotation(db: Db, user: UserRow, annotationId: string): AnnotationRow {
  const row = db.get<AnnotationRow>(
    `SELECT a.* FROM annotations a JOIN pages p ON p.id = a.page_id JOIN spaces s ON s.id = p.space_id
     WHERE a.id = ? AND s.owner_id = ?`,
    annotationId,
    user.id,
  );
  if (!row) throw notFound('annotation_not_found', '批注不存在');
  return row;
}

export function getOwnedApiKey(db: Db, user: UserRow, keyId: string): ApiKeyRow {
  const row = db.get<ApiKeyRow>(
    `SELECT k.* FROM api_keys k JOIN spaces s ON s.id = k.space_id WHERE k.id = ? AND s.owner_id = ?`,
    keyId,
    user.id,
  );
  if (!row) throw notFound('key_not_found', 'API key 不存在');
  return row;
}

/** Agent API：在 key 所属空间里按 id 或 slug 找页面；找不到返回 undefined。 */
export function findPageByRef(db: Db, spaceId: string, ref: string): PageRow | undefined {
  if (ref.startsWith('pg_')) {
    const byId = db.get<PageRow>('SELECT * FROM pages WHERE id = ? AND space_id = ?', ref, spaceId);
    if (byId) return byId;
  }
  return db.get<PageRow>('SELECT * FROM pages WHERE slug = ? AND space_id = ?', ref, spaceId);
}
