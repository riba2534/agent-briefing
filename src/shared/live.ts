/**
 * 活页（事项、展示页）和看板的规则，服务端和前端共用：可能过时、截止日期的说法、看板的分列和排序、按项目筛选。
 * 纯函数，时间都从参数传进来。
 */
import { AUTOMATION_LABEL, type AutomationLevel, type ItemState, type LivePageType, type ProjectInfo } from './briefing/types';

/** 看板的筛选（地址栏 ?filter=）：all 全部、project 只看项目（写了 project 的事项）、按自动化等级看。 */
export const BOARD_FILTERS = ['all', 'project', 'full', 'assist', 'manual'] as const;
export type BoardFilter = (typeof BOARD_FILTERS)[number];

export const BOARD_FILTER_LABEL: Record<BoardFilter, string> = {
  all: '全部',
  project: '只看项目',
  full: AUTOMATION_LABEL.full,
  assist: AUTOMATION_LABEL.assist,
  manual: AUTOMATION_LABEL.manual,
};

/** 地址栏的值 → 筛选；不认识、没写都是 all。 */
export function parseBoardFilter(v: string | null | undefined): BoardFilter {
  return (BOARD_FILTERS as readonly string[]).includes(v ?? '') ? (v as BoardFilter) : 'all';
}

type WithProject = { project?: ProjectInfo | null };

function matches(card: WithProject, f: BoardFilter): boolean {
  if (f === 'all') return true;
  if (!card.project) return false;
  return f === 'project' || card.project.automation === (f as AutomationLevel);
}

/** 按筛选挑出事项（顺序不变）。 */
export function filterBoardItems<T extends WithProject>(items: readonly T[], f: BoardFilter): T[] {
  return items.filter((c) => matches(c, f));
}

/** 每种筛选下有几件（筛选条上的数字）。 */
export function boardFilterCounts(items: readonly WithProject[]): Record<BoardFilter, number> {
  const out = { all: 0, project: 0, full: 0, assist: 0, manual: 0 } as Record<BoardFilter, number>;
  for (const f of BOARD_FILTERS) out[f] = items.filter((c) => matches(c, f)).length;
  return out;
}

/** 事项没写 refresh 时，在等你 / 在做 / 等外部超过这么久没更新算可能过时。 */
const ITEM_STALE_MS = 72 * 60 * 60 * 1000;

/** 写了 refresh 时，超过它的这么多倍没更新算可能过时。 */
const REFRESH_STALE_FACTOR = 1.5;

/** 不会过时的事项状态：先放着、已完结。 */
const NEVER_STALE: readonly ItemState[] = ['on_hold', 'done'];

/**
 * 可能过时：写了 refresh 时，距最近更新超过 1.5 倍 refresh；事项没写 refresh、state 是等你 / 在做 / 等外部时，超过 72 小时。
 * 先放着、已完结的事项不算过时（写了 refresh 也不算）；展示页没写 refresh 不算。
 */
export function isStale(
  card: { type: LivePageType; state: ItemState | null; refreshMinutes: number | null; lastUpdate: string },
  now: Date,
): boolean {
  if (card.type === 'item' && card.state !== null && NEVER_STALE.includes(card.state)) return false;
  const age = now.getTime() - Date.parse(card.lastUpdate);
  if (!Number.isFinite(age)) return false;
  if (card.refreshMinutes !== null) return age > card.refreshMinutes * 60_000 * REFRESH_STALE_FACTOR;
  return card.type === 'item' && card.state !== null && age > ITEM_STALE_MS;
}

/** 截止日期离今天（按 now 所在时区的日历）还有几天：今天为 0，逾期为负数。due 不是 YYYY-MM-DD 时为 null。 */
function daysUntil(due: string, now: Date): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
  if (!m) return null;
  const dueDay = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((dueDay - today) / 86_400_000);
}

/** 截止在这么多天以内（含逾期）用警示色。 */
const DUE_SOON_DAYS = 3;

/** 截止的说法：「还有 N 天」「今天截止」「已逾期 N 天」；soon 表示 3 天内或已逾期（警示色）。已完结的事项不警示。 */
export function dueText(due: string, now: Date, state: ItemState | null = null): { text: string; soon: boolean } | null {
  const days = daysUntil(due, now);
  if (days === null) return null;
  const text = days === 0 ? '今天截止' : days > 0 ? `还有 ${days} 天` : `已逾期 ${-days} 天`;
  return { text, soon: state !== 'done' && days <= DUE_SOON_DAYS };
}

/** 一段时长的说法：「不到 1 小时」「5 小时」「3 天」。 */
export function durationText(ms: number): string {
  const hours = Math.floor(Math.max(0, ms) / 3_600_000);
  if (hours < 1) return '不到 1 小时';
  if (hours < 48) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

/** 看板的四列（已完结另外收起来），窄屏上下排时也按这个顺序：等你在最前。 */
export const BOARD_COLUMNS = ['needs_you', 'working', 'waiting', 'on_hold'] as const satisfies readonly ItemState[];

export type BoardColumn = (typeof BOARD_COLUMNS)[number];

interface SortableCard {
  id: string;
  state: ItemState | null;
  due: string | null;
  stateSince: string | null;
  lastUpdate: string;
}

/** 字符串的 ISO 时间比较（相同格式按字典序就是时间序）。 */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 等你一列：有截止的在前、截止从近到远；没截止的按等得最久在前（stateSince 早的在前）。截止相同的也按等得久的在前。
 */
function needsYouOrder(a: SortableCard, b: SortableCard): number {
  if (a.due && b.due && a.due !== b.due) return cmp(a.due, b.due);
  if (a.due && !b.due) return -1;
  if (!a.due && b.due) return 1;
  return cmp(a.stateSince ?? a.lastUpdate, b.stateSince ?? b.lastUpdate) || cmp(a.id, b.id);
}

/** 其余各列和已完结：最近更新的在前（服务端的看板也按它排）。 */
export function recentOrder(a: SortableCard, b: SortableCard): number {
  return cmp(b.lastUpdate, a.lastUpdate) || cmp(b.id, a.id);
}

/** 把事项按 state 分到看板的四列和已完结，并在列内排好序。没有 state 的（旧数据）放进「Agent 在做」。 */
export function boardColumns<T extends SortableCard>(items: readonly T[]): { columns: Record<BoardColumn, T[]>; done: T[] } {
  const columns: Record<BoardColumn, T[]> = { needs_you: [], working: [], waiting: [], on_hold: [] };
  const done: T[] = [];
  for (const item of items) {
    if (item.state === 'done') done.push(item);
    else columns[item.state ?? 'working'].push(item);
  }
  columns.needs_you.sort(needsYouOrder);
  for (const key of ['working', 'waiting', 'on_hold'] as const) columns[key].sort(recentOrder);
  done.sort(recentOrder);
  return { columns, done };
}
