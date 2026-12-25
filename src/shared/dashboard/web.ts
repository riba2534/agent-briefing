/**
 * 工作台的网页接口（/api/web/spaces/:spaceId/dashboards/…，会话 cookie + CSRF）的请求和响应类型。
 * 外层字段照网页接口的惯例用 camelCase；快照里的内容（parts 里的各节）保持协议的 snake_case，见 types.ts。
 */
import type { ApprovalInfo, PageType } from '../briefing/types';
import type { PageStatusDTO } from '../web-api';
import type { DashboardData, DashboardEvent, DashboardPart, DashboardSection } from './types';

/** 快照里提到的本空间页面（项目、待决定的 page，链接的 page，以及和项目 id 同名的事项）。只列得到的，键是快照里的写法。 */
export interface DashboardPageRef {
  id: string;
  slug: string | null;
  title: string;
  type: PageType;
  status: PageStatusDTO;
}

/** 空间里还没处理的方案和汇报：在工作台上列出来，点了去原来的批阅页处理。 */
export interface DashboardPendingPage {
  id: string;
  slug: string | null;
  title: string;
  type: 'plan' | 'report';
  /** 挂着的事项 slug；没挂为 null。 */
  item: string | null;
  approval: ApprovalInfo | null;
}

/** 这一节的来源暂时取不到，显示的是上次好的内容。 */
export interface DashboardFallback {
  /** 上次好的内容是什么时候核对的。 */
  checkedAt: string;
  /** 取不到的来源的名字。 */
  source: string;
}

/** 本人已读到哪里：只增不减，跨设备共用；和批阅、批准无关。 */
export interface DashboardRead {
  revision: number;
  at: string;
}

/** 当前发布的自定义视图。 */
export interface DashboardTemplateRef {
  version: number;
  /** 沙箱里的地址（带短期令牌）。 */
  url: string;
}

/**
 * GET /api/web/spaces/:spaceId/dashboards/:slug[?since=<revision>]
 * since 是手上那份的 revision：parts 只带这之后变过的节，没变过的不带；不传时全带。其余字段每次都是最新的整份。
 * 还没有这个工作台时 404 dashboard_not_found；有模板但还没发过快照时 revision 为 0、checkedAt 为 null。
 */
export interface DashboardResponse {
  slug: string;
  /** 服务器现在的时间：算「多久没核对」用它，不用设备自己的钟。 */
  serverNow: string;
  revision: number;
  /** 数据最近一次核对的时间（内容没变也会更新）。 */
  checkedAt: string | null;
  /** 内容最近一次有变化的时间。 */
  updatedAt: string | null;
  /** events 是累积下来的最近 200 条（新的在前），比快照里的多；更早的用 events 接口翻。 */
  parts: Partial<DashboardData>;
  /** 每一节现在内容的指纹，每次都全带。合并之后和手上的对不上（请求乱序、服务器恢复过备份），就不带 since 重新取整份。 */
  hashes: Partial<Record<DashboardPart, string>>;
  fallback: Partial<Record<DashboardSection, DashboardFallback>>;
  /** 已读之后变过或新出现的条目 id；从没标过已读时为空（界面显示最近的变化）。 */
  unread: Partial<Record<DashboardSection, string[]>>;
  read: DashboardRead | null;
  refs: Record<string, DashboardPageRef>;
  pending: DashboardPendingPage[];
  /** 更早的动态的游标；没有更早的为 null。 */
  eventsCursor: string | null;
  template: DashboardTemplateRef | null;
}

/** 动态接口一次最多给几条（limit 的上限，工作台首屏也带这么多），以及搜索的文字（q）最多多长。 */
export const EVENTS_PAGE_MAX = 200;
export const EVENTS_QUERY_MAX = 200;

/** GET …/dashboards/:slug/events?before=&project=&kind=&q=&limit=：累积的动态，新的在前。project=- 表示不属于任何项目的。 */
export interface DashboardEventsResponse {
  events: DashboardEvent[];
  nextCursor: string | null;
  /** 这一页动态提到的本空间页面，写法同 DashboardResponse.refs。 */
  refs: Record<string, DashboardPageRef>;
}

/** POST …/dashboards/:slug/read：标为已读到 revision（页面上正显示的那一次），之后才到的仍算没看过。 */
export interface MarkDashboardReadRequest {
  revision: number;
}
export interface MarkDashboardReadResponse {
  read: DashboardRead;
}

/* ---------------- 自定义视图（模板） ---------------- */

/** 模板的备注最多几个字。 */
export const TEMPLATE_NOTE_MAX_CHARS = 200;

/** 一版模板的三段内容。 */
export interface DashboardTemplateSource {
  html: string;
  css: string;
  js: string;
}

export interface DashboardTemplateDTO {
  version: number;
  note: string;
  bytes: number;
  createdAt: string;
  /** 谁建的：Agent 的 key 名，或者机主在网页上建的。 */
  createdBy: { kind: 'key' | 'user'; name: string };
  /** 现在用的是不是这一版。 */
  published: boolean;
}

/** GET …/dashboards/:slug/templates：各版模板，新的在前。published 为 null 时用默认视图。 */
export interface DashboardTemplatesResponse {
  published: number | null;
  templates: DashboardTemplateDTO[];
}

/** GET …/dashboards/:slug/templates/:version：一版的源码和预览地址。 */
export interface DashboardTemplateDetailResponse {
  template: DashboardTemplateDTO;
  source: DashboardTemplateSource;
  preview: DashboardTemplateRef;
}

/** POST …/dashboards/:slug/templates[?dry_run=true]：存一版新的（不发布）。内容和最新一版相同时不重复存。 */
export interface CreateDashboardTemplateRequest extends DashboardTemplateSource {
  note?: string;
}
export interface CreateDashboardTemplateResponse {
  /** dry_run 时为 null。 */
  template: DashboardTemplateDTO | null;
  warnings: { code: string; message: string; field?: string }[];
}

/**
 * PUT …/dashboards/:slug/template：换成第 version 版，null 是回到默认视图；发布、回退、停用都是它。
 * expected 是以为现在用着的那一版（没有为 null），对不上返回 409 template_conflict。
 */
export interface PublishDashboardTemplateRequest {
  version: number | null;
  expected: number | null;
}
export interface PublishDashboardTemplateResponse {
  published: number | null;
}
