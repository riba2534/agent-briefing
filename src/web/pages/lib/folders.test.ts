import { describe, expect, it } from 'vitest';
import type { FolderNodeDTO } from '../../../shared/web-api';
import { displayPath, findFolder, flattenTree, folderTrail, moveTargets, subtreePageCount } from './folders';

function node(id: string, name: string, path: string, parentId: string | null, pageCount: number, pendingCount: number, children: FolderNodeDTO[] = []): FolderNodeDTO {
  return { id, name, path, parentId, pageCount, pendingCount, children };
}

const tree: FolderNodeDTO[] = [
  node('fd_infra', '基础设施', '/基础设施', null, 0, 2, [
    node('fd_backup', '备份', '/基础设施/备份', 'fd_infra', 2, 1, [
      node('fd_drill', '恢复演练', '/基础设施/备份/恢复演练', 'fd_backup', 1, 0),
    ]),
    node('fd_mon', '监控', '/基础设施/监控', 'fd_infra', 1, 1),
  ]),
  node('fd_home', '家庭网络', '/家庭网络', null, 1, 1, [node('fd_wifi', 'Wi-Fi', '/家庭网络/Wi-Fi', 'fd_home', 0, 0)]),
  node('fd_misc', '杂项', '/杂项', null, 4, 0),
];

describe('flattenTree', () => {
  it('全部收起时只有一级目录', () => {
    const rows = flattenTree(tree, new Set());
    expect(rows.map((r) => r.node.id)).toEqual(['fd_infra', 'fd_home', 'fd_misc']);
    expect(rows.map((r) => r.hasChildren)).toEqual([true, true, false]);
    expect(rows.every((r) => !r.expanded && r.depth === 0)).toBe(true);
  });

  it('按展开状态先序展开，带层级', () => {
    const rows = flattenTree(tree, new Set(['fd_infra', 'fd_backup']));
    expect(rows.map((r) => [r.node.id, r.depth])).toEqual([
      ['fd_infra', 0],
      ['fd_backup', 1],
      ['fd_drill', 2],
      ['fd_mon', 1],
      ['fd_home', 0],
      ['fd_misc', 0],
    ]);
    expect(rows.find((r) => r.node.id === 'fd_backup')?.expanded).toBe(true);
  });

  it('父目录收起时，子目录即使在展开集合里也不显示', () => {
    const rows = flattenTree(tree, new Set(['fd_backup']));
    expect(rows.map((r) => r.node.id)).toEqual(['fd_infra', 'fd_home', 'fd_misc']);
  });

  it('没有子目录的目录不算展开', () => {
    const rows = flattenTree(tree, new Set(['fd_misc']));
    expect(rows.find((r) => r.node.id === 'fd_misc')?.expanded).toBe(false);
  });
});

describe('folderTrail / findFolder', () => {
  it('返回从一级目录到目标的链', () => {
    expect(folderTrail(tree, 'fd_drill')?.map((n) => n.name)).toEqual(['基础设施', '备份', '恢复演练']);
    expect(folderTrail(tree, 'fd_misc')?.map((n) => n.id)).toEqual(['fd_misc']);
    expect(folderTrail(tree, 'fd_nope')).toBeNull();
    expect(findFolder(tree, 'fd_wifi')?.path).toBe('/家庭网络/Wi-Fi');
    expect(findFolder(tree, 'fd_nope')).toBeNull();
  });
});

describe('moveTargets', () => {
  it('第一项是根目录，之后是全部目录', () => {
    const t = moveTargets(tree);
    expect(t[0]).toEqual({ id: null, name: '根目录', path: '/', depth: 0 });
    expect(t.map((x) => x.id)).toEqual([null, 'fd_infra', 'fd_backup', 'fd_drill', 'fd_mon', 'fd_home', 'fd_wifi', 'fd_misc']);
    expect(t.find((x) => x.id === 'fd_drill')?.depth).toBe(3);
  });

  it('移动目录时排除它自己和子孙', () => {
    const ids = moveTargets(tree, 'fd_backup').map((x) => x.id);
    expect(ids).toEqual([null, 'fd_infra', 'fd_mon', 'fd_home', 'fd_wifi', 'fd_misc']);
  });
});

describe('subtreePageCount / displayPath', () => {
  it('合计子孙目录的页面数', () => {
    expect(subtreePageCount(tree[0]!)).toBe(4);
    expect(subtreePageCount(tree[2]!)).toBe(4);
  });
  it('根目录显示成「根目录」', () => {
    expect(displayPath('/')).toBe('根目录');
    expect(displayPath('')).toBe('根目录');
    expect(displayPath('/杂项')).toBe('/杂项');
  });
});
