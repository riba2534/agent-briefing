import { Link } from 'react-router';
import type { FolderNodeDTO } from '../../shared/web-api';
import { flattenTree, subtreePageCount } from '../pages/lib/folders';
import { spaceHref } from '../pages/lib/space-view';
import { IconCaretDown, IconCaretRight, IconFolder, IconTray } from './icons';

export interface FolderTreeProps {
  spaceId: string;
  tree: FolderNodeDTO[];
  rootPageCount: number;
  /** 当前打开的目录：fd_ id、'root'，或者没有按目录看时为 null */
  activeId: string | null;
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
  /** 点了任意一项之后（手机上用来关抽屉） */
  onNavigate?: () => void;
  /** 待处理数的叫法（提示文字里）：只有方案时「待批阅」（默认），空间里有汇报时「待处理」 */
  pendingWord?: string;
}

/**
 * 左侧目录树：根目录 + 可展开的目录。每行是圆角药丸，当前项是白纸滑块。
 * 数字优先显示待处理数（方案和汇报的总数，琥珀点 + 数字，class 带 hot），否则显示页面数。
 */
export function FolderTree({ spaceId, tree, rootPageCount, activeId, expanded, onToggle, onNavigate, pendingWord = '待批阅' }: FolderTreeProps) {
  const rows = flattenTree(tree, expanded);
  return (
    <nav className="tree" aria-label="目录">
      <div className={`node lvl0${activeId === 'root' ? ' on' : ''}`}>
        <span className="caret" />
        <Link to={spaceHref(spaceId, { kind: 'root' })} onClick={onNavigate} aria-current={activeId === 'root' ? 'page' : undefined}>
          <IconTray className="node-ico" />
          <span className="label">根目录</span>
          <span className="count" title={`根目录下直接放的页面 ${rootPageCount} 个`}>
            {rootPageCount}
          </span>
        </Link>
      </div>
      {rows.map(({ node, depth, hasChildren, expanded: open }) => {
        const pending = node.pendingCount;
        const total = subtreePageCount(node);
        const on = activeId === node.id;
        return (
          <div key={node.id} className={`node lvl${Math.min(depth, 7)}${on ? ' on' : ''}`}>
            {hasChildren ? (
              <button
                type="button"
                className="caret"
                aria-label={open ? `收起「${node.name}」` : `展开「${node.name}」`}
                aria-expanded={open}
                onClick={() => onToggle(node.id)}
              >
                {open ? <IconCaretDown /> : <IconCaretRight />}
              </button>
            ) : (
              <span className="caret" />
            )}
            <Link
              to={spaceHref(spaceId, { kind: 'folder', id: node.id })}
              onClick={onNavigate}
              aria-current={on ? 'page' : undefined}
              title={node.path}
            >
              <IconFolder className="node-ico" />
              <span className="label">{node.name}</span>
              {pending > 0 ? (
                <span className="count hot" title={`${pendingWord} ${pending} 个（含子目录）`}>
                  {pending}
                </span>
              ) : (
                <span className="count" title={`共 ${total} 个页面（含子目录）`}>
                  {total}
                </span>
              )}
            </Link>
          </div>
        );
      })}
    </nav>
  );
}
