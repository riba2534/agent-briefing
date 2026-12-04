import { Link, useNavigate } from 'react-router';
import type { FolderNodeDTO, PageListItemDTO } from '../../shared/web-api';
import { StatusChip } from '../ui/StatusChip';
import { formatDateTime, formatRelative } from '../ui/format';
import { displayPath } from '../pages/lib/folders';
import { pageHref } from '../pages/lib/space-view';
import { Dropdown } from './Dropdown';
import { IconArchive, IconFolder, IconMore, IconMove, IconRestore } from './icons';

export interface PageListProps {
  /** 排在最前的子目录（目录视图的「全部」标签下才传） */
  folders: FolderNodeDTO[];
  pages: PageListItemDTO[];
  /** 跨目录的视图里在摘要前显示页面所在路径 */
  showPath: boolean;
  folderHref: (folderId: string) => string;
  onMove: (page: PageListItemDTO) => void;
  onArchive: (page: PageListItemDTO) => void;
  onRestore: (page: PageListItemDTO) => void;
  /** 正在处理的页面 id（操作按钮禁用） */
  busyId?: string | null;
  now?: Date;
}

/** 「待你决定」一列：待批阅且有必答题时显示「n 项必答」。 */
export function decisionText(page: Pick<PageListItemDTO, 'status' | 'requiredCount'>): string | null {
  return page.status === 'pending' && page.requiredCount > 0 ? `${page.requiredCount} 项必答` : null;
}

/**
 * 页面列表：一张白纸表格，行之间极细分隔线，悬停变亮；≤760px 每行折成两行（标题摘要 / 状态与时间）。
 * Agent 给的标题、摘要、路径都按纯文本显示。
 */
export function PageList({ folders, pages, showPath, folderHref, onMove, onArchive, onRestore, busyId, now }: PageListProps) {
  const navigate = useNavigate();
  return (
    <div className="list" role="table" aria-label="页面列表">
      <div className="row head" role="row">
        <div className="c-status" role="columnheader">
          状态
        </div>
        <div className="c-title" role="columnheader">
          页面
        </div>
        <div className="c-dec" role="columnheader">
          待你决定
        </div>
        <div className="c-ver" role="columnheader">
          版本
        </div>
        <div className="c-src" role="columnheader">
          来源 key
        </div>
        <div className="c-time" role="columnheader">
          更新
        </div>
        <div className="c-act" role="columnheader">
          <span className="sr-only">操作</span>
        </div>
      </div>
      {folders.map((f) => {
        const href = folderHref(f.id);
        const sub = [`${f.pageCount} 个页面`, f.children.length ? `${f.children.length} 个子目录` : null].filter(Boolean).join(' · ');
        return (
          <div key={f.id} className="row folder" role="row" onClick={() => navigate(href)}>
            <div className="c-status" role="cell">
              <span className="status is-folder">
                <IconFolder />
                目录
              </span>
            </div>
            <div className="c-title" role="cell">
              <div className="title">
                <Link to={href} onClick={(e) => e.stopPropagation()}>
                  {f.name}
                </Link>
              </div>
              <div className="sub">{sub}</div>
            </div>
            <div className={`c-dec meta${f.pendingCount > 0 ? ' hot' : ''}`} role="cell">
              {f.pendingCount > 0 ? `${f.pendingCount} 个待批阅` : '—'}
            </div>
            <div className="c-ver meta" role="cell">—</div>
            <div className="c-src meta" role="cell">—</div>
            <div className="c-time meta" role="cell">—</div>
            <div className="c-act" role="cell" />
          </div>
        );
      })}
      {pages.map((p) => {
        const href = pageHref(p.id);
        const dec = decisionText(p);
        const archived = p.status === 'archived';
        return (
          <div key={p.id} className={`row${archived ? ' is-archived' : ''}`} role="row" onClick={() => navigate(href)}>
            <div className="c-status" role="cell">
              <StatusChip status={p.status} />
            </div>
            <div className="c-title" role="cell">
              <div className="title">
                <Link to={href} onClick={(e) => e.stopPropagation()}>
                  {p.title || '（无标题）'}
                </Link>
              </div>
              <div className="sub">
                {showPath ? <span className="path">{displayPath(p.path)}</span> : null}
                {p.summary}
              </div>
            </div>
            <div className={`c-dec meta${dec ? ' hot' : ''}`} role="cell">
              {dec ?? '—'}
            </div>
            <div className="c-ver meta" role="cell">
              v{p.version}
            </div>
            <div className="c-src meta" role="cell" title={p.keyName ?? undefined}>
              {p.keyName ?? '—'}
            </div>
            <div className="c-time meta" role="cell" title={formatDateTime(p.updatedAt)}>
              {formatRelative(p.updatedAt, now)}
            </div>
            <div className="c-act" role="cell">
              <Dropdown
                align="right"
                buttonClassName="icon-btn more-btn"
                label={`「${p.title}」的操作`}
                button={<IconMore />}
              >
                {(close) => (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      disabled={busyId === p.id}
                      onClick={() => {
                        close();
                        onMove(p);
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
                        disabled={busyId === p.id}
                        onClick={() => {
                          close();
                          onRestore(p);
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
                        disabled={busyId === p.id}
                        onClick={() => {
                          close();
                          onArchive(p);
                        }}
                      >
                        <IconArchive />
                        归档
                      </button>
                    )}
                  </>
                )}
              </Dropdown>
            </div>
          </div>
        );
      })}
    </div>
  );
}
