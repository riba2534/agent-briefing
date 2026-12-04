import type { Db } from './db/db';
import { newId } from './lib/ids';
import type { FolderRow } from './auth/rows';

/**
 * 相当于 mkdir -p：按规范化后的段逐级查找（不区分大小写），不存在就创建。
 * 返回最后一级目录的 id（segments 为空时是 null，表示空间根）和新建的目录路径列表。
 * 调用方负责先用 normalizeFolderPath 规范化，并在事务里调用。
 */
export function ensureFolderPath(
  db: Db,
  spaceId: string,
  segments: string[],
  nowIso: string,
): { folderId: string | null; created: string[] } {
  let parentId: string | null = null;
  let parentPath = '';
  const created: string[] = [];
  for (const name of segments) {
    const path = `${parentPath}/${name}`;
    const existing: FolderRow | undefined = db.get<FolderRow>(
      'SELECT * FROM folders WHERE space_id = ? AND path_lower = ?',
      spaceId,
      path.toLowerCase(),
    );
    if (existing) {
      parentId = existing.id;
      parentPath = existing.path;
      continue;
    }
    const id = newId('fd');
    db.run(
      `INSERT INTO folders (id, space_id, parent_id, name, path, path_lower, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      spaceId,
      parentId,
      name,
      path,
      path.toLowerCase(),
      nowIso,
    );
    created.push(path);
    parentId = id;
    parentPath = path;
  }
  return { folderId: parentId, created };
}

/** 目录 id 对应的路径；null 表示根目录 '/'。 */
export function folderPath(db: Db, folderId: string | null): string {
  if (!folderId) return '/';
  return db.get<{ path: string }>('SELECT path FROM folders WHERE id = ?', folderId)?.path ?? '/';
}
