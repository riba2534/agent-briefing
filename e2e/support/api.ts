/**
 * 从测试进程直接调接口灌数据：网页接口（管理员会话，global-setup 登录一次）和 Agent API（每个测试自己建空间和 key）。
 * 每个测试用自己的空间，测试之间不共享页面，可以并行跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FULL_SNAPSHOT } from '../../src/shared/dashboard/fixture';
import type { DashboardTemplateSource } from '../../src/shared/dashboard/web';

export const BASE_URL = process.env.E2E_BASE_URL!;

export interface Session {
  cookie: string;
  csrf: string;
}

/** 管理员会话（global-setup 登录一次）。 */
export function session(): Session {
  return JSON.parse(process.env.E2E_SESSION!) as Session;
}

async function call<T>(method: string, url: string, headers: Record<string, string>, body?: string): Promise<T> {
  const res = await fetch(BASE_URL + url, { method, headers, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${text}`);
  return JSON.parse(text) as T;
}

/** 网页接口（/api/web），默认用管理员会话。 */
export function web<T = Record<string, unknown>>(method: string, url: string, body?: unknown, s: Session = session()): Promise<T> {
  return call<T>(method, `/api/web${url}`, { 'content-type': 'application/json', cookie: s.cookie, 'x-csrf-token': s.csrf }, body === undefined ? undefined : JSON.stringify(body));
}

let registered = 0;
/**
 * 新注册一个普通用户，返回它的会话。看得到「别的空间」的检查（例如提交后进入下一份、批完了列出别的空间）要用自己的账号，
 * 不然会看到并行的其他测试建的几百个空间。注册按 IP 限速（每小时 10 次），测试服务开了 TRUST_PROXY，每次换一个 X-Forwarded-For。
 */
export async function registerUser(): Promise<Session> {
  const { invite } = await web<{ invite: { code: string } }>('POST', '/admin/invites', { maxUses: 1, note: 'e2e' });
  const n = ++registered;
  const username = `e2e-${process.pid}-${n}`.slice(0, 32);
  const res = await fetch(`${BASE_URL}/api/web/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.${(process.pid >> 8) & 255}.${process.pid & 255}.${n & 255}` },
    body: JSON.stringify({ code: invite.code, username, password: 'e2e-user-password' }),
  });
  if (!res.ok) throw new Error(`注册失败：${res.status} ${await res.text()}`);
  const { csrfToken } = (await res.json()) as { csrfToken: string };
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0]!, csrf: csrfToken };
}

export interface PageRef {
  id: string;
  version: number;
  slug: string;
}

export interface SpaceRef {
  id: string;
  name: string;
  key: string;
  /** 用 Agent API 发一份页面（Markdown 带 front matter）。 */
  publish(markdown: string): Promise<PageRef>;
  /** 用 Agent API 给已有的 slug 发新版本。 */
  update(slug: string, markdown: string): Promise<PageRef>;
}

interface PageResponse {
  page: { id: string; version: number; slug: string };
}

function agent<T>(method: string, url: string, key: string, markdown: string): Promise<T> {
  return call<T>(method, `/api/v1${url}`, { authorization: `Bearer ${key}`, 'content-type': 'text/markdown' }, markdown);
}

function agentJson<T>(method: string, url: string, key: string, body?: unknown): Promise<T> {
  return call<T>(method, `/api/v1${url}`, { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body === undefined ? undefined : JSON.stringify(body));
}

export async function createSpace(name: string, s: Session = session()): Promise<SpaceRef> {
  const { space } = await web<{ space: { id: string; name: string } }>('POST', '/spaces', { name }, s);
  const { secret: key } = await web<{ secret: string }>('POST', `/spaces/${space.id}/keys`, { name: 'e2e' }, s);
  const ref = (r: PageResponse): PageRef => ({ id: r.page.id, version: r.page.version, slug: r.page.slug });
  return {
    id: space.id,
    name: space.name,
    key,
    publish: async (md) => ref(await agent<PageResponse>('POST', '/pages', key, md)),
    update: async (slug, md) => ref(await agent<PageResponse>('PUT', `/pages/${encodeURIComponent(slug)}`, key, md)),
  };
}

/** 整段批注：挂在某个块（data-block）上。 */
export function annotateBlock(page: PageRef, block: string, body: string, s?: Session) {
  return web('POST', `/pages/${page.id}/annotations`, { version: page.version, anchor: { type: 'block', block, section: null }, kind: 'comment', body }, s);
}

export function submitReview(page: PageRef, verdict: 'approve' | 'revise' | 'reject', comment = '', s?: Session) {
  return web('POST', `/pages/${page.id}/review/submit`, { version: page.version, verdict, answers: {}, comment }, s);
}

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');

/** e2e/fixtures 下的 Markdown，换掉 slug 和标题，同一个空间里可以发多份。 */
export function fixture(name: string, replace: { slug?: string; title?: string } = {}): string {
  let md = fs.readFileSync(path.join(FIXTURES, name), 'utf8');
  if (replace.slug) md = md.replace(/^slug: .*$/m, `slug: ${replace.slug}`);
  if (replace.title) md = md.replace(/^title: .*$/m, `title: ${replace.title}`);
  return md;
}

/* ---------------- 工作台 ---------------- */

type SnapshotItem = Record<string, unknown> & { id: string };

/** 快照的 data，各节里的条目写得宽松，检查里直接改字段、加条目。 */
export interface Snapshot {
  schema_version: number;
  projects: SnapshotItem[];
  tasks: SnapshotItem[];
  events: SnapshotItem[];
  decisions: SnapshotItem[];
  commitments: SnapshotItem[];
  agenda: SnapshotItem[];
  actions: SnapshotItem[];
  verifications: SnapshotItem[];
  health: { state: string; issues: string[]; metrics: unknown[]; sources: SnapshotItem[] };
}

/** 内置示例（src/shared/dashboard/fixture.ts）是按这一刻写的。 */
const SNAPSHOT_NOW = Date.parse('2026-01-15T10:00:00+08:00');

/** 内置的示例快照，全部时间一起挪到以 now 为准，每次给一份新的。 */
export function snapshot(now = new Date()): Snapshot {
  const shift = now.getTime() - SNAPSHOT_NOW;
  const text = JSON.stringify(FULL_SNAPSHOT).replace(/"\d{4}-\d\d-\d\dT[^"]+"/g, (iso) => `"${new Date(Date.parse(iso.slice(1, -1)) + shift).toISOString()}"`);
  return JSON.parse(text) as Snapshot;
}

/**
 * 接近真用起来的规模（内容是编的）：默认 15 件等你定、9 个项目、291 件任务、200 条动态。截止写在任务上，待决定只写是哪件任务。
 * long 接在每个标题、名字和说明后面，看长文字怎么排。
 */
export function busySnapshot({ projects = 9, needs = 15, blocked = 3, long = '' } = {}): Snapshot {
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  // 每 5 件里有 1 件不属于任何项目
  const project = (i: number) => (i % 5 === 4 ? null : `p${i % projects}`);
  const data = snapshot();
  data.projects = Array.from({ length: projects }, (_, i) => ({
    id: `p${i}`,
    name: `示例项目 ${i + 1}${long}`,
    stage: ['验证', '开发', '评审'][i % 3],
    summary: `主要的改动已经做完，正在核对两处结果${long}`,
    next: `核对完交给另一位复核${long}`,
  }));
  data.tasks = Array.from({ length: 291 }, (_, i) => ({
    id: `t${i}`,
    project_id: project(i),
    title: `第 ${i + 1} 件示例任务：整理一份清单${long}`,
    state: i < needs ? 'needs_you' : i < 40 ? 'running' : i < 60 ? 'waiting' : 'done',
    updated_at: at(-i * 7),
    ...(i < needs ? { due_at: at(600 * (i + 1)) } : {}),
    ...(i >= 20 && i < 20 + blocked ? { blocked_by: ['t45'] } : {}),
  }));
  data.decisions = Array.from({ length: needs }, (_, i) => ({
    id: `d${i}`,
    project_id: project(i),
    task_id: `t${i}`,
    title: `第 ${i + 1} 件要定的：清单按哪种办法排${long}`,
    summary: `两种办法都试过${long}`,
    state: 'open',
    recommendation: `第 ${i + 1} 件建议按时间排${long}`,
    impact: `第 ${i + 1} 件晚定一天，清单晚一天${long}`,
  }));
  data.events = Array.from({ length: 200 }, (_, i) => ({ id: `e${i}`, project_id: `p${i % projects}`, kind: 'progress', at: at(-i * 11), title: `第 ${200 - i} 份清单理完了${long}` }));
  Object.assign(data, { commitments: [], agenda: [], actions: [], verifications: [] });
  return data;
}

/** 条目按 id 取出来改。 */
export function itemOf(list: SnapshotItem[], id: string): SnapshotItem {
  const item = list.find((x) => x.id === id);
  if (!item) throw new Error(`快照里没有 ${id}`);
  return item;
}

const DASHBOARD = '/dashboards/work-progress';

/** 用 Agent API 发一份快照（先读现在的 revision），返回发完以后的 revision。checkedAt 不写时是现在。 */
export async function putSnapshot(space: SpaceRef, data: Snapshot, checkedAt = new Date()): Promise<number> {
  const { dashboards } = await agentJson<{ dashboards: { slug: string; revision: number }[] }>('GET', '/dashboards', space.key);
  const expected_revision = dashboards.find((d) => d.slug === 'work-progress')?.revision ?? 0;
  const res = await agentJson<{ revision: number }>('PUT', `${DASHBOARD}/snapshot`, space.key, { expected_revision, checked_at: checkedAt.toISOString(), data });
  return res.revision;
}

/** 用 Agent API 存一版自定义视图，返回版本号；还没有启用。 */
export async function saveTemplate(space: SpaceRef, source: Partial<DashboardTemplateSource>, note = ''): Promise<number> {
  const { template } = await agentJson<{ template: { version: number } }>('POST', `${DASHBOARD}/templates`, space.key, { html: '', css: '', js: '', ...source, note });
  return template.version;
}

/** 用 Agent API 换在用的自定义视图；null 是默认视图。 */
export async function publishTemplate(space: SpaceRef, version: number | null): Promise<void> {
  const { published } = await agentJson<{ published: number | null }>('GET', `${DASHBOARD}/templates`, space.key);
  await agentJson('PUT', `${DASHBOARD}/template`, space.key, { version, expected_version: published });
}
