/**
 * 页面相关测试共用的造数据工具（只给测试用）。
 */
import type { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { parseBriefing } from '../../shared/briefing';
import type { DecisionAnswer, ReviewAnswers, Verdict } from '../../shared/briefing/types';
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

export const REPORT_SLUG = 'report-pages';

/** 一份汇报（type: report），slug 是 REPORT_SLUG，放在 /汇报 下。 */
export const REPORT_MD = [
  '---',
  'type: report',
  'title: 汇报页面上线',
  'summary: 给 Agent Briefing 加了「汇报」类页面，已经上线。',
  `slug: ${REPORT_SLUG}`,
  'path: /汇报',
  'outcome: done',
  'links:',
  '  - { label: "PR #13", url: https://github.com/riba2534/agent-briefing/pull/13 }',
  '---',
  '',
  '## 做了什么',
  '- [x] 服务端按类型返回结果',
  '- [x] 网页上加了「已阅」按钮',
  '',
  '## 结果',
  '全部测试通过，首屏只增长了 3 KB。',
  '',
  '## 下一步',
  '观察一周，没有问题就关掉旧入口。',
  '',
].join('\n');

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
  body: { version: number; verdict: Verdict; answers?: ReviewAnswers; comment?: string },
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

/**
 * 等 n 个 `?wait=` 请求真的挂上了这个页面的批阅监听，再往下走（并发测试里不要用「setTimeout 一会儿后假定已经挂上」，机器忙时不可靠）。
 * 监听在占到等待名额之后才挂，所以等到 n 个监听也就说明 n 个名额都占上了。
 */
export async function waitForWaiters(t: TestContext, pageId: string, n = 1): Promise<void> {
  const emitter = (t.deps.events as unknown as { emitter: EventEmitter }).emitter;
  const name = `review:${pageId}`;
  const deadline = Date.now() + 5000;
  while (emitter.listenerCount(name) < n) {
    if (Date.now() > deadline) throw new Error(`等了 5 秒，页面 ${pageId} 上挂着的等待请求只有 ${emitter.listenerCount(name)} 个，期望 ${n} 个`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

export { agentRequest, webRequest, makeTestContext };

export const CHECKLIST_SLUG = 'mr-checklist';

/**
 * 一份 9 道单选题的清单（每个 MR 一题：合入、关掉、先放着），用来测按题提交。题目 id 是 mr1…mr9，选项 o1 合入、o2 关掉、o3 先放着。
 * edit 可以改某几题的题干（键是题号 1–9），drop 去掉某几题，用来造「题目变了」「题目被删掉」的下一版。
 */
export function checklistMd(opts: { summary?: string; edit?: Record<number, string>; drop?: number[] } = {}): string {
  const lines = [
    '---',
    'title: 待处理的 MR 清单',
    `summary: ${opts.summary ?? '9 个 MR 等你拍板，每个一题。'}`,
    `slug: ${CHECKLIST_SLUG}`,
    'path: /清单',
    '---',
    '',
    '## 背景',
    '这些 MR 都已经过了 CI，等你决定合入、关掉还是先放着。',
    '',
    '## 需要你决定',
  ];
  for (let i = 1; i <= 9; i++) {
    if (opts.drop?.includes(i)) continue;
    lines.push(
      '```decision',
      `id: mr${i}`,
      `question: ${opts.edit?.[i] ?? `MR !${100 + i} 怎么处理？`}`,
      'type: single',
      'options: [合入, 关掉, 先放着]',
      'recommended: 合入',
      'reason: CI 通过，改动小。',
      '```',
      '',
    );
  }
  lines.push('## 风险', '合入后观察一天。', '');
  return lines.join('\n');
}

/** mr1…mrN（或指定的题号）都选 option（默认 o1 合入）。 */
export function checklistAnswers(nums: number[], option = 'o1'): ReviewAnswers {
  return Object.fromEntries(nums.map((i) => [`mr${i}`, answer([option])]));
}

/** 按题提交：POST /api/web/pages/:id/review/handover。 */
export function handOver(
  t: TestContext,
  auth: WebAuth,
  pageId: string,
  body: { version: number; ids: string[]; answers?: ReviewAnswers; comment?: string },
) {
  return call(webRequest(t, auth, 'POST', `/api/web/pages/${pageId}/review/handover`, { answers: {}, comment: '', ...body }));
}

/** 撤回：POST /api/web/pages/:id/review/reopen。 */
export function reopen(t: TestContext, auth: WebAuth, pageId: string, version: number) {
  return call(webRequest(t, auth, 'POST', `/api/web/pages/${pageId}/review/reopen`, { version }));
}
