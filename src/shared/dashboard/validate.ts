/**
 * 快照的校验和规范化。validateSnapshot 一次列出全部问题（field 用点号路径），通过后返回规范化的数据；
 * 协议里没有的字段原样留在库里、读回时照样返回，但不进规范化的结果，所以界面和模板永远看不到它们。
 */
import { relatedLinkUrl } from '../briefing/front-matter';
import {
  DASHBOARD_SCHEMA_VERSION,
  DASHBOARD_SECTIONS,
  DUE_BASES,
  DUE_PRECISIONS,
  HEALTH_STATES,
  OPTIONAL_SECTIONS,
  SECTION_LABEL,
  TASK_STATES,
  WAITING_KINDS,
  type DashboardData,
  type DashboardEntry,
  type DashboardEvent,
  type DashboardHealth,
  type DashboardLink,
  type DashboardLists,
  type DashboardMetric,
  type DashboardProject,
  type DashboardSection,
  type DashboardSource,
  type DashboardTask,
  type DashboardWaiting,
  type Deadlines,
  type HealthState,
  type TaskState,
} from './types';

export interface SnapshotIssue {
  code: 'invalid_snapshot' | 'unsupported_schema_version' | 'unsafe_link' | 'credential_in_data';
  message: string;
  field: string;
  hint?: string;
}

export interface SnapshotWarning {
  code: 'unknown_project' | 'unknown_task' | 'ignored_value';
  message: string;
  field: string;
}

/** 每一节最多多少条。 */
export const SECTION_MAX: Record<DashboardSection, number> = {
  projects: 200,
  tasks: 2000,
  events: 2000,
  decisions: 500,
  commitments: 500,
  agenda: 1000,
  actions: 1000,
  verifications: 500,
};

export const ID_MAX = 200;
export const TITLE_MAX = 300;
export const TEXT_MAX = 4000;
const SHORT_MAX = 200;
/** 一条的 links、evidence 各最多多少个。 */
export const LINKS_MAX = 20;
const BLOCKERS_MAX = 50;
/** also 最多写几个项目。 */
export const ALSO_MAX = 20;
export const RANK_MAX = 1_000_000;
const URL_MAX = 2000;
/** 一次最多列出这么多个问题，免得一份全错的快照返回几兆的错误。 */
const ISSUES_MAX = 50;

type Raw = Record<string, unknown>;

/** 带时区的 ISO 8601 时间。 */
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/** 时间转成 UTC 的 ISO 字符串；不带时区、不存在的时间为 null。 */
export function parseTime(v: unknown): string | null {
  if (typeof v !== 'string' || !TIME_RE.test(v)) return null;
  const t = Date.parse(v);
  if (Number.isNaN(t)) return null;
  // Date.parse 会把 2 月 30 日顺延到 3 月：日期不存在时不收
  const day = Number(v.slice(8, 10));
  if (day > new Date(Date.UTC(Number(v.slice(0, 4)), Number(v.slice(5, 7)), 0)).getUTCDate()) return null;
  return new Date(t).toISOString();
}

/** 快照最多嵌套多少层；协议本身只有五六层。 */
const DEPTH_MAX = 32;

/** 嵌套是不是太深。逐层展开，不递归：几十万层的括号也不会把调用栈用完。 */
function tooDeep(raw: unknown): boolean {
  let level: unknown[] = [raw];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > DEPTH_MAX) return true;
    const next: unknown[] = [];
    for (const v of level) {
      if (typeof v !== 'object' || v === null) continue;
      for (const x of Array.isArray(v) ? v : Object.values(v)) if (typeof x === 'object' && x !== null) next.push(x);
    }
    level = next;
  }
  return false;
}

/** 本站 API key 的样子：快照会显示在网页上、也会原样读回，不能带进来。 */
const API_KEY_RE = /abk_[0-9a-z]{8}_[0-9A-Za-z]{43}/;

const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 没写、写 null 或空白都算没写。 */
const blank = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

class Reader {
  readonly issues: SnapshotIssue[] = [];
  readonly warnings: SnapshotWarning[] = [];

  add(code: SnapshotIssue['code'], field: string, message: string, hint?: string): void {
    if (this.issues.length < ISSUES_MAX) this.issues.push({ code, field, message: `${field} ${message}`, ...(hint ? { hint } : {}) });
  }

  bad(field: string, message: string, hint?: string): void {
    this.add('invalid_snapshot', field, message, hint);
  }

  /** 可以不写的文字；空白算没写。 */
  text(o: Raw, key: string, at: string, max: number): string | null {
    const v = o[key];
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') {
      this.bad(`${at}.${key}`, '必须是字符串');
      return null;
    }
    const s = v.trim();
    if (s.length > max) this.bad(`${at}.${key}`, `最多 ${max} 个字符，现在 ${s.length} 个`);
    return s || null;
  }

  required(o: Raw, key: string, at: string, max: number): string {
    const s = this.text(o, key, at, max);
    if (s === null && (o[key] === undefined || o[key] === null || typeof o[key] === 'string')) this.bad(`${at}.${key}`, '必填，不能为空');
    return s ?? '';
  }

  /** id：稳定的标识，原样保存，不去空白。 */
  id(o: Raw, at: string): string {
    const v = o.id;
    if (typeof v !== 'string' || v.trim() === '' || v !== v.trim()) {
      this.bad(`${at}.id`, '必填，是一个稳定的字符串，前后不能有空白');
      return '';
    }
    if (v.length > ID_MAX) this.bad(`${at}.id`, `最多 ${ID_MAX} 个字符`);
    return v;
  }

  time(o: Raw, key: string, at: string): string | null {
    const v = o[key];
    if (v === undefined || v === null || v === '') return null;
    const t = parseTime(v);
    if (t === null) this.bad(`${at}.${key}`, '不是带时区的时间', '写成 2026-01-15T10:00:00+08:00 或 2026-01-15T02:00:00Z');
    return t;
  }

  links(o: Raw, key: string, at: string): DashboardLink[] {
    const v = o[key];
    if (v === undefined || v === null) return [];
    const path = `${at}.${key}`;
    if (!Array.isArray(v)) {
      this.bad(path, '必须是列表，例如 [{"label":"说明","url":"https://example.com"}]');
      return [];
    }
    if (v.length > LINKS_MAX) this.bad(path, `最多 ${LINKS_MAX} 个链接`);
    return v.slice(0, LINKS_MAX).flatMap((raw, i): DashboardLink[] => {
      const p = `${path}[${i}]`;
      if (!isRecord(raw)) {
        this.bad(p, '必须是 {"label","url"} 对象');
        return [];
      }
      const url = this.url(raw, p);
      const page = this.text(raw, 'page', p, SHORT_MAX);
      if (blank(raw.url) && page === null) this.bad(p, '要写 url，或者用 page 写本空间页面的 slug');
      const label = this.text(raw, 'label', p, TITLE_MAX);
      return [{ label: label ?? page ?? (url ? new URL(url).host : ''), url, page }];
    });
  }

  private url(o: Raw, at: string): string | null {
    const v = this.text(o, 'url', at, URL_MAX);
    if (v === null) return null;
    const url = relatedLinkUrl(v);
    if (url === null) {
      this.add('unsafe_link', `${at}.url`, `只能是 http 或 https 的完整地址，不能带用户名密码，编码后最多 ${URL_MAX} 个字符`, '本空间的页面用 page 写 slug，不用拼地址');
    }
    return url;
  }

  ids(o: Raw, key: string, at: string): string[] {
    const v = o[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
      this.bad(`${at}.${key}`, '必须是任务 id 的列表');
      return [];
    }
    if (v.length > BLOCKERS_MAX) this.bad(`${at}.${key}`, `最多 ${BLOCKERS_MAX} 个`);
    return [...new Set(v as string[])].slice(0, BLOCKERS_MAX);
  }

  warn(code: SnapshotWarning['code'], field: string, message: string): void {
    if (this.warnings.length < ISSUES_MAX) this.warnings.push({ code, field, message });
  }

  /*
   * 第一版之后加的字段用下面这几个读：没写就没有这个键；写得不对只提醒、当没写，不拒收整份。
   * 第一版说过不认识的字段照收，已经在用同名字段放别的东西的发布方，不能因为网站升级就开始发不出去。
   */
  private skip(field: string, message: string): undefined {
    this.warn('ignored_value', field, `${field} ${message}，当没写`);
    return undefined;
  }

  addedText(o: Raw, key: string, at: string, max: number): string | undefined {
    const v = o[key];
    if (blank(v)) return undefined;
    if (typeof v !== 'string') return this.skip(`${at}.${key}`, '不是字符串');
    const s = v.trim();
    if (s.length > max) this.warn('ignored_value', `${at}.${key}`, `${at}.${key} 最多 ${max} 个字符，后面的没有显示`);
    return clip(s, max);
  }

  addedTime(o: Raw, key: string, at: string): string | undefined {
    const v = o[key];
    if (blank(v)) return undefined;
    return parseTime(v) ?? this.skip(`${at}.${key}`, '不是带时区的时间');
  }

  addedWord<T extends string>(o: Raw, key: string, at: string, words: readonly T[]): T | undefined {
    const v = o[key];
    if (blank(v)) return undefined;
    return words.find((w) => w === v) ?? this.skip(`${at}.${key}`, `只认 ${words.join('、')}`);
  }

  addedRank(o: Raw, key: string, at: string): number | undefined {
    const v = o[key];
    if (blank(v)) return undefined;
    return Number.isInteger(v) && (v as number) >= 1 && (v as number) <= RANK_MAX ? (v as number) : this.skip(`${at}.${key}`, `不是 1 到 ${RANK_MAX} 的整数`);
  }

  addedFlag(o: Raw, key: string, at: string): boolean | undefined {
    const v = o[key];
    if (blank(v)) return undefined;
    return typeof v === 'boolean' ? v : this.skip(`${at}.${key}`, '不是 true 或 false');
  }

  addedIds(o: Raw, key: string, at: string): string[] | undefined {
    const v = o[key];
    if (blank(v)) return undefined;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.trim() === '')) return this.skip(`${at}.${key}`, '不是 id 的列表');
    const ids = [...new Set(v as string[])];
    if (ids.length > ALSO_MAX) this.warn('ignored_value', `${at}.${key}`, `${at}.${key} 最多 ${ALSO_MAX} 个，后面的没有用`);
    return ids.length > 0 ? ids.slice(0, ALSO_MAX) : undefined;
  }
}

/** 去掉没写的键。 */
function written<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** 两个截止里后加的几个字段；精度和来源只有写了对应的时间才留。 */
function deadlines(r: Reader, o: Raw, at: string, due: string | null): Omit<Deadlines, 'due_at'> {
  const decision = r.addedTime(o, 'decision_due_at', at);
  return written({
    due_precision: due === null ? undefined : r.addedWord(o, 'due_precision', at, DUE_PRECISIONS),
    due_basis: due === null ? undefined : r.addedWord(o, 'due_basis', at, DUE_BASES),
    decision_due_at: decision,
    decision_due_precision: decision && r.addedWord(o, 'decision_due_precision', at, DUE_PRECISIONS),
    decision_due_basis: decision && r.addedWord(o, 'decision_due_basis', at, DUE_BASES),
  } as Omit<Deadlines, 'due_at'>);
}

function linked(r: Reader, o: Raw, at: string) {
  return { links: r.links(o, 'links', at), evidence: r.links(o, 'evidence', at) };
}

/** waiting_for：一句话，或 {who, what, since}。 */
function waiting(r: Reader, o: Raw, at: string): DashboardWaiting | null {
  const v = o.waiting_for;
  if (!isRecord(v)) {
    const what = r.text(o, 'waiting_for', at, TEXT_MAX);
    return what === null ? null : { who: null, what, since: null };
  }
  const p = `${at}.waiting_for`;
  const w = { who: r.text(v, 'who', p, TITLE_MAX), what: r.text(v, 'what', p, TEXT_MAX), since: r.time(v, 'since', p) };
  return w.who === null && w.what === null && w.since === null ? null : w;
}

function project(r: Reader, o: Raw, at: string): DashboardProject {
  return {
    id: r.id(o, at),
    name: r.required(o, 'name', at, TITLE_MAX),
    stage: r.text(o, 'stage', at, SHORT_MAX),
    summary: r.text(o, 'summary', at, TEXT_MAX),
    next: r.text(o, 'next', at, TEXT_MAX),
    owner: r.text(o, 'owner', at, SHORT_MAX),
    due_at: r.time(o, 'due_at', at),
    updated_at: r.time(o, 'updated_at', at),
    page: r.text(o, 'page', at, SHORT_MAX),
    ...linked(r, o, at),
  };
}

function task(r: Reader, o: Raw, at: string): DashboardTask {
  const state = o.state;
  const ok = typeof state === 'string' && (TASK_STATES as readonly string[]).includes(state);
  if (!ok) r.bad(`${at}.state`, `只能是 ${TASK_STATES.join('、')} 之一`);
  const due = r.time(o, 'due_at', at);
  return {
    id: r.id(o, at),
    project_id: r.text(o, 'project_id', at, ID_MAX),
    title: r.required(o, 'title', at, TITLE_MAX),
    state: ok ? (state as TaskState) : 'discovered',
    summary: r.text(o, 'summary', at, TEXT_MAX),
    next: r.text(o, 'next', at, TEXT_MAX),
    owner: r.text(o, 'owner', at, SHORT_MAX),
    updated_at: r.time(o, 'updated_at', at),
    due_at: due,
    next_check_at: r.time(o, 'next_check_at', at),
    blocked_by: r.ids(o, 'blocked_by', at),
    waiting_for: waiting(r, o, at),
    ...linked(r, o, at),
    ...deadlines(r, o, at, due),
    ...written({
      parent_id: r.addedText(o, 'parent_id', at, ID_MAX),
      deliverable_id: r.addedText(o, 'deliverable_id', at, ID_MAX),
      stage: r.addedText(o, 'stage', at, SHORT_MAX),
      last_result: r.addedText(o, 'last_result', at, TEXT_MAX),
      waiting_kind: r.addedWord(o, 'waiting_kind', at, WAITING_KINDS),
      can_prepare: r.addedText(o, 'can_prepare', at, TEXT_MAX),
      also: r.addedIds(o, 'also', at),
    }),
  };
}

function event(r: Reader, o: Raw, at: string): DashboardEvent {
  const time = r.time(o, 'at', at);
  if (time === null && (o.at === undefined || o.at === null || o.at === '')) r.bad(`${at}.at`, '必填，写发生的时间');
  return {
    id: r.id(o, at),
    project_id: r.text(o, 'project_id', at, ID_MAX),
    task_id: r.text(o, 'task_id', at, ID_MAX),
    kind: r.text(o, 'kind', at, 40) ?? 'progress',
    at: time ?? '1970-01-01T00:00:00.000Z',
    title: r.required(o, 'title', at, TITLE_MAX),
    detail: r.text(o, 'detail', at, TEXT_MAX),
    ...linked(r, o, at),
  };
}

function entry(r: Reader, o: Raw, at: string): DashboardEntry {
  const due = r.time(o, 'due_at', at);
  return {
    id: r.id(o, at),
    project_id: r.text(o, 'project_id', at, ID_MAX),
    task_id: r.text(o, 'task_id', at, ID_MAX),
    title: r.required(o, 'title', at, TITLE_MAX),
    at: r.time(o, 'at', at),
    summary: r.text(o, 'summary', at, TEXT_MAX),
    state: r.text(o, 'state', at, 40),
    next: r.text(o, 'next', at, TEXT_MAX),
    actor: r.text(o, 'actor', at, SHORT_MAX),
    due_at: due,
    recommendation: r.text(o, 'recommendation', at, TEXT_MAX),
    impact: r.text(o, 'impact', at, TEXT_MAX),
    authority: r.text(o, 'authority', at, TEXT_MAX),
    kind: r.text(o, 'kind', at, 40),
    object: r.text(o, 'object', at, TITLE_MAX),
    starts_at: r.time(o, 'starts_at', at),
    ends_at: r.time(o, 'ends_at', at),
    page: r.text(o, 'page', at, SHORT_MAX),
    ...linked(r, o, at),
    ...deadlines(r, o, at, due),
    ...written({
      question: r.addedText(o, 'question', at, TEXT_MAX),
      reason: r.addedText(o, 'reason', at, TEXT_MAX),
      previous_recommendation: r.addedText(o, 'previous_recommendation', at, TEXT_MAX),
      change_reason: r.addedText(o, 'change_reason', at, TEXT_MAX),
      next_check_at: r.addedTime(o, 'next_check_at', at),
      priority_rank: r.addedRank(o, 'priority_rank', at),
      is_focus: r.addedFlag(o, 'is_focus', at),
      also: r.addedIds(o, 'also', at),
    }),
  };
}

const isHealthState = (v: unknown): v is HealthState => typeof v === 'string' && (HEALTH_STATES as readonly string[]).includes(v);

/** 键值对象写成 [键, 值]，列表写成 [序号, 值]：metrics 和 sources 两种写法都收。 */
function pairs(v: unknown): [string, unknown][] {
  if (Array.isArray(v)) return v.map((x, i) => [String(i), x]);
  return isRecord(v) ? Object.entries(v) : [];
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const scalar = (v: unknown): string | null => (typeof v === 'string' ? v.trim() || null : typeof v === 'number' || typeof v === 'boolean' ? String(v) : null);

/** 指标的数值：一个值，或一组小项（{"合计": 7, "结论": 3} 显示成「合计 7、结论 3」）。 */
function metricValue(x: unknown): string | null {
  if (!isRecord(x)) return scalar(x);
  if ('value' in x) return scalar(x.value);
  return (
    Object.entries(x)
      .flatMap(([k, v]) => (scalar(v) === null ? [] : [`${k} ${scalar(v)}`]))
      .join('、') || null
  );
}

/** metrics：[{label, value}] 或 {名称: 数值}；协议没有定死格式，看不懂的跳过，不算错。 */
function metrics(v: unknown): DashboardMetric[] {
  return pairs(v)
    .flatMap(([key, x]): DashboardMetric[] => {
      const label = isRecord(x) && 'value' in x ? (scalar(x.label) ?? scalar(x.name) ?? scalar(x.id) ?? key) : key;
      const value = metricValue(x);
      return value === null ? [] : [{ label: clip(label, SHORT_MAX), value: clip(value, SHORT_MAX) }];
    })
    .slice(0, 100);
}

/** 来源状态的别的说法：只读到一部分算 warn。 */
const SOURCE_STATE: Record<string, HealthState> = { ok: 'ok', warn: 'warn', partial: 'warn', carried: 'warn', stale: 'warn', error: 'error', unknown: 'unknown' };

/**
 * sources：[{id, label?, state, checked_at?, detail?, sections?}] 或 {id: state | {...}}；checked_at 也可以写成 at，detail 也可以写成 error。
 * 没写 sections、而 id 正好是某一节的名字时，就算负责那一节，没写 label 也用那一节的中文名。state 是 off（没启用）和看不懂的跳过。
 */
function sources(v: unknown): DashboardSource[] {
  return pairs(v)
    .flatMap(([key, x]): DashboardSource[] => {
      const o: Raw = isRecord(x) ? x : { state: x };
      const id = scalar(o.id) ?? scalar(o.name) ?? key;
      const word = scalar(o.state) ?? 'unknown';
      if (word === 'off' || (!isRecord(x) && !Object.hasOwn(SOURCE_STATE, word))) return [];
      const listed: readonly unknown[] = Array.isArray(o.sections) ? o.sections : [id];
      const detail = scalar(o.detail) ?? scalar(o.error);
      return [
        {
          id: clip(id, ID_MAX),
          label: clip(scalar(o.label) ?? scalar(o.name) ?? (Object.hasOwn(SECTION_LABEL, id) ? SECTION_LABEL[id as DashboardSection] : id), SHORT_MAX),
          state: Object.hasOwn(SOURCE_STATE, word) ? SOURCE_STATE[word]! : 'unknown',
          checked_at: parseTime(o.checked_at) ?? parseTime(o.at),
          detail: detail === null ? null : clip(detail, TEXT_MAX),
          sections: DASHBOARD_SECTIONS.filter((s) => listed.includes(s)),
        },
      ];
    })
    .slice(0, 100);
}

function health(r: Reader, v: unknown): DashboardHealth {
  if (!isRecord(v)) {
    r.bad('data.health', '必填，例如 {"state":"ok","issues":[]}');
    return { state: 'unknown', issues: [], metrics: [], sources: [] };
  }
  if (!isHealthState(v.state)) r.bad('data.health.state', `只能是 ${HEALTH_STATES.join('、')} 之一`);
  const issues = v.issues ?? [];
  if (!Array.isArray(issues) || issues.some((x) => typeof x !== 'string')) r.bad('data.health.issues', '必须是简短文字的列表');
  else if (issues.length > 100) r.bad('data.health.issues', '最多 100 条');
  return {
    state: isHealthState(v.state) ? v.state : 'unknown',
    issues: Array.isArray(issues) ? issues.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => clip(x.trim(), 500)) : [],
    metrics: metrics(v.metrics),
    sources: sources(v.sources),
  };
}

const READERS: { [K in DashboardSection]: (r: Reader, o: Raw, at: string) => DashboardData[K][number] } = {
  projects: project,
  tasks: task,
  events: event,
  decisions: entry,
  commitments: entry,
  agenda: entry,
  actions: entry,
  verifications: entry,
};

function section<K extends DashboardSection>(r: Reader, name: K, v: unknown): DashboardData[K] {
  const at = `data.${name}`;
  if (!Array.isArray(v)) {
    r.bad(at, '必须是列表，没有内容时写 []');
    return [] as unknown as DashboardData[K];
  }
  if (v.length > SECTION_MAX[name]) r.bad(at, `最多 ${SECTION_MAX[name]} 条，现在 ${v.length} 条`);
  const seen = new Set<string>();
  const out: DashboardData[K][number][] = [];
  v.slice(0, SECTION_MAX[name]).forEach((raw, i) => {
    const p = `${at}[${i}]`;
    if (!isRecord(raw)) {
      r.bad(p, '必须是对象');
      return;
    }
    const item = READERS[name](r, raw, p);
    if (item.id && seen.has(item.id)) r.bad(`${p}.id`, `「${clip(item.id, 60)}」重复了，同一节里每条的 id 要不同`);
    seen.add(item.id);
    out.push(item);
  });
  return out as DashboardData[K];
}

/** 第一版之后加的一节：没写是空的；不对的那几条丢掉、提醒一句，不拒收整份（理由同 Reader 的 added…）。 */
function addedSection<K extends DashboardSection>(r: Reader, name: K, v: unknown): DashboardData[K] {
  const at = `data.${name}`;
  if (v === undefined || v === null) return [] as unknown as DashboardData[K];
  if (!Array.isArray(v)) {
    r.warn('ignored_value', at, `${at} 不是列表，当没写`);
    return [] as unknown as DashboardData[K];
  }
  if (v.length > SECTION_MAX[name]) r.warn('ignored_value', at, `${at} 最多 ${SECTION_MAX[name]} 条，后面的没有显示`);
  const seen = new Set<string>();
  return v.slice(0, SECTION_MAX[name]).flatMap((raw, i) => {
    const p = `${at}[${i}]`;
    const one = new Reader();
    const item = isRecord(raw) ? READERS[name](one, raw, p) : null;
    const why = item === null ? `${p} 不是对象` : (one.issues[0]?.message ?? (seen.has(item.id) ? `${p}.id 重复了` : null));
    if (why !== null || item === null) {
      r.warn('ignored_value', p, `${why}，这一条没有显示`);
      return [];
    }
    for (const w of one.warnings) r.warn(w.code, w.field, w.message);
    seen.add(item.id);
    return [item];
  }) as unknown as DashboardData[K];
}

function readData(r: Reader, o: Raw): DashboardData {
  const lists = Object.fromEntries(DASHBOARD_SECTIONS.map((k) => [k, OPTIONAL_SECTIONS.includes(k) ? addedSection(r, k, o[k]) : section(r, k, o[k])])) as unknown as DashboardLists;
  return { ...lists, health: health(r, o.health) };
}

/** 指向不存在的项目、任务：不算错（来源可能只取到一部分），提醒一句，界面按独立事项显示。 */
function checkRefs(r: Reader, d: DashboardData): void {
  const projects = new Set(d.projects.map((p) => p.id));
  const tasks = new Set(d.tasks.map((t) => t.id));
  for (const name of DASHBOARD_SECTIONS) {
    if (name === 'projects') continue;
    d[name].forEach((item, i) => {
      if (r.warnings.length >= ISSUES_MAX) return;
      const at = `data.${name}[${i}]`;
      if (item.project_id !== null && !projects.has(item.project_id)) {
        r.warnings.push({ code: 'unknown_project', field: `${at}.project_id`, message: `${at} 的项目「${clip(item.project_id, 60)}」不在 projects 里，按独立事项显示` });
      }
      const refs = name === 'tasks' ? [...(item as DashboardTask).blocked_by, (item as DashboardTask).parent_id ?? null] : [(item as DashboardEvent | DashboardEntry).task_id];
      for (const id of refs) {
        if (id !== null && !tasks.has(id)) r.warnings.push({ code: 'unknown_task', field: at, message: `${at} 提到的任务「${clip(id, 60)}」不在 tasks 里` });
      }
    });
  }
}

/** canonical 是 data 按键名排序的紧凑 JSON，算 content_hash 用。 */
export type SnapshotResult = { ok: true; data: DashboardData; canonical: string; warnings: SnapshotWarning[] } | { ok: false; issues: SnapshotIssue[] };

/** 校验 PUT 请求体里的 data。 */
export function validateSnapshot(raw: unknown): SnapshotResult {
  const r = new Reader();
  if (!isRecord(raw)) {
    r.bad('data', '必填，是快照对象');
    return { ok: false, issues: r.issues };
  }
  if (tooDeep(raw)) {
    r.bad('data', `嵌套太深，最多 ${DEPTH_MAX} 层`);
    return { ok: false, issues: r.issues };
  }
  if (raw.schema_version !== DASHBOARD_SCHEMA_VERSION) {
    r.add('unsupported_schema_version', 'data.schema_version', `现在只支持 ${DASHBOARD_SCHEMA_VERSION}`);
    return { ok: false, issues: r.issues };
  }
  const data = readData(r, raw);
  const canonical = canonicalJson(raw);
  if (API_KEY_RE.test(canonical)) r.add('credential_in_data', 'data', '里有本站的 API key，不能放进快照', '去掉它；这个 key 已经写进了别的地方的话，到空间设置里吊销');
  if (r.issues.length > 0) return { ok: false, issues: r.issues };
  checkRefs(r, data);
  return { ok: true, data, canonical, warnings: r.warnings };
}

/** 从库里读出已经校验过的快照：同样的规范化，不看问题（以后协议收紧时，旧数据仍然能显示）。 */
export function normalizeSnapshot(raw: unknown): DashboardData {
  const r = new Reader();
  const o = isRecord(raw) ? raw : {};
  const data = readData(r, o);
  for (const k of DASHBOARD_SECTIONS) Object.assign(data, { [k]: (data[k] as { id: string }[]).filter((x) => x.id !== '') });
  return data;
}

/**
 * 紧凑、键名排序的 JSON：内容相同、键的先后不同时得到同一个字符串，content_hash 就是它的 SHA-256。
 * 键按 UTF-16 码元排序（JavaScript 默认的字符串顺序），不转义非 ASCII 字符，数字按 JSON.stringify 的写法。
 */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (isRecord(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}
