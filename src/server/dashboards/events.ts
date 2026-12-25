/**
 * 工作台的动态：每份快照只带最近的一段，库里按 id 累积成完整的历史（见 parts.ts 的 trackChange），这里按时间倒着翻。
 */
import type { AppDeps } from '../context';
import { guideUrl } from '../context';
import type { Db, SqlParam } from '../db/db';
import { badRequest } from '../lib/errors';
import type { DashboardEvent } from '../../shared/dashboard/types';
import type { DashboardEventsResponse } from '../../shared/dashboard/web';

/** 每个工作台最多留多少条动态，超了删最早的。 */
export const EVENTS_KEEP_MAX = 5000;
/** 一页最多几条，工作台首屏也带这么多；events 接口不传 limit 时 50 条。 */
export const EVENTS_PAGE_MAX = 200;
const EVENTS_PAGE_DEFAULT = 50;
const QUERY_TEXT_MAX = 200;

/** 排序和游标都用（时间，id）：同一时刻的几条靠 id 定先后，翻页不漏不重。 */
interface EventCursor {
  at: string;
  id: string;
}

export interface EventsPage {
  limit: number;
  before?: EventCursor;
  /** '-' 是不属于任何项目的。 */
  project?: string;
  kind?: string;
  /** 标题或说明里包含的文字。 */
  q?: string;
}

function encodeCursor(c: EventCursor): string {
  return Buffer.from(`${c.at}|${c.id}`, 'utf8').toString('base64url');
}

function decodeCursor(raw: string): EventCursor | null {
  const m = /^([^|]+)\|([\s\S]+)$/.exec(Buffer.from(raw, 'base64url').toString('utf8'));
  return m && !Number.isNaN(Date.parse(m[1]!)) ? { at: m[1]!, id: m[2]! } : null;
}

/** 解析 events 接口的查询参数；写错时 400 invalid_request。空的参数当没写。 */
export function parseEventsQuery(deps: AppDeps, q: Partial<Record<'before' | 'project' | 'kind' | 'q' | 'limit', string>>): EventsPage {
  const docs = guideUrl(deps, 'dashboard');
  let limit = EVENTS_PAGE_DEFAULT;
  if (q.limit) {
    limit = /^\d{1,4}$/.test(q.limit) ? Number(q.limit) : 0;
    if (limit < 1 || limit > EVENTS_PAGE_MAX) throw badRequest('invalid_request', `limit 要写 1 到 ${EVENTS_PAGE_MAX} 的整数`, { field: 'limit', docs });
  }
  const before = q.before ? decodeCursor(q.before) : undefined;
  if (before === null) {
    throw badRequest('invalid_request', 'before 不是这个接口给的游标', { field: 'before', hint: '用上一次响应里的 nextCursor 原样传回来；从最新的开始看就不传 before', docs });
  }
  const text = q.q?.trim();
  if (text && text.length > QUERY_TEXT_MAX) throw badRequest('invalid_request', `q 最多 ${QUERY_TEXT_MAX} 个字符`, { field: 'q', docs });
  return { limit, before, project: q.project || undefined, kind: q.kind || undefined, q: text || undefined };
}

/** 一页动态（新的在前）和更早的游标。 */
export function pageOfEvents(db: Db, dashboardId: string, page: EventsPage): Pick<DashboardEventsResponse, 'events' | 'nextCursor'> {
  const where = [`e.dashboard_id = ?`, `e.section = 'events'`];
  const params: SqlParam[] = [dashboardId];
  if (page.before) {
    where.push('(e.at, e.item_id) < (?, ?)');
    params.push(page.before.at, page.before.id);
  }
  if (page.project === '-') {
    // 项目已经不在工作台上的动态也算：界面把它们归到「独立事项」（见 shared/dashboard/model.ts 的 buildModel）
    where.push(`NOT EXISTS (SELECT 1 FROM dashboard_items p WHERE p.dashboard_id = e.dashboard_id AND p.section = 'projects' AND p.item_id = e.project_id)`);
  } else if (page.project) {
    where.push('e.project_id = ?');
    params.push(page.project);
  }
  if (page.kind) {
    where.push('e.kind = ?');
    params.push(page.kind);
  }
  if (page.q) {
    const like = `%${page.q.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(`(json_extract(e.data, '$.title') LIKE ? ESCAPE '\\' OR json_extract(e.data, '$.detail') LIKE ? ESCAPE '\\')`);
    params.push(like, like);
  }
  // 多取一条，用来判断后面还有没有
  const rows = db.all<EventCursor & { data: string }>(
    `SELECT e.at, e.item_id AS id, e.data FROM dashboard_items e WHERE ${where.join(' AND ')} ORDER BY e.at DESC, e.item_id DESC LIMIT ?`,
    ...params,
    page.limit + 1,
  );
  const slice = rows.slice(0, page.limit);
  return {
    events: slice.map((r) => JSON.parse(r.data) as DashboardEvent),
    nextCursor: rows.length > page.limit ? encodeCursor(slice.at(-1)!) : null,
  };
}

/** 只留最近的 EVENTS_KEEP_MAX 条。 */
export function trimEvents(db: Db, dashboardId: string): void {
  db.run(
    `DELETE FROM dashboard_items WHERE dashboard_id = ? AND section = 'events' AND item_id IN (
       SELECT item_id FROM dashboard_items WHERE dashboard_id = ? AND section = 'events' ORDER BY at DESC, item_id DESC LIMIT -1 OFFSET ?)`,
    dashboardId,
    dashboardId,
    EVENTS_KEEP_MAX,
  );
}
