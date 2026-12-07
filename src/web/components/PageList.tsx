import { Link, useNavigate } from 'react-router';
import { arrivedAt, type FolderNodeDTO, type PageListItemDTO } from '../../shared/web-api';
import { StatusChip, TypeTag } from '../ui/StatusChip';
import { formatDateTime, formatRelative } from '../ui/format';
import { displayPath } from '../pages/lib/folders';
import { pageHref } from '../pages/lib/space-view';
import { Dropdown } from './Dropdown';
import { IconArchive, IconFolder, IconMore, IconMove, IconRestore } from './icons';
import { NotesHint } from './NotesHint';

export interface PageListProps {
  /** 排在最前的子目录（目录视图的「全部」标签下才传） */
  folders: FolderNodeDTO[];
  pages: PageListItemDTO[];
  /** 跨目录的视图里在摘要前显示页面所在路径 */
  showPath: boolean;
  /** 子目录行里待处理数的叫法：只有方案时「待批阅」（默认），空间里有汇报时「待处理」 */
  pendingWord?: string;
  folderHref: (folderId: string) => string;
  onMove: (page: PageListItemDTO) => void;
  onArchive: (page: PageListItemDTO) => void;
  onRestore: (page: PageListItemDTO) => void;
  /** 正在处理的页面 id（操作按钮禁用） */
  busyId?: string | null;
  now?: Date;
}

/**
 * 「待你决定」一列：方案待批阅且有必答题时显示「n 项必答」（琥珀色）；按题提交过的（已经交给 Agent 一部分）显示「已交 6/9」。
 * 汇报没有必答题，为 null。
 */
export function decisionText(page: Pick<PageListItemDTO, 'status' | 'requiredCount' | 'type' | 'handover'>): string | null {
  if (page.type === 'report' || page.status !== 'pending') return null;
  if (page.handover && page.handover.done > 0) return `已交 ${page.handover.done}/${page.handover.total}`;
  return page.requiredCount > 0 ? `${page.requiredCount} 项必答` : null;
}

/** 汇报待阅时「待你决定」一列的说法：不用琥珀色，免得和要做决定的方案混在一起；手机上不显示（状态已经写了待阅）。 */
export const REPORT_GLANCE_TEXT = '看一眼';

/**
 * 页面列表：一张白纸表格，行之间极细分隔线，悬停变亮；≤960px 每行折成两行（标题摘要 / 状态与时间）。
 * 时间一列是 Agent 发布当前版本的时间，和列表的顺序一致（待处理最早来的在前，其他最新发来的在前，见服务端 webListOrder）。
 * 汇报在标题前有「汇报」小标签，状态写待阅 / 已阅；方案的样子不变。type 缺失（旧服务端）按方案。
 * Agent 给的标题、摘要、路径都按纯文本显示。
 */
export function PageList({ folders, pages, showPath, pendingWord = '待批阅', folderHref, onMove, onArchive, onRestore, busyId, now }: PageListProps) {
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
          发布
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
              {f.pendingCount > 0 ? `${f.pendingCount} 个${pendingWord}` : '—'}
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
        const glance = p.type === 'report' && p.status === 'pending';
        const archived = p.status === 'archived';
        return (
          <div key={p.id} className={`row${archived ? ' is-archived' : ''}`} role="row" onClick={() => navigate(href)}>
            <div className="c-status" role="cell">
              <StatusChip status={p.status} type={p.type} />
            </div>
            <div className="c-title" role="cell">
              <div className="title">
                <TypeTag type={p.type} />
                <Link to={href} onClick={(e) => e.stopPropagation()}>
                  {p.title || '（无标题）'}
                </Link>
              </div>
              <div className="sub">
                {showPath ? <span className="path">{displayPath(p.path)}</span> : null}
                {p.summary}
              </div>
              <NotesHint notes={p.notes} />
            </div>
            <div className={`c-dec meta${dec ? ' hot' : ''}`} role="cell">
              {dec ?? (glance ? REPORT_GLANCE_TEXT : '—')}
            </div>
            <div className="c-ver meta" role="cell">
              v{p.version}
            </div>
            <div className="c-src meta" role="cell" title={p.keyName ?? undefined}>
              {p.keyName ?? '—'}
            </div>
            <div className="c-time meta" role="cell" title={`第 ${p.version} 版发布于 ${formatDateTime(arrivedAt(p))}`}>
              {formatRelative(arrivedAt(p), now)}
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
