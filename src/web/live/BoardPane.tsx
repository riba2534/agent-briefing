/**
 * 空间的看板（/s/:spaceId/board），放在空间页的主区域：
 * 待处理提示条 › 展示页一行 › 事项四列（等你 / Agent 在做 / 等外部 / 先放着）› 已完结（默认收起）。
 * 卡片整张可点（标题链接铺满卡片），挂在事项下待处理的页面另有自己的链接，点了直达那一页。
 */
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ITEM_STATE_LABEL } from '../../shared/briefing/types';
import {
  BOARD_COLUMNS,
  BOARD_FILTER_LABEL,
  BOARD_FILTERS,
  boardColumns,
  boardFilterCounts,
  durationText,
  filterBoardItems,
  parseBoardFilter,
  type BoardColumn,
  type BoardFilter,
} from '../../shared/live';
import type { BoardResponse, LiveCardDTO, SpaceDTO } from '../../shared/web-api';
import { Crumbs } from '../components/Crumbs';
import type { ApiResource } from '../components/hooks';
import { IconStack } from '../components/icons';
import { EmptyState, Loading, LoadError } from '../components/StateViews';
import { dashboardPath } from '../dashboard/url';
import { boardName, homeDashboard, pageHref, pendingSummary, spaceHref } from '../pages/lib/space-view';
import { FROM_QUEUE } from '../review/PageQueue';
import { useSession } from '../session';
import { StatusMark } from '../ui/StatusChip';
import { DueLine, StageMini, StateLabel, UnseenNotes, UpdatedLine } from './parts';
import { ApprovalChips, ProjectBadges } from './project';
import '../styles/board.css';

/** 已完结展开后最多列出几件（最近更新的在前）。 */
const DONE_SHOWN = 20;

/** 各列没有卡片时的一句话。 */
const COLUMN_EMPTY: Record<BoardColumn, string> = {
  needs_you: '没有等你的事',
  working: '没有 Agent 正在做的事',
  waiting: '没有在等外部的事',
  on_hold: '没有先放着的事',
};

/**
 * 挂在事项下、还在待处理队列里的页面：一份时直接写标题，多份时写份数；点了打开最早来的那份。
 * 方案带审批信息时，一份就标动作和谁去做（你手动做用琥珀色），多份就标其中几份是审批。
 */
function PendingLink({ card }: { card: LiveCardDTO }) {
  const first = card.pending[0];
  if (!first) return null;
  const n = card.pending.length;
  const approval = n === 1 ? (first.approval ?? null) : null;
  const approvals = card.pending.filter((p) => p.approval).length;
  return (
    <Link className="lv-pending" to={pageHref(first.id)} state={FROM_QUEUE} title={card.pending.map((p) => p.title).join('\n')}>
      <StatusMark kind="needs" />
      <span className="lv-pending-text">{n === 1 ? `待处理：${first.title}` : `${n} 份待处理`}</span>
      {approval ? <ApprovalChips approval={approval} compact /> : n > 1 && approvals > 0 ? <span className="chip ap-count">其中 {approvals} 份审批</span> : null}
    </Link>
  );
}

/** 事项卡。waited 为 true 时（等你一列）显示已经等了多久。是项目时标出阶段、环境、自动化等级。 */
function ItemCard({ card, waited = false, now }: { card: LiveCardDTO; waited?: boolean; now?: Date }) {
  const since = waited && card.stateSince ? Date.parse(card.stateSince) : NaN;
  return (
    <article className={`lv-card${card.state === 'needs_you' ? ' is-needs' : ''}${card.project ? ' is-project' : ''}`} data-card={card.id}>
      <h3 className="lv-title">
        <Link className="lv-open" to={pageHref(card.id)}>
          {card.title || '（无标题）'}
        </Link>
      </h3>
      <ProjectBadges project={card.project} />
      {card.stage && card.stage.steps.length > 0 ? <StageMini stage={card.stage} /> : null}
      {card.summary ? <p className="lv-summary">{card.summary}</p> : null}
      {card.next ? (
        <p className="lv-next">
          <span className="lv-k">下一步</span>
          {card.next}
        </p>
      ) : null}
      {card.due || Number.isFinite(since) ? (
        <div className="lv-facts">
          {card.due ? <DueLine due={card.due} state={card.state} now={now} /> : null}
          {Number.isFinite(since) ? <span className="lv-waited">已等 {durationText((now ?? new Date()).getTime() - since)}</span> : null}
        </div>
      ) : null}
      <PendingLink card={card} />
      <div className="lv-foot">
        <UpdatedLine card={card} now={now} />
        <UnseenNotes card={card} />
      </div>
    </article>
  );
}

/** 展示页卡：标题、摘要、多久前更新、可能过时。 */
function DisplayCard({ card, now }: { card: LiveCardDTO; now?: Date }) {
  return (
    <article className="lv-card lv-display" data-card={card.id}>
      <h3 className="lv-title">
        <Link className="lv-open" to={pageHref(card.id)}>
          {card.title || '（无标题）'}
        </Link>
      </h3>
      {card.summary ? <p className="lv-summary">{card.summary}</p> : null}
      <div className="lv-foot">
        <UpdatedLine card={card} now={now} />
        <UnseenNotes card={card} />
      </div>
    </article>
  );
}

/** 已完结：默认收起，显示件数；展开看最近的 DONE_SHOWN 件。 */
function DoneSection({ items, now }: { items: LiveCardDTO[]; now?: Date }) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  return (
    <section className="bd-done" aria-label="已完结">
      <button type="button" className="bd-done-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <StatusMark kind="done" />
        已完结 <span className="n">{items.length}</span> 件
        <span className="bd-done-hint">{open ? '收起' : '展开'}</span>
      </button>
      {open ? (
        <div className="bd-grid">
          {items.slice(0, DONE_SHOWN).map((c) => (
            <ItemCard key={c.id} card={c} now={now} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** 待处理提示条的第二行里审批的说法：「其中 2 份审批，1 份要你本人做」；没有审批为 null。 */
export function approvalSummary(p: BoardResponse['pending']): string | null {
  const n = p.approvals ?? 0;
  if (n <= 0) return null;
  const owner = p.ownerActions ?? 0;
  return owner > 0 ? `其中 ${n} 份审批，${owner} 份要你本人做` : `其中 ${n} 份审批`;
}

/** 只看项目、按自动化等级看的筛选条（地址栏 ?filter=），看板上有项目时才出现。 */
function FilterBar({ items, filter }: { items: LiveCardDTO[]; filter: BoardFilter }) {
  const counts = boardFilterCounts(items);
  if (counts.project === 0) return null;
  const options = BOARD_FILTERS.filter((f) => f === 'all' || f === 'project' || counts[f] > 0 || f === filter);
  return (
    <nav className="bd-filter" aria-label="筛选看板">
      {options.map((f) => (
        <Link
          key={f}
          replace
          className={`bd-filter-opt${f === filter ? ' on' : ''}`}
          aria-current={f === filter ? 'true' : undefined}
          to={f === 'all' ? '?' : `?filter=${f}`}
          data-filter={f}
        >
          {BOARD_FILTER_LABEL[f]}
          <span className="n">{counts[f]}</span>
        </Link>
      ))}
    </nav>
  );
}

/** 看板正文（数据已经取回）。filter 不传时按地址栏的 ?filter= 筛（只看项目、按自动化等级）。 */
export function BoardBody({ spaceId, board, now, filter: forced }: { spaceId: string; board: BoardResponse; now?: Date; filter?: BoardFilter }) {
  const { publicUrl } = useSession();
  const [search] = useSearchParams();
  const filter = forced ?? parseBoardFilter(search.get('filter'));
  const items = filterBoardItems(board.items, filter);
  const { columns, done } = boardColumns(items);
  const p = board.pending;
  const approvalsText = approvalSummary(p);
  const banner =
    p.count > 0 && p.first ? (
      <div className="banner warn bd-pending" role="status">
        <span className="ico">
          <StatusMark kind="needs" />
        </span>
        <div className="grow">
          <b>{p.count} 份等你处理</b>
          <div className="sub">
            {pendingSummary({ pending: p.count, pendingReports: p.reports })}
            {approvalsText ? ` · ${approvalsText}` : ''}
          </div>
        </div>
        <div className="acts">
          <Link className="btn sm primary" to={pageHref(p.first)} state={FROM_QUEUE}>
            开始处理
          </Link>
          <Link className="btn sm ghost" to={spaceHref(spaceId, { kind: 'all' }, 'pending')}>
            看列表
          </Link>
        </div>
      </div>
    ) : null;

  if (board.items.length === 0 && board.displays.length === 0) {
    return (
      <>
        {banner}
        <EmptyState
          icon={<IconStack />}
          title="看板上还没有东西"
          actions={
            <a className="btn" href={`${publicUrl}/agent-guide.md#item`} target="_blank" rel="noreferrer">
              看说明文档
            </a>
          }
        >
          让 Agent 把一件持续推进的事发成事项（front matter 写 type: item 和 state），定时刷新的摘要发成展示页（type: display），它们会出现在这里，Agent 之后用同一个 slug 原地更新。
        </EmptyState>
      </>
    );
  }

  return (
    <div className="board">
      {banner}
      <FilterBar items={board.items} filter={filter} />
      {filter === 'all' && board.displays.length > 0 ? (
        <section className="bd-section" aria-label="展示">
          <h2 className="bd-h">展示</h2>
          <div className="bd-grid">
            {board.displays.map((c) => (
              <DisplayCard key={c.id} card={c} now={now} />
            ))}
          </div>
        </section>
      ) : null}
      <div className="bd-cols">
        {BOARD_COLUMNS.map((key) => (
          <section key={key} className={`bd-col col-${key}`} aria-label={ITEM_STATE_LABEL[key]} data-col={key}>
            <h2 className="bd-h">
              <StateLabel state={key} />
              <span className={`n${key === 'needs_you' && columns[key].length > 0 ? ' hot' : ''}`}>{columns[key].length}</span>
            </h2>
            {columns[key].length > 0 ? (
              columns[key].map((c) => <ItemCard key={c.id} card={c} waited={key === 'needs_you'} now={now} />)
            ) : (
              <p className="bd-empty">{COLUMN_EMPTY[key]}</p>
            )}
          </section>
        ))}
      </div>
      <DoneSection items={done} now={now} />
    </div>
  );
}

/** 空间页主区域里的看板：标题、面包屑、正文。空间有工作台时叫「历史看板」，说明日常进展去哪看。 */
export function BoardPane({ spaceId, space, board }: { spaceId: string; space: SpaceDTO; board: ApiResource<BoardResponse> }) {
  let body;
  if (board.data) body = <BoardBody spaceId={spaceId} board={board.data} />;
  else if (board.error) body = <LoadError compact error={board.error} onRetry={board.reload} />;
  else body = <Loading />;
  const n = board.data ? board.data.items.filter((c) => c.state !== 'done').length : null;
  const name = boardName(space.dashboards);
  const home = homeDashboard(space.dashboards);
  return (
    <>
      <Crumbs items={[{ to: spaceHref(spaceId, { kind: 'all' }), label: space.name }, { label: name }]} />
      <div className="pane-head">
        <div className="pane-title">
          <h1>{name}</h1>
          {n !== null ? <span className="pane-sum">{n} 件事在进行</span> : null}
        </div>
        {home !== null ? (
          <p className="bd-past">
            日常进展看<Link to={dashboardPath(spaceId, home)}>工作台</Link>，这里留作批阅和历史查询
          </p>
        ) : null}
      </div>
      {body}
    </>
  );
}
