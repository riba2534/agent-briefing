/**
 * 目录树的服务函数：建树、新建、重命名 / 移动、删除。
 * 调用方先用 auth/access.ts 做归属检查，再把空间行、目录行传进来；这里再确认上级目录和空间属于同一个空间。
 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import type { FolderRow, SpaceRow } from '../auth/rows';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { checkFolderName, FOLDER_MAX_DEPTH } from '../../shared/folder-path';
import type { FolderNodeDTO, FolderTreeResponse } from '../../shared/web-api';

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const HAN_START = /^\p{Script=Han}/u;

/** 同级目录排序：数字、字母开头的在前，汉字开头的在后（按拼音）；数字按数值比较。 */
function sortNodes(nodes: FolderNodeDTO[]): void {
  const group = (name: string) => (HAN_START.test(name) ? 1 : 0);
  nodes.sort((a, b) => group(a.name) - group(b.name) || collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
  for (const n of nodes) sortNodes(n.children);
}

export interface FolderTree extends FolderTreeResponse {
  byId: Map<string, FolderNodeDTO>;
}

/**
 * 整个空间的目录树。pageCount 只算直接放在该目录下的未归档页面；
 * pendingCount 算该目录及子孙目录下 status=pending 且未归档的页面。
 */
export function buildFolderTree(db: Db, spaceId: string): FolderTree {
  const rows = db.all<FolderRow>('SELECT * FROM folders WHERE space_id = ?', spaceId);
  const counts = db.all<{ folder_id: string | null; pages: number; pending: number }>(
    `SELECT folder_id, COUNT(*) AS pages, COALESCE(SUM(status = 'pending'), 0) AS pending
     FROM pages WHERE space_id = ? AND archived_at IS NULL GROUP BY folder_id`,
    spaceId,
  );
  const direct = new Map<string | null, { pages: number; pending: number }>();
  for (const c of counts) direct.set(c.folder_id, { pages: c.pages, pending: c.pending });

  const byId = new Map<string, FolderNodeDTO>();
  for (const r of rows) {
    const d = direct.get(r.id);
    byId.set(r.id, {
      id: r.id,
      name: r.name,
      path: r.path,
      parentId: r.parent_id,
      pageCount: d?.pages ?? 0,
      pendingCount: d?.pending ?? 0,
      children: [],
    });
  }
  const roots: FolderNodeDTO[] = [];
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  // pendingCount 从直接计数累加成子树合计（后序遍历）
  const accumulate = (node: FolderNodeDTO): number => {
    for (const child of node.children) node.pendingCount += accumulate(child);
    return node.pendingCount;
  };
  for (const r of roots) accumulate(r);
  sortNodes(roots);
  return { folders: roots, rootPageCount: direct.get(null)?.pages ?? 0, byId };
}

function folderNode(db: Db, spaceId: string, folderId: string): FolderNodeDTO {
  const node = buildFolderTree(db, spaceId).byId.get(folderId);
  if (!node) throw notFound('folder_not_found', '目录不存在');
  return node;
}

function depthOf(path: string): number {
  return path.split('/').length - 1;
}

function validName(name: string): string {
  const err = checkFolderName(name);
  if (err) throw badRequest('invalid_request', err, { field: 'name' });
  return name.trim();
}

function tooDeep(): ApiError {
  return badRequest('too_deep', `目录最多 ${FOLDER_MAX_DEPTH} 层`, { hint: '把目录放到更浅的位置，或者减少层级' });
}

function folderExists(path: string): ApiError {
  return conflict('folder_exists', `同一位置已有同名目录：${path}`, {
    field: 'name',
    hint: '同一上级目录下的名称不区分大小写，换一个名称',
  });
}

function parentNotFound(): ApiError {
  return notFound('folder_not_found', '上级目录不存在', { field: 'parentId' });
}

function pathTaken(db: Db, spaceId: string, path: string, exceptId: string | null): boolean {
  const row = db.get<{ id: string }>('SELECT id FROM folders WHERE space_id = ? AND path_lower = ?', spaceId, path.toLowerCase());
  return !!row && row.id !== exceptId;
}

/** 在空间里新建目录；parent 为 null 表示放在空间根下。 */
export function createFolder(deps: AppDeps, space: SpaceRow, parent: FolderRow | null, rawName: string): FolderNodeDTO {
  const name = validName(rawName);
  if (parent && parent.space_id !== space.id) throw parentNotFound();
  const path = `${parent ? parent.path : ''}/${name}`;
  if (depthOf(path) > FOLDER_MAX_DEPTH) throw tooDeep();
  const id = newId('fd');
  deps.db.tx(() => {
    if (pathTaken(deps.db, space.id, path, null)) throw folderExists(path);
    deps.db.run(
      `INSERT INTO folders (id, space_id, parent_id, name, path, path_lower, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      space.id,
      parent ? parent.id : null,
      name,
      path,
      path.toLowerCase(),
      deps.now().toISOString(),
    );
  });
  return folderNode(deps.db, space.id, id);
}

/**
 * 重命名和 / 或移动目录。parent：undefined 表示不移动，null 表示移到空间根下。
 * 在一个事务里更新自己和全部子孙的 path / path_lower（按树重新拼，不做字符串前缀替换）。
 */
export function updateFolder(
  deps: AppDeps,
  folder: FolderRow,
  input: { name?: string; parent?: FolderRow | null },
): FolderNodeDTO {
  const db = deps.db;
  const name = input.name === undefined ? folder.name : validName(input.name);
  if (input.parent && input.parent.space_id !== folder.space_id) throw parentNotFound();

  db.tx(() => {
    const rows = db.all<FolderRow>('SELECT * FROM folders WHERE space_id = ?', folder.space_id);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const children = new Map<string, FolderRow[]>();
    for (const r of rows) {
      if (!r.parent_id) continue;
      const list = children.get(r.parent_id) ?? [];
      list.push(r);
      children.set(r.parent_id, list);
    }

    const parentId = input.parent === undefined ? folder.parent_id : input.parent ? input.parent.id : null;
    // 不能移到自己或子孙下：从新上级沿 parent_id 往上走，不能遇到自己
    let cur = parentId ? byId.get(parentId) : undefined;
    for (let steps = 0; cur && steps <= rows.length; steps++) {
      if (cur.id === folder.id) throw badRequest('invalid_move', '不能把目录移到它自己或它的子目录下', { field: 'parentId' });
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    const parentRow = parentId ? byId.get(parentId) : undefined;
    if (parentId && !parentRow) throw parentNotFound();

    const path = `${parentRow ? parentRow.path : ''}/${name}`;
    // 子树高度：自己算 0 层，最深的子孙比自己深几层
    const height = (id: string): number => Math.max(0, ...(children.get(id) ?? []).map((c) => 1 + height(c.id)));
    if (depthOf(path) + height(folder.id) > FOLDER_MAX_DEPTH) throw tooDeep();
    if (pathTaken(db, folder.space_id, path, folder.id)) throw folderExists(path);

    const setPath = (id: string, p: string) =>
      db.run('UPDATE folders SET path = ?, path_lower = ? WHERE id = ?', p, p.toLowerCase(), id);
    db.run('UPDATE folders SET name = ?, parent_id = ? WHERE id = ?', name, parentId, folder.id);
    setPath(folder.id, path);
    const refresh = (id: string, base: string) => {
      for (const child of children.get(id) ?? []) {
        const childPath = `${base}/${child.name}`;
        setPath(child.id, childPath);
        refresh(child.id, childPath);
      }
    };
    refresh(folder.id, path);
  });
  return folderNode(db, folder.space_id, folder.id);
}

/** 删除目录：只允许删空目录（没有子目录，也没有任何页面，含已归档）。 */
export function deleteFolder(deps: AppDeps, folder: FolderRow): void {
  deps.db.tx(() => {
    const hasChild = deps.db.get('SELECT 1 FROM folders WHERE parent_id = ? LIMIT 1', folder.id);
    const hasPage = deps.db.get('SELECT 1 FROM pages WHERE folder_id = ? LIMIT 1', folder.id);
    if (hasChild || hasPage) {
      throw conflict('folder_not_empty', '目录不是空的，不能删除', {
        hint: '先把里面的子目录和页面（包括已归档的）移走或删除',
      });
    }
    deps.db.run('DELETE FROM folders WHERE id = ?', folder.id);
  });
}
