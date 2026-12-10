import type { PageListItemDTO } from '../../shared/web-api';
import { Dropdown } from './Dropdown';
import { IconArchive, IconMore, IconMove, IconRestore } from './icons';

export interface PageActionsMenuProps {
  page: Pick<PageListItemDTO, 'id' | 'title' | 'status'>;
  /** 正在处理这个页面（菜单项禁用）。 */
  busy: boolean;
  onMove: () => void;
  onArchive: () => void;
  onRestore: () => void;
  /** 菜单对齐：列表行里靠右（默认）。 */
  align?: 'left' | 'right';
}

/** 页面的「…」菜单：移动到…、归档（已归档时是恢复）。页面列表的每一行和活页的页头共用。 */
export function PageActionsMenu({ page, busy, onMove, onArchive, onRestore, align = 'right' }: PageActionsMenuProps) {
  const archived = page.status === 'archived';
  return (
    <Dropdown align={align} buttonClassName="icon-btn more-btn" label={`「${page.title}」的操作`} button={<IconMore />}>
      {(close) => (
        <>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            disabled={busy}
            onClick={() => {
              close();
              onMove();
            }}
          >
            <IconMove />
            移动到…
          </button>
          {archived ? (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              disabled={busy}
              onClick={() => {
                close();
                onRestore();
              }}
            >
              <IconRestore />
              恢复
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              disabled={busy}
              onClick={() => {
                close();
                onArchive();
              }}
            >
              <IconArchive />
              归档
            </button>
          )}
        </>
      )}
    </Dropdown>
  );
}
