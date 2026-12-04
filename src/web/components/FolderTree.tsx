import { Link } from 'react-router';
import type { FolderNodeDTO } from '../../shared/web-api';
import { flattenTree, subtreePageCount } from '../pages/lib/folders';
import { spaceHref } from '../pages/lib/space-view';
import { IconCaretDown, IconCaretRight } from './icons';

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
}

/** 左侧目录树：根目录 + 可展开的目录；数字优先显示待批阅数（橙色），否则显示页面数。 */
export function FolderTree({ spaceId, tree, rootPageCount, activeId, expanded, onToggle, onNavigate }: FolderTreeProps) {
  const rows = flattenTree(tree, expanded);
  return (
    <nav className="tree" aria-label="目录">
      <div className={`node lvl0${activeId === 'root' ? ' on' : ''}`}>
        <span className="caret" />
        <Link to={spaceHref(spaceId, { kind: 'root' })} onClick={onNavigate} aria-current={activeId === 'root' ? 'page' : undefined}>
          <span className="root-ico" aria-hidden="true" />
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
              <i className="folder-ico" aria-hidden="true" />
              <span className="label">{node.name}</span>
              {pending > 0 ? (
                <span className="count hot" title={`待批阅 ${pending} 个（含子目录）`}>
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
