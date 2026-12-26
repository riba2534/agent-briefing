/**
 * 工作台（/s/:spaceId/dashboard/:slug）的快照协议：Agent 定时用 PUT /api/v1/dashboards/{slug}/snapshot 发来的数据。
 * 字段名照协议用 snake_case，服务端、网页和自定义模板拿到的都是同一套名字，不再换一遍。
 *
 * 快照只是展示用的数据：里面的文字一律按纯文本显示，链接只认 http(s) 和本空间的页面，看过、刷新都不等于批准。
 * 要机主拍板的事仍然发方案，在原来的批阅页处理；快照里的 decisions 只负责把它们按项目列出来、跳过去。
 */

export const DASHBOARD_SCHEMA_VERSION = 1;

/** 固定标识：没有特别要求时工作台都用它，地址是 /s/{space}/dashboard/work-progress。 */
export const DEFAULT_DASHBOARD_SLUG = 'work-progress';

/** 超过这么久没有核对（checked_at）就明确提示数据可能过时。 */
export const DASHBOARD_STALE_MS = 15 * 60 * 1000;

/** 快照里的几个列表（节）。 */
export const DASHBOARD_SECTIONS = ['projects', 'tasks', 'events', 'decisions', 'commitments', 'agenda', 'actions'] as const;
export type DashboardSection = (typeof DASHBOARD_SECTIONS)[number];

export const SECTION_LABEL: Record<DashboardSection, string> = {
  projects: '项目',
  tasks: '任务',
  events: '动态',
  decisions: '待决定',
  commitments: '承诺',
  agenda: '日程',
  actions: '自动代办',
};

/** 任务状态。中文说法见 TASK_STATE_LABEL。 */
export const TASK_STATES = [
  'discovered',
  'preparing',
  'running',
  'reviewing',
  'rework',
  'waiting',
  'needs_you',
  'paused',
  'delivered',
  'verifying',
  'done',
  'canceled',
] as const;
export type TaskState = (typeof TASK_STATES)[number];

export const TASK_STATE_LABEL: Record<TaskState, string> = {
  discovered: '刚发现',
  preparing: '准备中',
  running: '在做',
  reviewing: '复核中',
  rework: '返工中',
  waiting: '等外部',
  needs_you: '等你',
  paused: '已暂停',
  delivered: '已交付',
  verifying: '验证中',
  done: '已完成',
  canceled: '已取消',
};

/** 常见的动态种类；别的值照收，显示成「动态」。 */
export const EVENT_KIND_LABEL: Record<string, string> = {
  progress: '进展',
  result: '结果',
  decision: '决定',
  blocker: '受阻',
  correction: '更正',
};

/** 条目 state、自动代办 kind 里常见英文值的说法；别的值原样显示。 */
export const ENTRY_WORD: Record<string, string> = {
  open: '待处理',
  pending: '待处理',
  prepared: '已备好',
  done: '已完成',
  decided: '已定',
  approved: '已同意',
  rejected: '已否决',
  resolved: '已解决',
  closed: '已结束',
  canceled: '已取消',
  cancelled: '已取消',
  archived: '已归档',
  fulfilled: '已兑现',
  expired: '已过期',
  conclusion: '给出结论',
  progress: '进度回复',
};

export function entryWord(v: string): string {
  return Object.hasOwn(ENTRY_WORD, v) ? ENTRY_WORD[v]! : v;
}

export const HEALTH_STATES = ['ok', 'warn', 'error', 'unknown'] as const;
export type HealthState = (typeof HEALTH_STATES)[number];

export const HEALTH_LABEL: Record<HealthState, string> = { ok: '正常', warn: '有提醒', error: '有问题', unknown: '状态不明' };

/**
 * 链接：url 是外部地址（只认 http、https，不能带用户名密码）；page 是本空间页面的 slug 或 id，由网站按权限换成站内地址，
 * 页面不在或不属于这个空间时只显示文字。两个至少写一个，都写时先用 page。
 */
export interface DashboardLink {
  label: string;
  url: string | null;
  page: string | null;
}

interface Linked {
  links: DashboardLink[];
  evidence: DashboardLink[];
}

export interface DashboardProject extends Linked {
  id: string;
  name: string;
  /** 真实所处的阶段，一个短词；没写为 null（界面不显示，不编百分比）。 */
  stage: string | null;
  summary: string | null;
  next: string | null;
  owner: string | null;
  due_at: string | null;
  updated_at: string | null;
  /** 关联的已有页面（事项的 slug 或 id）；没写时网站再按项目 id 找同名 slug 的事项。 */
  page: string | null;
}

/** 在等谁、等什么、从什么时候开始等。快照里可以只写一句话，这时整句放在 what。 */
export interface DashboardWaiting {
  who: string | null;
  what: string | null;
  since: string | null;
}

export interface DashboardTask extends Linked {
  id: string;
  /** null 表示独立事项，不属于任何项目。 */
  project_id: string | null;
  title: string;
  state: TaskState;
  summary: string | null;
  next: string | null;
  owner: string | null;
  updated_at: string | null;
  due_at: string | null;
  next_check_at: string | null;
  blocked_by: string[];
  waiting_for: DashboardWaiting | null;
}

export interface DashboardEvent extends Linked {
  /** 稳定的去重键：同一个 id 只算一条，内容改了按新的显示。 */
  id: string;
  project_id: string | null;
  task_id: string | null;
  kind: string;
  at: string;
  title: string;
  detail: string | null;
}

/** 待决定、承诺、日程、自动代办共用一套字段，各自只用得上其中几个。 */
export interface DashboardEntry extends Linked {
  id: string;
  project_id: string | null;
  task_id: string | null;
  title: string;
  at: string | null;
  summary: string | null;
  state: string | null;
  next: string | null;
  /** 谁做的、谁承诺的。 */
  actor: string | null;
  due_at: string | null;
  /** 待决定：建议怎么定。 */
  recommendation: string | null;
  /** 待决定：定或不定会怎样。 */
  impact: string | null;
  /** 自动代办：依据哪条授权或规则。 */
  authority: string | null;
  /** 自动代办的类型，例如「回复评论」；没写归到「其他」。 */
  kind: string | null;
  /** 自动代办作用的对象。 */
  object: string | null;
  starts_at: string | null;
  ends_at: string | null;
  /** 待决定对应的批阅页（slug 或 id）：去那里处理。 */
  page: string | null;
}

export interface DashboardMetric {
  label: string;
  value: string;
}

/** 一个数据来源的状态。sections 写它负责哪几节：它取不到、而那一节是空的时，网站沿用上次好的内容并标明时间。 */
export interface DashboardSource {
  id: string;
  label: string;
  state: HealthState;
  checked_at: string | null;
  detail: string | null;
  sections: DashboardSection[];
}

export interface DashboardHealth {
  state: HealthState;
  issues: string[];
  metrics: DashboardMetric[];
  sources: DashboardSource[];
}

/** 每一节里一条的类型。 */
export interface DashboardItems {
  projects: DashboardProject;
  tasks: DashboardTask;
  events: DashboardEvent;
  decisions: DashboardEntry;
  commitments: DashboardEntry;
  agenda: DashboardEntry;
  actions: DashboardEntry;
}

export type DashboardLists = { [K in DashboardSection]: DashboardItems[K][] };

/** 规范化后的快照：只有协议里的字段，没写的补成 null 或空列表。界面和自定义模板都只用它，不碰原始数据。 */
export interface DashboardData extends DashboardLists {
  health: DashboardHealth;
}

/** 按节增量更新时的键：七个列表加 health。 */
export type DashboardPart = DashboardSection | 'health';
export const DASHBOARD_PARTS: readonly DashboardPart[] = [...DASHBOARD_SECTIONS, 'health'];

/** 待决定、承诺、日程、代办里表示「已经了结」的 state：不再算进等你的事。 */
const CLOSED_STATES = new Set(['done', 'decided', 'approved', 'rejected', 'resolved', 'closed', 'canceled', 'cancelled', 'archived', 'fulfilled', 'expired']);

export function isOpenEntry(e: Pick<DashboardEntry, 'state'>): boolean {
  return e.state === null || !CLOSED_STATES.has(e.state.toLowerCase());
}
