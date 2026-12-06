/**
 * 从测试进程直接调接口灌数据：网页接口（管理员会话，global-setup 登录一次）和 Agent API（每个测试自己建空间和 key）。
 * 每个测试用自己的空间，测试之间不共享页面，可以并行跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
