/**
 * 页面相关测试共用的造数据工具（只给测试用）。
 */
import fs from 'node:fs';
import { parseBriefing } from '../../shared/briefing';
import type { DecisionAnswer, ReviewAnswers } from '../../shared/briefing/types';
import type { SpaceRow, UserRow } from '../auth/rows';
import {
  agentRequest,
  createKey,
  createSpace,
  createUser,
  makeTestContext,
  webRequest,
  type TestContext,
  type WebAuth,
  sessionFor,
} from '../test/helpers';

export const EXAMPLE_MD = fs.readFileSync(new URL('../../shared/briefing/fixtures/example.md', import.meta.url), 'utf8');

/** 改一下摘要，得到内容不同、结构相同的下一版。 */
export function revised(md: string, tag: string): string {
  return md.replace(/^summary: (.*)$/m, (_m, s: string) => `summary: ${s}（${tag}）`);
}

/** 去掉 front matter 里的 slug 行。 */
export function withoutSlug(md: string): string {
  return md.replace(/^slug: .*\n/m, '');
}

/** 替换 front matter 里的 slug。 */
export function withSlug(md: string, slug: string): string {
  return md.replace(/^slug: .*$/m, `slug: ${slug}`);
}

export interface Actor {
  user: UserRow;
  auth: WebAuth;
  space: SpaceRow;
  key: { id: string; secret: string };
}

export async function makeActor(t: TestContext, username: string): Promise<Actor> {
  const user = await createUser(t, { username });
  const space = createSpace(t, user, `${username} 的空间`);
  return { user, auth: sessionFor(t, user), space, key: createKey(t, space, `${username}-agent`) };
}

export async function setup(): Promise<{ t: TestContext; alice: Actor; bob: Actor }> {
  const t = makeTestContext();
  return { t, alice: await makeActor(t, 'alice'), bob: await makeActor(t, 'bob') };
}

export type Json = any;

export async function call(res: Response | Promise<Response>): Promise<{ status: number; body: Json; headers: Headers }> {
  const r = await res;
  const text = await r.text();
  let body: Json = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 响应原样返回 */
  }
  return { status: r.status, body, headers: r.headers };
}

/** 用 Agent API 建页面，断言成功，返回响应体。 */
export async function publish(t: TestContext, secret: string, md: string = EXAMPLE_MD): Promise<Json> {
  const r = await call(agentRequest(t, secret, 'POST', '/api/v1/pages', md));
  if (r.status !== 201) throw new Error(`建页面失败：${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

export function answer(selected: string[], extra: Partial<DecisionAnswer> = {}): DecisionAnswer {
  return { selected, other: null, text: null, note: null, ...extra };
}

/** 示例页面的必答题全部按推荐作答。 */
export const RECOMMENDED_ANSWERS: ReviewAnswers = {
  storage: answer(['s3']),
  retention: answer(['o2']),
};

/** 示例页面里某一节第一个指定类型的块 id。 */
export function blockIn(md: string, section: string, type = 'paragraph'): string {
  const b = parseBriefing(md).blocks.find((x) => x.section === section && x.node.type === type);
  if (!b) throw new Error(`找不到「${section}」里的 ${type} 块`);
  return b.id;
}

export function submit(
  t: TestContext,
  auth: WebAuth,
  pageId: string,
  body: { version: number; verdict: 'approve' | 'revise' | 'reject'; answers?: ReviewAnswers; comment?: string },
) {
  return call(
    webRequest(t, auth, 'POST', `/api/web/pages/${pageId}/review/submit`, {
      answers: {},
      comment: '',
      ...body,
    }),
  );
}

export function annotate(
  t: TestContext,
  auth: WebAuth,
  pageId: string,
  body: { version: number; block: string; body: string; quote?: string; kind?: 'comment' | 'change_request' | 'question' },
) {
  const anchor = body.quote
    ? { type: 'text', block: body.block, section: null, quote: { exact: body.quote, prefix: '', suffix: '' } }
    : { type: 'block', block: body.block, section: null };
  return call(
    webRequest(t, auth, 'POST', `/api/web/pages/${pageId}/annotations`, {
      version: body.version,
      anchor,
      kind: body.kind ?? 'comment',
      body: body.body,
    }),
  );
}

export { agentRequest, webRequest, makeTestContext };
