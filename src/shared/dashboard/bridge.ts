/**
 * 工作台页面和自定义视图之间的消息。自定义视图在 <iframe sandbox="allow-scripts"> 里运行（不透明源、不能联网），
 * 数据只能由页面发进去；它发出来的一律按不可信处理：格式不对的丢掉，跳转只认下面几种目标，而且目标要在当前数据里出现过。
 *
 * 顺序：视图加载 → hello → 页面发 data → 视图画完发 ready；画的时候抛错发 error，页面换回默认视图。
 * 之后数据每变一次，页面再发一次 data。视图没有办法提交批阅、标已读、调接口：消息里根本没有这些动作。
 */
import { isSafeWebUrl } from '../safe-url';
import { DASHBOARD_SECTIONS, type DashboardData, type DashboardLink, type DashboardSection } from './types';
import type { DashboardFallback, DashboardPageRef } from './web';

export const BRIDGE_TYPE = 'ab-dashboard';

/** 默认视图里能跳过去的几块。 */
export const DASHBOARD_VIEWS = ['overview', 'tasks', 'timeline', 'decisions', 'schedule', 'actions', 'materials', 'health'] as const;
export type DashboardViewName = (typeof DASHBOARD_VIEWS)[number];

/**
 * 随数据一起给视图的说明，字段名和快照一样用 snake_case。没有空间 id、用户、令牌和任何接口地址。
 * 不给最近核对时间：它每次核对都变，为它重画会把视图里展开的东西收起来，不重画又会显示旧的；页头一直写着，视图不用管。
 */
export interface BridgeMeta {
  revision: number;
  updated_at: string | null;
  /** 发这份数据时服务器的时间。 */
  now: string;
  /** 超过 15 分钟没核对。 */
  stale: boolean;
  fallback: Partial<Record<DashboardSection, { checked_at: string; source: string }>>;
  unread: Partial<Record<DashboardSection, string[]>>;
  /** 数据里提到的本空间页面，键是数据里的写法。 */
  pages: Record<string, { title: string; type: string; status: string }>;
}

/** 页面 → 视图。 */
export interface BridgeData {
  type: typeof BRIDGE_TYPE;
  op: 'data';
  data: DashboardData;
  meta: BridgeMeta;
}

/** 视图想让页面打开的东西。 */
export type BridgeTarget =
  | { kind: 'view'; id: DashboardViewName }
  | { kind: 'project'; id: string }
  | { kind: 'task'; id: string }
  | { kind: 'page'; id: string }
  | { kind: 'url'; id: string };

/** 视图 → 页面。 */
export type BridgeRequest = { op: 'hello' } | { op: 'ready' } | { op: 'error'; message: string } | { op: 'open'; target: BridgeTarget };

/** 能请页面打开的几种东西，也是模板里 data-open-* 属性的后半截；一次写了几种时按这个先后取第一种。 */
export const BRIDGE_TARGET_KINDS: readonly BridgeTarget['kind'][] = ['project', 'task', 'view', 'page', 'url'];

/** 从 message 事件的 data 里读出视图的请求；格式不对返回 null。 */
export function readBridgeRequest(data: unknown): BridgeRequest | null {
  if (typeof data !== 'object' || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type !== BRIDGE_TYPE) return null;
  if (m.op === 'hello' || m.op === 'ready') return { op: m.op };
  if (m.op === 'error') return { op: 'error', message: typeof m.message === 'string' ? m.message.slice(0, 300) : '' };
  if (m.op !== 'open' || typeof m.target !== 'object' || m.target === null) return null;
  const { kind, id } = m.target as Record<string, unknown>;
  if (typeof id !== 'string' || id === '' || id.length > 2000) return null;
  if (!(BRIDGE_TARGET_KINDS as readonly unknown[]).includes(kind)) return null;
  if (kind === 'view' && !(DASHBOARD_VIEWS as readonly string[]).includes(id)) return null;
  return { op: 'open', target: { kind, id } as BridgeTarget };
}

/** 数据里出现过的全部外部链接。 */
function dataUrls(data: DashboardData): Set<string> {
  const out = new Set<string>();
  const add = (links: readonly DashboardLink[]) => {
    for (const l of links) if (l.url) out.add(l.url);
  };
  for (const section of DASHBOARD_SECTIONS) {
    for (const item of data[section]) {
      add(item.links);
      add(item.evidence);
    }
  }
  return out;
}

/** 能不能照视图的请求跳：项目、任务要在数据里，页面要是解析出来的，外部地址要原样出现在数据的链接里（不能借跳转往外带数据）。 */
export function allowTarget(t: BridgeTarget, data: DashboardData, refs: Readonly<Record<string, DashboardPageRef>>): boolean {
  switch (t.kind) {
    case 'view':
      return true;
    case 'project':
      return data.projects.some((p) => p.id === t.id);
    case 'task':
      return data.tasks.some((x) => x.id === t.id);
    case 'page':
      return Object.hasOwn(refs, t.id);
    case 'url': {
      let url: URL;
      try {
        url = new URL(t.id);
      } catch {
        return false;
      }
      return isSafeWebUrl(url) && dataUrls(data).has(url.href);
    }
  }
}

export function bridgeMeta(input: {
  revision: number;
  updatedAt: string | null;
  now: Date;
  stale: boolean;
  fallback: Partial<Record<DashboardSection, DashboardFallback>>;
  unread: Partial<Record<DashboardSection, string[]>>;
  refs: Readonly<Record<string, DashboardPageRef>>;
}): BridgeMeta {
  return {
    revision: input.revision,
    updated_at: input.updatedAt,
    now: input.now.toISOString(),
    stale: input.stale,
    fallback: Object.fromEntries(Object.entries(input.fallback).map(([k, v]) => [k, { checked_at: v.checkedAt, source: v.source }])),
    unread: input.unread,
    pages: Object.fromEntries(Object.entries(input.refs).map(([k, r]) => [k, { title: r.title, type: r.type, status: r.status }])),
  };
}
