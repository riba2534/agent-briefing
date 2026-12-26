/**
 * 活页（事项、展示页）：卡片字段、派生字段（stateSince、最近更新、可能过时）、看板、挂在事项下的页面、空间卡片的计数，
 * 以及启动时把回滚期间被上一版程序改回待处理的活页放回 collected。
 *
 * 库里没有活页专门的列：类型和卡片字段都从当前版本的 front matter 算，按 (page_id, version) 缓存在进程内
 * （见 page-type.ts、version-fields.ts）。
 * 活页的 pages.status 存 collected：回滚到上一版程序时它们只是「已被取走」的普通方案，不会进待处理。
 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import type { PageRow, ReviewRow } from '../auth/rows';
import { isLiveType, type ApprovalInfo, type LivePageType, type PageType } from '../../shared/briefing/types';
import { isStale, recentOrder } from '../../shared/live';
import type { BoardResponse, LiveCardDTO, LiveDetailDTO, PageNotesSummaryDTO, RelatedPageDTO } from '../../shared/web-api';
import { effectiveStatus, pageUrl } from './common';
import { PAGE_LIST_SELECT, type PageListRow } from './dto';
import { noteSummaries } from './notes';
import { currentPageType, typeField } from './page-type';
import { agentApproval, agentProject } from './project';
import { reviewVerdict } from './verdict';
import { stateSinceOf, versionFields } from './version-fields';

/** 每个页面 Agent 最近一条进展的时间（没有进展的不在 Map 里）。 */
function latestProgress(db: Db, pageIds: string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (pageIds.length === 0) return out;
  for (const r of db.all<{ page_id: string; at: string }>(
    `SELECT page_id, MAX(created_at) AS at FROM agent_notes
     WHERE kind = 'progress' AND page_id IN (SELECT value FROM json_each(?)) GROUP BY page_id`,
    JSON.stringify(pageIds),
  )) {
    out.set(r.page_id, r.at);
  }
  return out;
}

/** 待处理队列里的一份（未归档、pending），最早来的在前；item 是它挂的事项 slug，approval 是方案的审批信息。 */
interface QueuedPage {
  id: string;
  slug: string | null;
  title: string;
  type: 'plan' | 'report';
  item: string | null;
  approval: ApprovalInfo | null;
}

/**
 * 空间的待处理队列（和网页的待处理列表同一个顺序：发布当前版本的时间从早到晚）；给了 item 时只要挂在这件事项下的。
 * 先只扫 pages 表按类型和 item 挑，再只对挑出来的连 page_versions 排序：发布时间排在原文后面，读它要沿着溢出页读。
 */
export function pendingQueue(db: Db, spaceId: string, item?: string): QueuedPage[] {
  const picked = new Map<string, QueuedPage>();
  for (const r of db.all<{ id: string; slug: string | null; title: string; current_version: number }>(
    `SELECT p.id, p.slug, p.title, p.current_version FROM pages p WHERE p.space_id = ? AND p.archived_at IS NULL AND p.status = 'pending'`,
    spaceId,
  )) {
    const type = currentPageType(db, r);
    // 启动时已经把活页放回 collected（见 settleLivePages）；万一还有，不算进队列
    if (isLiveType(type)) continue;
    const f = versionFields(db, r.id, r.current_version);
    const of = f.item;
    const approval = type === 'plan' ? f.approval : null;
    if (item === undefined || of === item) picked.set(r.id, { id: r.id, slug: r.slug, title: r.title, type, item: of, approval });
  }
  if (picked.size === 0) return [];
  return db
    .all<{ id: string }>(
      `SELECT p.id FROM pages p JOIN page_versions v ON v.page_id = p.id AND v.version = p.current_version
       WHERE p.id IN (SELECT value FROM json_each(?)) ORDER BY v.created_at ASC, p.id ASC`,
      JSON.stringify([...picked.keys()]),
    )
    .map((r) => picked.get(r.id)!);
}

/** 按事项 slug 归组的待处理页面。 */
function pendingByItem(queue: QueuedPage[]): Map<string, LiveCardDTO['pending']> {
  const out = new Map<string, LiveCardDTO['pending']>();
  for (const q of queue) {
    if (!q.item) continue;
    const list = out.get(q.item) ?? [];
    list.push({ id: q.id, title: q.title, type: q.type, approval: q.approval });
    out.set(q.item, list);
  }
  return out;
}

interface CardContext {
  now: Date;
  progress: Map<string, string>;
  notes: Map<string, PageNotesSummaryDTO>;
  pending: Map<string, LiveCardDTO['pending']>;
}

function toCard(db: Db, row: PageListRow, type: LivePageType, ctx: CardContext): LiveCardDTO {
  const f = versionFields(db, row.id, row.current_version);
  const item = type === 'item';
  const progress = ctx.progress.get(row.id);
  const lastUpdate = progress && progress > row.published_at ? progress : row.published_at;
  const state = item ? f.state : null;
  return {
    id: row.id,
    slug: row.slug,
    type,
    title: row.title,
    summary: row.summary,
    version: row.current_version,
    path: row.folder_path ?? '/',
    state,
    stage: item ? f.stage : null,
    next: item ? f.next : null,
    due: item ? f.due : null,
    refresh: f.refresh?.text ?? null,
    stateSince: item ? stateSinceOf(db, row.id, row.current_version) : null,
    publishedAt: row.published_at,
    lastUpdate,
    stale: isStale({ type, state, refreshMinutes: f.refresh?.minutes ?? null, lastUpdate }, ctx.now),
    archived: row.archived_at !== null,
    pending: item && row.slug ? (ctx.pending.get(row.slug) ?? []) : [],
    notes: ctx.notes.get(row.id) ?? null,
    project: item ? f.project : null,
  };
}

/** 一批活页行 → 卡片（一次查好进展时间和回复进展摘要）。queue 是同一空间的待处理队列。 */
function cardsOf(deps: AppDeps, rows: { row: PageListRow; type: LivePageType }[], queue: QueuedPage[]): LiveCardDTO[] {
  const ids = rows.map((r) => r.row.id);
  const ctx: CardContext = {
    now: deps.now(),
    progress: latestProgress(deps.db, ids),
    notes: noteSummaries(deps.db, ids),
    pending: pendingByItem(queue),
  };
  return rows.map(({ row, type }) => toCard(deps.db, row, type, ctx));
}

/** 按 id 取卡片要的完整行（连 page_versions 取发布时间，要沿着原文的溢出页读：只对挑出来的页面做）。 */
function liveRowsByIds(db: Db, ids: string[]): Map<string, PageListRow> {
  const rows = ids.length === 0 ? [] : db.all<PageListRow>(`${PAGE_LIST_SELECT} WHERE p.id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
  return new Map(rows.map((r) => [r.id, r]));
}

/** 范围内（where 限定，条件里只有一个参数）未归档的活页：活页的 status 存 collected，只在这些行里找，只扫 pages 表。 */
function scanLive(db: Db, where: string, param: string): { space_id: string; id: string; current_version: number; type: LivePageType }[] {
  const out: { space_id: string; id: string; current_version: number; type: LivePageType }[] = [];
  for (const r of db.all<{ space_id: string; id: string; current_version: number }>(
    `SELECT p.space_id, p.id, p.current_version FROM pages p WHERE ${where} AND p.archived_at IS NULL AND p.status = 'collected'`,
    param,
  )) {
    const type = currentPageType(db, r);
    if (isLiveType(type)) out.push({ ...r, type });
  }
  return out;
}

/** 空间里未归档的活页：先只扫 pages 表按类型挑，再取完整行。 */
function liveRowsOfSpace(db: Db, spaceId: string): { row: PageListRow; type: LivePageType }[] {
  const picked = scanLive(db, 'p.space_id = ?', spaceId);
  const rows = liveRowsByIds(db, picked.map((p) => p.id));
  return picked.flatMap(({ id, type }) => {
    const row = rows.get(id);
    return row ? [{ row, type }] : [];
  });
}

/** 待处理队列里带审批信息的方案几份、其中同意后要用户本人手动做的几份。 */
function approvalCounts(queue: QueuedPage[]): { approvals: number; ownerActions: number } {
  const withApproval = queue.filter((q) => q.approval !== null);
  return { approvals: withApproval.length, ownerActions: withApproval.filter((q) => q.approval!.executor === 'owner').length };
}

/** 看板和算它用的待处理队列。 */
function boardOf(deps: AppDeps, spaceId: string): { board: BoardResponse; queue: QueuedPage[] } {
  const queue = pendingQueue(deps.db, spaceId);
  const cards = cardsOf(deps, liveRowsOfSpace(deps.db, spaceId), queue).sort(recentOrder);
  const board = {
    displays: cards.filter((c) => c.type === 'display'),
    items: cards.filter((c) => c.type === 'item'),
    pending: {
      count: queue.length,
      reports: queue.filter((q) => q.type === 'report').length,
      first: queue[0]?.id ?? null,
      ...approvalCounts(queue),
    },
  };
  return { board, queue };
}

/** 网页看板（GET /api/web/spaces/:spaceId/board）。 */
export function boardForWeb(deps: AppDeps, spaceId: string): BoardResponse {
  return boardOf(deps, spaceId).board;
}

/** 一张卡片给 Agent 看的样子（snake_case，同 Agent API 的其他字段）。 */
function agentCard(deps: AppDeps, card: LiveCardDTO, slugs: Map<string, string | null>) {
  const base = {
    id: card.id,
    slug: card.slug,
    title: card.title,
    type: card.type,
    summary: card.summary,
    path: card.path,
    version: card.version,
    refresh: card.refresh,
    updated_at: card.lastUpdate,
    stale: card.stale,
    url: pageUrl(deps, card.id),
  };
  if (card.type === 'display') return base;
  return {
    ...base,
    state: card.state,
    stage: card.stage,
    next: card.next,
    due: card.due,
    state_since: card.stateSince,
    project: agentProject(card.project ?? null),
    pending_pages: card.pending.map((p) => ({
      id: p.id,
      slug: slugs.get(p.id) ?? null,
      title: p.title,
      ...typeField(p.type),
      approval: agentApproval(p.approval ?? null),
      url: pageUrl(deps, p.id),
    })),
  };
}

/** Agent 的看板（GET /api/v1/board）：事项（含已完结）按最近更新从新到旧，展示页同样。 */
export function boardForAgent(deps: AppDeps, spaceId: string) {
  const { board, queue } = boardOf(deps, spaceId);
  const slugs = new Map(queue.map((q) => [q.id, q.slug]));
  const items = board.items.map((c) => agentCard(deps, c, slugs));
  const displays = board.displays.map((c) => agentCard(deps, c, slugs));
  const needsYou = board.items.filter((c) => c.state === 'needs_you').length;
  const stale = [...board.items, ...board.displays].filter((c) => c.stale).length;
  let next: string;
  if (items.length === 0 && displays.length === 0) {
    next = '看板上还没有东西。一件持续推进的事发成事项（type: item，带 slug、state），定时刷新的摘要发成展示页（type: display）；之后用同一个 slug 的 PUT 原地更新。';
  } else {
    next = '更新某件事：PUT /api/v1/pages/<slug>（内容不变不会产生新版本）；只是有进展：POST /api/v1/pages/<slug>/notes。需要用户拍板时另发方案，用 item: <事项的 slug> 挂上去。';
    if (stale > 0) next += ` 有 ${stale} 张卡片可能过时（stale: true），有新情况就更新它们。`;
    if (needsYou > 0) next += ` 有 ${needsYou} 件在等用户（state: needs_you）。`;
    const owner = board.pending.ownerActions ?? 0;
    if (owner > 0) next += ` 待处理里有 ${owner} 份审批同意后要用户本人手动做（approval.executor: owner），拿到同意也不要自己执行。`;
  }
  return {
    items,
    displays,
    pending: {
      count: board.pending.count,
      reports: board.pending.reports,
      approvals: board.pending.approvals ?? 0,
      owner_actions: board.pending.ownerActions ?? 0,
    },
    next,
  };
}

/** 一个活页的卡片（活页详情、Agent API 的 page 对象用）。 */
function liveCardOf(deps: AppDeps, page: PageRow, type: LivePageType): LiveCardDTO {
  const row = deps.db.get<PageListRow>(`${PAGE_LIST_SELECT} WHERE p.id = ?`, page.id);
  if (!row) throw new Error(`页面 ${page.id} 不存在`);
  return cardsOf(deps, [{ row, type }], type === 'item' && row.slug ? pendingQueue(deps.db, row.space_id, row.slug) : [])[0]!;
}

/** 挂在某件事项（slug）下的方案和汇报（当前版本的 item 是这个 slug），不含已归档；待处理的在前（最早来的在前），其余最新发布的在前。 */
function relatedPages(db: Db, spaceId: string, slug: string): RelatedPageDTO[] {
  const picked: { id: string; type: 'plan' | 'report' }[] = [];
  for (const r of db.all<{ id: string; current_version: number }>('SELECT p.id, p.current_version FROM pages p WHERE p.space_id = ? AND p.archived_at IS NULL', spaceId)) {
    const type = currentPageType(db, r);
    if (!isLiveType(type) && versionFields(db, r.id, r.current_version).item === slug) picked.push({ id: r.id, type });
  }
  const ids = picked.map((p) => p.id);
  const rows = liveRowsByIds(db, ids);
  // 当前版本已提交的批阅（一次查好，不逐个页面查）
  const submitted = new Map(
    db
      .all<Pick<ReviewRow, 'page_id' | 'verdict' | 'answers'>>(
        `SELECT r.page_id, r.verdict, r.answers FROM reviews r JOIN pages p ON p.id = r.page_id AND r.version = p.current_version
         WHERE r.state = 'submitted' AND p.id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(ids),
      )
      .map((r) => [r.page_id, r]),
  );
  const out: RelatedPageDTO[] = [];
  for (const { id, type } of picked) {
    const row = rows.get(id);
    if (!row) continue;
    const review = submitted.get(row.id);
    out.push({
      id: row.id,
      title: row.title,
      summary: row.summary,
      type,
      status: effectiveStatus(row),
      version: row.current_version,
      publishedAt: row.published_at,
      verdict: review ? reviewVerdict(review) : null,
      approval: type === 'plan' ? versionFields(db, row.id, row.current_version).approval : null,
    });
  }
  const pendingFirst = (p: RelatedPageDTO) => (p.status === 'pending' ? 0 : 1);
  return out.sort((a, b) => {
    const pa = pendingFirst(a);
    const pb = pendingFirst(b);
    if (pa !== pb) return pa - pb;
    if (a.publishedAt === b.publishedAt) return a.id < b.id ? -1 : 1;
    // 待处理的最早来的在前，其余最新发布的在前
    return (a.publishedAt < b.publishedAt ? -1 : 1) * (pa === 0 ? 1 : -1);
  });
}

/** 网页活页详情的附加信息。 */
export function liveDetailOf(deps: AppDeps, page: PageRow, type: LivePageType): LiveDetailDTO {
  const card = liveCardOf(deps, page, type);
  return { card, related: type === 'item' && page.slug ? relatedPages(deps.db, page.space_id, page.slug) : [] };
}

/** 同一空间里 slug 为 slug 的事项（当前版本是 item）；没有或不是事项时为 null。 */
function findItem(db: Db, spaceId: string, slug: string): PageRow | null {
  const page = db.get<PageRow>('SELECT * FROM pages WHERE space_id = ? AND slug = ?', spaceId, slug);
  return page && currentPageType(db, page) === 'item' ? page : null;
}

/** 批阅页的事项条：这一版用 item 挂了同一空间里的某件事项时，那件事项的卡片。 */
export function itemCardFor(deps: AppDeps, page: PageRow, version: number, type: PageType): LiveCardDTO | null {
  if (isLiveType(type)) return null;
  const slug = versionFields(deps.db, page.id, version).item;
  const item = slug ? findItem(deps.db, page.space_id, slug) : null;
  return item ? liveCardOf(deps, item, 'item') : null;
}

/** 一个空间里未归档的活页数、没完结的事项数、其中等你的数。 */
export interface LiveCounts {
  live: number;
  items: number;
  needsYou: number;
}

/** 一批空间的 LiveCounts（空间卡片、默认落点）。where 限定空间范围（条件里只有一个参数）。 */
export function liveCounts(db: Db, where: string, param: string): Map<string, LiveCounts> {
  const out = new Map<string, LiveCounts>();
  for (const r of scanLive(db, where, param)) {
    const c = out.get(r.space_id) ?? { live: 0, items: 0, needsYou: 0 };
    c.live++;
    if (r.type === 'item') {
      const state = versionFields(db, r.id, r.current_version).state;
      if (state !== 'done') c.items++;
      if (state === 'needs_you') c.needsYou++;
    }
    out.set(r.space_id, c);
  }
  return out;
}

/**
 * 启动时把待处理、已批阅里的活页放回 collected，返回改了几个。
 * 回滚到上一版程序期间，Agent 给活页发新版本会让上一版程序把它改回 pending（它不认识活页，按方案处理），
 * 机主在上一版程序里批过还会变成 reviewed；升级回来后这些页面不能出现在待处理队列和任何待处理计数里。
 * 新程序自己不会把活页写成 pending、reviewed（发布存 collected，批阅、撤回对活页一律拒绝），所以启动时补一次就够。
 * 不改 updated_at：这不是谁的操作。
 */
export function settleLivePages(db: Db): number {
  let changed = 0;
  db.tx(() => {
    for (const r of db.all<{ id: string; current_version: number }>(`SELECT id, current_version FROM pages WHERE status IN ('pending', 'reviewed')`)) {
      if (isLiveType(currentPageType(db, r))) {
        changed += db.run(`UPDATE pages SET status = 'collected' WHERE id = ? AND status IN ('pending', 'reviewed')`, r.id).changes;
      }
    }
  });
  return changed;
}
