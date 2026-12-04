import type { FolderNodeDTO } from '../../../shared/web-api';

export interface FlatFolder {
  node: FolderNodeDTO;
  /** 0 表示一级目录 */
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

/** 按展开状态把目录树摊平成要显示的行（先序遍历，收起的目录不展开子孙）。 */
export function flattenTree(nodes: readonly FolderNodeDTO[], expanded: ReadonlySet<string>): FlatFolder[] {
  const out: FlatFolder[] = [];
  const walk = (list: readonly FolderNodeDTO[], depth: number) => {
    for (const node of list) {
      const hasChildren = node.children.length > 0;
      const isOpen = hasChildren && expanded.has(node.id);
      out.push({ node, depth, hasChildren, expanded: isOpen });
      if (isOpen) walk(node.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return out;
}

/** 从一级目录到目标目录（含）的链；找不到返回 null。 */
export function folderTrail(nodes: readonly FolderNodeDTO[], id: string): FolderNodeDTO[] | null {
  for (const node of nodes) {
    if (node.id === id) return [node];
    const sub = folderTrail(node.children, id);
    if (sub) return [node, ...sub];
  }
  return null;
}

export function findFolder(nodes: readonly FolderNodeDTO[], id: string): FolderNodeDTO | null {
  const trail = folderTrail(nodes, id);
  return trail ? trail[trail.length - 1]! : null;
}

export interface MoveTarget {
  /** null 表示空间根目录 */
  id: string | null;
  name: string;
  path: string;
  depth: number;
}

/**
 * 「移动到」可选的目标：根目录 + 全部目录（全部展开）。
 * excludeId：移动目录时排除它自己和它的子孙（不能移到自己下面）。
 */
export function moveTargets(nodes: readonly FolderNodeDTO[], excludeId?: string | null): MoveTarget[] {
  const out: MoveTarget[] = [{ id: null, name: '根目录', path: '/', depth: 0 }];
  const walk = (list: readonly FolderNodeDTO[], depth: number) => {
    for (const node of list) {
      if (excludeId && node.id === excludeId) continue;
      out.push({ id: node.id, name: node.name, path: node.path, depth });
      walk(node.children, depth + 1);
    }
  };
  walk(nodes, 1);
  return out;
}

/** 目录及全部子孙目录里直接放的未归档页面数之和。 */
export function subtreePageCount(node: FolderNodeDTO): number {
  return node.children.reduce((sum, c) => sum + subtreePageCount(c), node.pageCount);
}

/** 显示用的路径：根目录写成「根目录」。 */
export function displayPath(path: string): string {
  return !path || path === '/' ? '根目录' : path;
}
