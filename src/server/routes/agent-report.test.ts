/**
 * 汇报（type: report）在 Agent API 上的行为：建页面、查状态、取结果（acknowledged）、列表的 type 和筛选，
 * 以及不写 type 的页面（方案）响应逐字不变、内联图片的数据不出现在给 Agent 的结果里。
 */
import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/errors';
import { MARKDOWN_NOTICE } from '../pages/result';
import { preparePublish } from '../pages/publish';
import { pageTypeCacheForTest } from '../pages/page-type';
import { parseBriefing } from '../../shared/briefing';
import {
  EXAMPLE_MD,
  RECOMMENDED_ANSWERS,
  REPORT_MD,
  REPORT_SLUG,
  agentRequest,
  annotate,
  blockIn,
  call,
  publish,
  revised,
  setup,
  submit,
  waitForWaiters,
  webRequest,
  withSlug,
  type Actor,
  type Json,
} from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

const BASE = 'https://briefing.example.com';
const REF = REPORT_SLUG;


/** 只有 front matter 和三节正文的小方案（列表测试用，解析快）。 */
function smallPlan(n: number): string {
  return `---\ntitle: 方案 ${n}\nsummary: 第 ${n} 份方案\nslug: plan-${n}\n---\n\n## 背景\n第 ${n} 份。\n\n## 方案\n照做。\n\n## 需要你决定\n没有。\n`;
}

function smallReport(n: number): string {
  return `---\ntype: report\ntitle: 汇报 ${n}\nsummary: 第 ${n} 份汇报\nslug: report-${n}\n---\n\n## 做了什么\n第 ${n} 件事。\n\n## 结果\n好。\n\n## 下一步\n没有。\n`;
}

const NEXT_CREATE = `这是一份汇报：把 url 发给用户，告诉他看完点「已阅」就行。汇报不用等结果；想知道用户有没有留批注，之后用 GET /api/v1/pages/${REF}/review 取（不带 wait）。`;
const NEXT_STATUS_PENDING = `用户还没看这份汇报（待阅）。汇报不用等：之后再用 GET /api/v1/pages/${REF}/review 取结果。`;
const NEXT_STATUS_REVIEWED = `用户已阅，用 GET /api/v1/pages/${REF}/review 取结果，看有没有批注。`;
const NEXT_REVIEW_PENDING = `用户还没看这份汇报。汇报不用等：先做别的事，之后再用 GET /api/v1/pages/${REF}/review 取（不带 wait）。不要高频轮询。`;
const NEXT_NOTHING = '用户已阅，没有意见，不需要做什么。';

function get(t: TestContext, a: Actor, path: string) {
  return call(agentRequest(t, a.key.secret, 'GET', path));
}

/** 网页上点「已阅」。 */
function ack(t: TestContext, a: Actor, pageId: string, version: number, comment = '') {
  return submit(t, a.auth, pageId, { version, verdict: 'approve', comment });
}

function tick(t: TestContext, ms = 1000): void {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
}

describe('发汇报', () => {
  it('建页面：201，page 带 type: report，decisions 为空，next 说看完点「已阅」、不用等', async () => {
    const { t, alice } = await setup();
    const r = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages', REPORT_MD));
    expect(r.status).toBe(201);
    const id = r.body.page.id as string;
    expect(r.body).toEqual({
      page: { id, slug: REF, title: '汇报页面上线', type: 'report', path: '/汇报', status: 'pending', version: 1, url: `${BASE}/p/${id}` },
      created_folders: ['/汇报'],
      decisions: [],
      warnings: [],
      next: NEXT_CREATE,
    });

    // 同样的内容再发一次：重放，next 按汇报说
    const replay = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages', REPORT_MD));
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ replayed: true, decisions: [], page: { id, type: 'report' } });
    expect(replay.body.next).toBe(
      `内容和已有页面的第 1 版完全相同，没有重复创建。这是一份汇报：把 url 发给用户，告诉他看完点「已阅」就行；汇报不用等结果，之后用 GET /api/v1/pages/${REF}/review 取（不带 wait）。`,
    );

    // dry_run 的 page 也标出类型
    const dry = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages?dry_run=true', withSlug(REPORT_MD, 'other-report')));
    expect(dry.status).toBe(200);
    expect(dry.body.page).toEqual({ title: '汇报页面上线', type: 'report', slug: 'other-report', path: '/汇报', version: 1 });

    // PUT 同样的内容：没有新版本，next 不让挂 wait
    const same = await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, REPORT_MD));
    expect(same.body).toMatchObject({ changed: false, page: { type: 'report', version: 1 } });
    expect(same.body.next).toBe(`内容和第 1 版完全相同，没有产生新版本。汇报不用等结果；用户看完后用 GET /api/v1/pages/${REF}/review 取（不带 wait）。`);

    const status = await get(t, alice, `/api/v1/pages/${REF}`);
    expect(status.body).toEqual({
      page: { id, slug: REF, title: '汇报页面上线', type: 'report', path: '/汇报', status: 'pending', version: 1, url: `${BASE}/p/${id}`, updated_at: t.clock.now.toISOString() },
      review: null,
      next: NEXT_STATUS_PENDING,
    });

    const pending = await get(t, alice, `/api/v1/pages/${REF}/review`);
    expect(pending.body).toEqual({ status: 'pending', version: 1, review: null, waited_seconds: 0, next: NEXT_REVIEW_PENDING });
  });

  it('汇报里放选择题：400 decision_in_report，带题目行号和改成方案的 hint，不建页面', async () => {
    const { t, alice } = await setup();
    const md = REPORT_MD.replace(
      '## 下一步\n',
      '## 下一步\n```decision\nid: go\nquestion: 要不要继续？\ntype: single\noptions: [要, 不要]\n```\n\n',
    );
    const line = md.split('\n').indexOf('```decision') + 1;
    const r = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages', md));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: 'decision_in_report', line, field: 'type' });
    expect(r.body.error.hint).toContain('方案');
    expect(r.body.error.docs).toBe(`${BASE}/agent-guide.md#report`);
    expect((await get(t, alice, '/api/v1/pages')).body.items).toEqual([]);
  });

  it('type 写了不认识的值：照常发布成方案，给警告（field type、行号、hint 写可选值）', async () => {
    const { t, alice } = await setup();
    const r = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages', REPORT_MD.replace('type: report', 'type: summary')));
    expect(r.status).toBe(201);
    expect(r.body.page).not.toHaveProperty('type');
    expect(r.body.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'ignored_field', field: 'type', line: 2 })]));
    expect(r.body.warnings.find((w: { field?: string }) => w.field === 'type').hint).toContain('report');
  });

  it('只读 type 和完整解析的结果对不上时拒绝发布：400 invalid_front_matter', async () => {
    const { t } = await setup();
    // 结束的 --- 前面是单独的 \r：完整解析认得出 type: report，只读 type 的正则认不出。
    // HTTP 入口会先把换行统一成 \n，走不到这里，所以直接调用
    const source = '---\ntype: report\ntitle: a\nsummary: b\r---\n\n## 做了什么\n完成。\n';
    let err: unknown;
    try {
      preparePublish(t.deps, { source, pathOverride: undefined, slugOverride: undefined, requestHash: 'x' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    const e = err as ApiError;
    expect(e.status).toBe(400);
    expect(e.item).toMatchObject({ code: 'invalid_front_matter', field: 'type', line: 2, hint: 'type 单独写一行：type: report' });
  });

  it('类型按 (页面, 版本) 缓存：发布时放进缓存，缓存清空后从原文重新算', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret, REPORT_MD);
    expect(pageTypeCacheForTest.has(t.deps.db, page.id, 1)).toBe(true);
    pageTypeCacheForTest.clear(t.deps.db);
    const status = await get(t, alice, `/api/v1/pages/${REF}`);
    expect(status.body.page.type).toBe('report');
    expect(pageTypeCacheForTest.has(t.deps.db, page.id, 1)).toBe(true);
  });
});

describe('取汇报的结果', () => {
  it('已阅、没有批注和总评：acknowledged，decisions 为空，next「不需要做什么」，markdown 没有「决定」一节', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret, REPORT_MD);
    const id = created.page.id as string;
    expect((await ack(t, alice, id, 1)).status).toBe(200);

    const status = await get(t, alice, `/api/v1/pages/${REF}`);
    expect(status.body.page).toMatchObject({ type: 'report', status: 'reviewed' });
    expect(status.body.review).toEqual({
      version: 1,
      state: 'submitted',
      verdict: 'acknowledged',
      submitted_at: t.clock.now.toISOString(),
      collected_at: null,
    });
    expect(status.body.next).toBe(NEXT_STATUS_REVIEWED);

    const peek = await get(t, alice, `/api/v1/pages/${REF}/review?peek=true`);
    expect(peek.body.status).toBe('reviewed');
    expect(peek.body.review).toMatchObject({ verdict: 'acknowledged', decisions: [], annotations: [], comment: '', collected_at: null });

    tick(t);
    const taken = await get(t, alice, `/api/v1/pages/${REF}/review`);
    expect(taken.body).toEqual({
      status: 'collected',
      version: 1,
      review: {
        id: expect.stringMatching(/^rv_/),
        verdict: 'acknowledged',
        submitted_at: expect.any(String),
        collected_at: t.clock.now.toISOString(),
        comment: '',
        decisions: [],
        annotations: [],
      },
      markdown: `# 汇报已阅（第 1 版）\n${MARKDOWN_NOTICE}\n\n## 批注\n没有批注。\n\n## 总评\n没有总评。\n\n## 下一步\n${NEXT_NOTHING}\n`,
      next: NEXT_NOTHING,
    });

    const after = await get(t, alice, `/api/v1/pages/${REF}`);
    expect(after.body.page.status).toBe('collected');
    expect(after.body.review.verdict).toBe('acknowledged');
    expect(after.body.next).toBe(`批阅结果已经取走。需要修改时用 PUT /api/v1/pages/${REF} 发布新版本。`);

    // 网页接口照旧是 approve（旧前端认得）
    const detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${id}`));
    expect(detail.body.review.verdict).toBe('approve');
    expect(detail.body.page.type).toBe('report');
  });

  it('有批注和总评：next 先说留下了什么，再按类型逐句说怎么处理；markdown 列出批注和总评', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret, REPORT_MD);
    const id = created.page.id as string;
    const result = blockIn(REPORT_MD, '结果');
    const next = blockIn(REPORT_MD, '下一步');
    // 同一块里按写的先后排：每条之间拨一下时钟
    const notes = [
      { block: result, body: '3 KB 是压缩后的吗？', kind: 'question', quote: '3 KB' },
      { block: next, body: '旧入口先别关', kind: 'change_request' },
      { block: next, body: '一周够吗', kind: 'question' },
      { block: result, body: '不错', kind: 'comment' },
    ] as const;
    for (const note of notes) {
      tick(t);
      expect((await annotate(t, alice.auth, id, { version: 1, ...note })).status).toBe(201);
    }
    await ack(t, alice, id, 1, '整体可以，\n旧入口的事再商量。');

    const r = await get(t, alice, `/api/v1/pages/${REF}/review`);
    expect(r.body.status).toBe('collected');
    expect(r.body.review.verdict).toBe('acknowledged');
    expect(r.body.review.decisions).toEqual([]);
    expect(r.body.review.comment).toBe('整体可以，\n旧入口的事再商量。');
    expect(r.body.review.annotations.map((a: Json) => [a.kind, a.block, a.quote, a.from_version])).toEqual([
      ['question', result, '3 KB', 1],
      ['comment', result, null, 1],
      ['change_request', next, null, 1],
      ['question', next, null, 1],
    ]);
    const expectedNext =
      '用户已阅，留下了 4 条批注（1 条要求修改、2 条疑问、1 条评论）和总评。' +
      `要求修改：按批注改；改完需要用户再看时，用 PUT /api/v1/pages/${REF} 发布第 2 版，并在 front matter 的 replies 里逐条回复（annotation 写批注 id）。` +
      '疑问：回答用户，可以在新版本的 replies 里回复，也可以直接在对话里回答。' +
      '评论：知悉即可，需要回应时在新版本的 replies 里回复。' +
      '总评：读一下，按里面说的处理。';
    expect(r.body.next).toBe(expectedNext);
    const md = r.body.markdown as string;
    expect(md.startsWith(`# 汇报已阅（第 1 版）\n${MARKDOWN_NOTICE}\n\n## 批注\n1. [疑问] `)).toBe(true);
    expect(md).not.toContain('## 决定');
    expect(md).not.toContain('选择题');
    expect(md).toContain(`（「结果」一节，块 ${result}，原文「3 KB」）\n   > 3 KB 是压缩后的吗？`);
    expect(md).toContain('[要求修改]');
    expect(md).toContain('## 总评\n> 整体可以，\n> 旧入口的事再商量。\n');
    expect(md.endsWith(`## 下一步\n${expectedNext}\n`)).toBe(true);
  });

  it('只列出现的部分：只有评论；只有总评', async () => {
    const { t, alice } = await setup();
    const a = await publish(t, alice.key.secret, REPORT_MD);
    await annotate(t, alice.auth, a.page.id, { version: 1, block: blockIn(REPORT_MD, '结果'), body: '好', kind: 'comment' });
    await ack(t, alice, a.page.id, 1);
    expect((await get(t, alice, `/api/v1/pages/${REF}/review`)).body.next).toBe(
      '用户已阅，留下了 1 条批注（1 条评论）。评论：知悉即可，需要回应时在新版本的 replies 里回复。',
    );

    const b = await publish(t, alice.key.secret, withSlug(REPORT_MD, 'only-comment'));
    await ack(t, alice, b.page.id, 1, '知道了');
    expect((await get(t, alice, '/api/v1/pages/only-comment/review')).body.next).toBe('用户已阅，留下了总评。总评：读一下，按里面说的处理。');

    // 总评只有空白算没有
    const c = await publish(t, alice.key.secret, withSlug(REPORT_MD, 'blank-comment'));
    await ack(t, alice, c.page.id, 1, '  \n ');
    expect((await get(t, alice, '/api/v1/pages/blank-comment/review')).body.next).toBe(NEXT_NOTHING);
  });

  it('wait 挂着时点「已阅」：立即返回 acknowledged', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret, REPORT_MD);
    const started = Date.now();
    const waiting = get(t, alice, `/api/v1/pages/${REF}/review?wait=50`);
    await waitForWaiters(t, created.page.id);
    await ack(t, alice, created.page.id, 1);
    const r = await waiting;
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r.body).toMatchObject({ status: 'collected', version: 1, review: { verdict: 'acknowledged', decisions: [] }, next: NEXT_NOTHING });
  });

  it('撤回（reopen）后再取：pending，状态回到待阅', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret, REPORT_MD);
    const id = created.page.id as string;
    await ack(t, alice, id, 1);
    expect((await get(t, alice, `/api/v1/pages/${REF}/review?peek=true`)).body.review.verdict).toBe('acknowledged');

    const reopened = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${id}/review/reopen`, { version: 1 }));
    expect(reopened.status).toBe(200);
    expect(reopened.body.page).toMatchObject({ status: 'pending', type: 'report' });

    const r = await get(t, alice, `/api/v1/pages/${REF}/review`);
    expect(r.body).toEqual({ status: 'pending', version: 1, review: null, waited_seconds: 0, next: NEXT_REVIEW_PENDING });
    const status = await get(t, alice, `/api/v1/pages/${REF}`);
    expect(status.body.review).toMatchObject({ state: 'draft', verdict: null });
    expect(status.body.next).toBe(NEXT_STATUS_PENDING);
  });

  it('发新版本：回到待阅、next 不让挂 wait；没随「已阅」交过的批注照旧带到新版本', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret, REPORT_MD);
    const id = created.page.id as string;
    await annotate(t, alice.auth, id, { version: 1, block: blockIn(REPORT_MD, '结果'), body: '数字再核对一下', kind: 'change_request', quote: '全部测试通过' });

    tick(t);
    const v2 = await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, revised(REPORT_MD, 'v2')));
    expect(v2.status).toBe(200);
    expect(v2.body).toMatchObject({ changed: true, page: { type: 'report', status: 'pending', version: 2 }, annotations_carried: { open: 1 } });
    expect(v2.body.next).toBe(`已发布第 2 版，状态回到待阅。把 url 发给用户请他再看一眼；汇报不用等结果，之后用 GET /api/v1/pages/${REF}/review 取（不带 wait）。`);

    const detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${id}`));
    expect(detail.body.annotations).toMatchObject([{ version: 2, fromVersion: 1, placement: 'quote', submitted: false }]);

    await ack(t, alice, id, 2);
    const r = await get(t, alice, `/api/v1/pages/${REF}/review?peek=true`);
    expect(r.body.review.verdict).toBe('acknowledged');
    expect(r.body.review.annotations).toMatchObject([{ kind: 'change_request', quote: '全部测试通过', from_version: 1 }]);
    expect(r.body.markdown).toContain('写在第 1 版');
    expect(r.body.next).toContain('留下了 1 条批注（1 条要求修改）');
    expect(r.body.next).toContain(`发布第 3 版`);

    // 第 2 版已阅、还没取走就发第 3 版：后缀照旧提示去取，取到的是第 2 版的已阅，带上「不是最新」的注意
    tick(t);
    const v3 = await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, revised(REPORT_MD, 'v3')));
    expect(v3.body.uncollected_review).toEqual({ version: 2, verdict: 'acknowledged', submitted_at: expect.any(String) });
    expect(v3.body.next).toBe(
      `已发布第 3 版，状态回到待阅。把 url 发给用户请他再看一眼；汇报不用等结果，之后用 GET /api/v1/pages/${REF}/review 取（不带 wait）。` +
        `第 2 版还有没取走的批阅结果，可以用 GET /api/v1/pages/${REF}/review?version=2 取。`,
    );
    const old = await get(t, alice, `/api/v1/pages/${REF}/review?version=2`);
    expect(old.body).toMatchObject({ status: 'collected', version: 2, review: { verdict: 'acknowledged' } });
    expect(old.body.next).toContain('（注意：这是第 2 版的结果，页面现在已经是第 3 版。）');
    expect((await get(t, alice, `/api/v1/pages/${REF}/review`)).body).toMatchObject({ status: 'pending', version: 3, next: NEXT_REVIEW_PENDING });
  });

  it('归档的汇报：archived 的 next 按汇报说；归档前已阅、还没取走的照样能取', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret, REPORT_MD);
    const id = created.page.id as string;
    await call(agentRequest(t, alice.key.secret, 'POST', `/api/v1/pages/${REF}/archive`));

    const r = await get(t, alice, `/api/v1/pages/${REF}/review`);
    expect(r.body).toEqual({ status: 'archived', version: 1, review: null, waited_seconds: 0, archived_at: t.clock.now.toISOString(), next: expect.any(String) });
    for (const s of ['不要再等', '不要再轮询', '先问用户', `PUT /api/v1/pages/${REF}`, '自动取消归档', '「已阅」']) expect(r.body.next).toContain(s);
    expect(r.body.next).not.toContain('批阅');

    const status = await get(t, alice, `/api/v1/pages/${REF}`);
    expect(status.body.page).toMatchObject({ type: 'report', status: 'archived' });
    expect(status.body.next).toBe('页面已归档。用户可以在网站上恢复；你也可以用 PUT 发布新版本，发布后会自动取消归档。');

    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${id}/restore`);
    await ack(t, alice, id, 1);
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${id}/archive`);
    const archivedReviewed = await get(t, alice, `/api/v1/pages/${REF}`);
    expect(archivedReviewed.body.next).toBe(`页面已归档，但用户归档前点的「已阅」还没取走，用 GET /api/v1/pages/${REF}/review 取结果，看有没有批注。`);
    const taken = await get(t, alice, `/api/v1/pages/${REF}/review?wait=50`);
    expect(taken.body).toMatchObject({ status: 'collected', review: { verdict: 'acknowledged' }, next: NEXT_NOTHING });
  });
});

describe('同一页面不同版本的类型', () => {
  it('v1 方案、v2 汇报、v3 方案：每一版的结论按那一版的类型', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret, EXAMPLE_MD);
    const id = created.page.id as string;
    expect(created.page).not.toHaveProperty('type');
    await annotate(t, alice.auth, id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: '先做完再汇报', kind: 'change_request' });
    await submit(t, alice.auth, id, { version: 1, verdict: 'revise', answers: RECOMMENDED_ANSWERS, comment: '做完发汇报' });

    // v2 改成汇报（slug 沿用）
    tick(t);
    const reportV2 = withSlug(REPORT_MD, 'db-daily-backup');
    const v2 = await call(agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/db-daily-backup', reportV2));
    expect(v2.body.page).toMatchObject({ type: 'report', version: 2, status: 'pending' });
    expect(v2.body.next).toContain('状态回到待阅');
    expect(v2.body.next).toContain('第 1 版还有没取走的批阅结果');

    // 第 1 版（方案）的结果：照旧是 revise、有「决定」，并提示不是最新
    const v1 = await get(t, alice, '/api/v1/pages/db-daily-backup/review?version=1&peek=true');
    expect(v1.body.review.verdict).toBe('revise');
    expect(v1.body.review.decisions).toHaveLength(4);
    expect(v1.body.markdown).toMatch(/^# 批阅结果：要求修改（第 1 版）\n/);
    expect(v1.body.markdown).toContain('## 决定');
    expect(v1.body.next).toMatch(/^用户要求修改：/);
    expect(v1.body.next).toContain('（注意：这是第 1 版的结果，页面现在已经是第 2 版。）');

    await ack(t, alice, id, 2);
    const v2Result = await get(t, alice, '/api/v1/pages/db-daily-backup/review');
    expect(v2Result.body.review).toMatchObject({ verdict: 'acknowledged', decisions: [] });
    expect(v2Result.body.markdown).toMatch(/^# 汇报已阅（第 2 版）\n/);

    // v3 又是方案：page 没有 type，第 2 版的结论仍是 acknowledged
    tick(t);
    const v3 = await call(agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/db-daily-backup', revised(EXAMPLE_MD, 'v3')));
    expect(v3.body.page).not.toHaveProperty('type');
    expect(v3.body.next).toMatch(/^已发布第 3 版，状态回到待批阅。/);
    const status = await get(t, alice, '/api/v1/pages/db-daily-backup');
    expect(status.body.page).not.toHaveProperty('type');
    expect(status.body.review).toBeNull();
    expect((await get(t, alice, '/api/v1/pages/db-daily-backup/review?version=2')).body.review.verdict).toBe('acknowledged');
    const list = await get(t, alice, '/api/v1/pages');
    expect(list.body.items[0]).not.toHaveProperty('type');
  });

  it('请求旧版本、还没有结果：按这一版和最新版本各自的类型说', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret, REPORT_MD);
    tick(t);
    await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, withSlug(EXAMPLE_MD, REF)));
    // 第 1 版是汇报、最新是方案
    expect((await get(t, alice, `/api/v1/pages/${REF}/review?version=1`)).body).toMatchObject({
      status: 'pending',
      current_version: 2,
      next: `第 1 版已经不是最新版本（现在是第 2 版），这一版不会再有结果。改用 GET /api/v1/pages/${REF}/review?wait=50 等最新版本。`,
    });
    // 第 2 版是方案、最新是汇报
    tick(t);
    await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, revised(REPORT_MD, 'v3')));
    expect((await get(t, alice, `/api/v1/pages/${REF}/review?version=2&wait=5`)).body).toMatchObject({
      status: 'pending',
      current_version: 3,
      next: `第 2 版已经不是最新版本（现在是第 3 版），用户只能批阅最新版本，这一版不会再有新的结果。最新版本是汇报，不用等：之后用 GET /api/v1/pages/${REF}/review 取（不带 wait）。`,
    });
    expect(created.page.type).toBe('report');
  });
});

describe('GET /api/v1/pages：type 字段和 ?type= 筛选', () => {
  it('列表项只在汇报时带 type；?type= 筛选后再按 limit 截断，next_cursor 指向最后一条返回的', async () => {
    const { t, alice } = await setup();
    // 从旧到新：plan-0、report-1、plan-2、report-3、plan-4、report-5、report-6
    const kinds = ['plan', 'report', 'plan', 'report', 'plan', 'report', 'report'] as const;
    const ids: string[] = [];
    for (const [i, kind] of kinds.entries()) {
      tick(t);
      ids.push((await publish(t, alice.key.secret, kind === 'plan' ? smallPlan(i) : smallReport(i))).page.id);
    }
    const all = await get(t, alice, '/api/v1/pages');
    expect(all.body.items.map((x: Json) => x.id)).toEqual([...ids].reverse());
    for (const item of all.body.items) {
      const kind = kinds[ids.indexOf(item.id)];
      if (kind === 'report') expect(item.type).toBe('report');
      else expect(item).not.toHaveProperty('type');
    }
    expect(Object.keys(all.body.items[0])).toEqual(['id', 'slug', 'title', 'type', 'path', 'status', 'version', 'updated_at', 'url']);

    const pages = async (query: string) => {
      const out: string[][] = [];
      let cursor: string | null = null;
      do {
        const r = await get(t, alice, `/api/v1/pages?${query}${cursor ? `&cursor=${cursor}` : ''}`);
        expect(r.status).toBe(200);
        out.push(r.body.items.map((x: Json) => x.slug));
        cursor = r.body.next_cursor;
        if (cursor) expect(r.body.next).toContain('还有更多');
      } while (cursor && out.length < 10);
      return out;
    };
    expect(await pages('type=report&limit=2')).toEqual([
      ['report-6', 'report-5'],
      ['report-3', 'report-1'],
    ]);
    expect(await pages('type=report&limit=3')).toEqual([['report-6', 'report-5', 'report-3'], ['report-1']]);
    expect(await pages('type=plan&limit=1')).toEqual([['plan-4'], ['plan-2'], ['plan-0']]);
    expect(await pages('type=plan')).toEqual([['plan-4', 'plan-2', 'plan-0']]);
    expect(await pages('type=all&limit=4')).toEqual([
      ['report-6', 'report-5', 'plan-4', 'report-3'],
      ['plan-2', 'report-1', 'plan-0'],
    ]);

    // 缓存清空后（例如服务重启）结果一样
    pageTypeCacheForTest.clear(t.deps.db);
    expect(await pages('type=report&limit=2')).toEqual([
      ['report-6', 'report-5'],
      ['report-3', 'report-1'],
    ]);

    // 和 status 一起用
    await ack(t, alice, ids[5]!, 1);
    expect(await pages('type=report&status=reviewed')).toEqual([['report-5']]);
    expect(await pages('type=plan&status=reviewed')).toEqual([[]]);
    expect((await get(t, alice, '/api/v1/pages?type=plan&status=reviewed')).body.next).toBe('没有符合条件的页面。用 POST /api/v1/pages 新建。');

    const bad = await get(t, alice, '/api/v1/pages?type=summary');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({
      code: 'invalid_request',
      field: 'type',
      hint: 'type 只能是 report 或 plan；不传为全部',
      docs: `${BASE}/agent-guide.md#list`,
    });
  });

  it('符合类型的页面之间隔着一大批不符合的：分批往后读，翻页不漏不重', async () => {
    const { t, alice } = await setup();
    tick(t, 2000);
    await publish(t, alice.key.secret, smallReport(0));
    // 写操作限速每分钟 60 次：每次往后拨 2 秒
    for (let i = 1; i <= 130; i++) {
      tick(t, 2000);
      await publish(t, alice.key.secret, smallPlan(i));
    }
    tick(t, 2000);
    await publish(t, alice.key.secret, smallReport(131));

    const first = await get(t, alice, '/api/v1/pages?type=report&limit=1');
    expect(first.body.items.map((x: Json) => x.slug)).toEqual(['report-131']);
    expect(first.body.next_cursor).toBeTruthy();
    const second = await get(t, alice, `/api/v1/pages?type=report&limit=1&cursor=${first.body.next_cursor}`);
    expect(second.body.items.map((x: Json) => x.slug)).toEqual(['report-0']);
    expect(second.body.next_cursor).toBeNull();
    expect((await get(t, alice, '/api/v1/pages?type=report')).body.items.map((x: Json) => x.slug)).toEqual(['report-131', 'report-0']);

    const plans = await get(t, alice, '/api/v1/pages?type=plan&limit=200');
    expect(plans.body.items).toHaveLength(130);
    expect(plans.body.next_cursor).toBeNull();
  }, 30_000);
});

describe('不写 type 的页面（方案）：响应逐字不变', () => {
  it('建页面、查状态、列表、取结果：没有 type 字段，next 文字和以前一样', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret, EXAMPLE_MD);
    const id = created.page.id as string;
    const page = {
      id,
      slug: 'db-daily-backup',
      title: '数据库每日备份方案',
      path: '/基础设施/备份',
      status: 'pending',
      version: 1,
      url: `${BASE}/p/${id}`,
    };
    expect(created).toEqual({
      page,
      created_folders: ['/基础设施', '/基础设施/备份'],
      decisions: [
        { id: 'storage', type: 'single', options: ['s3', 'nas', 'disk'], recommended: ['s3'] },
        { id: 'retention', type: 'single', options: ['o1', 'o2', 'o3'], recommended: ['o2'] },
        { id: 'notify', type: 'multi', options: ['o1', 'o2', 'o3'], recommended: ['o1'] },
        { id: 'extra', type: 'text', options: [], recommended: [] },
      ],
      warnings: [],
      next: '把 url 发给用户请他批阅；之后用 GET /api/v1/pages/db-daily-backup/review?wait=50 取结果。',
    });
    expect((await get(t, alice, '/api/v1/pages/db-daily-backup')).body).toEqual({
      page: { ...page, updated_at: t.clock.now.toISOString() },
      review: null,
      next: '用户还没开始批阅。把 url 发给用户；之后用 GET /api/v1/pages/db-daily-backup/review?wait=50 等结果。',
    });
    expect((await get(t, alice, '/api/v1/pages')).body).toEqual({
      items: [{ id, slug: 'db-daily-backup', title: '数据库每日备份方案', path: '/基础设施/备份', status: 'pending', version: 1, updated_at: t.clock.now.toISOString(), url: `${BASE}/p/${id}` }],
      next_cursor: null,
      next: '用 GET /api/v1/pages/db-daily-backup 查看某个页面的状态，用 GET /api/v1/pages/db-daily-backup/review 取批阅结果。',
    });
    expect((await get(t, alice, '/api/v1/pages/db-daily-backup/review')).body).toEqual({
      status: 'pending',
      version: 1,
      review: null,
      waited_seconds: 0,
      next: '用户还没提交。可以再调用一次 GET /api/v1/pages/db-daily-backup/review?wait=50 继续等（wait 最多 50），或者先做别的事，等用户说批完了再来取。不要高频轮询。',
    });

    await submit(t, alice.auth, id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    expect((await get(t, alice, '/api/v1/pages/db-daily-backup')).body).toEqual({
      page: { ...page, status: 'reviewed', updated_at: t.clock.now.toISOString() },
      review: { version: 1, state: 'submitted', verdict: 'approve', submitted_at: t.clock.now.toISOString(), collected_at: null },
      next: '用户已提交批阅，用 GET /api/v1/pages/db-daily-backup/review 取结果。',
    });
    const approveNext = '用户同意了方案：按方案和 decisions 里的选择开始执行；没作答的题按推荐或你的判断处理，并在汇报里说明。';
    const skipped = { answer: null, answer_labels: null, other: null, text: null, note: null, followed_recommendation: null, skipped: true };
    expect((await get(t, alice, '/api/v1/pages/db-daily-backup/review')).body).toEqual({
      status: 'collected',
      version: 1,
      review: {
        id: expect.stringMatching(/^rv_/),
        verdict: 'approve',
        submitted_at: t.clock.now.toISOString(),
        collected_at: t.clock.now.toISOString(),
        comment: '',
        decisions: [
          { id: 'storage', question: '备份存到哪里？', type: 'single', answer: ['s3'], answer_labels: ['对象存储（S3 兼容）'], other: null, text: null, note: null, recommended: ['s3'], followed_recommendation: true, skipped: false },
          { id: 'retention', question: '备份保留多久？', type: 'single', answer: ['o2'], answer_labels: ['30 天'], other: null, text: null, note: null, recommended: ['o2'], followed_recommendation: true, skipped: false },
          { id: 'notify', question: '备份失败时怎么通知你？', type: 'multi', recommended: ['o1'], ...skipped },
          { id: 'extra', question: '还有其他要一起备份的文件吗？', type: 'text', recommended: [], ...skipped },
        ],
        annotations: [],
      },
      markdown:
        `# 批阅结果：同意（第 1 版）\n${MARKDOWN_NOTICE}\n\n## 决定\n` +
        '1. storage 备份存到哪里？→ 对象存储（S3 兼容）［采纳推荐］\n' +
        '2. retention 备份保留多久？→ 30 天［采纳推荐］\n' +
        '3. notify 备份失败时怎么通知你？→ 未作答（推荐：发邮件）\n' +
        '4. extra 还有其他要一起备份的文件吗？→ 未作答\n\n' +
        `## 批注\n没有批注。\n\n## 总评\n没有总评。\n\n## 下一步\n${approveNext}\n`,
      next: approveNext,
    });
  });
});

describe('带内联图片的页面', () => {
  // 1×1 的 PNG
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const IMAGE_MD = REPORT_MD.replace('## 结果\n', `## 结果\n改完的界面如下。\n\n![改完的界面](data:image/png;base64,${PNG})\n\n`);

  function expectNoImageData(label: string, value: unknown): void {
    const text = JSON.stringify(value);
    expect(text, label).not.toContain('data:image');
    expect(text, label).not.toContain('base64');
    expect(text, label).not.toContain(PNG.slice(0, 24));
  }

  it('取结果的 markdown、批注引用、列表、状态里都没有图片数据；/source 原样返回', async () => {
    const { t, alice } = await setup();
    const created = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages', IMAGE_MD));
    expect(created.status).toBe(201);
    expectNoImageData('建页面', created.body);
    const id = created.body.page.id as string;

    const detail = (await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${id}`))).body;
    expect(detail.version.source).toBe(IMAGE_MD);
    const textBlock = blockIn(IMAGE_MD, '结果');
    const imageBlock = parseBriefing(IMAGE_MD).blocks.find(
      (b) => b.node.type === 'paragraph' && b.node.children.some((c) => c.type === 'image'),
    )!.id;
    // 网页选字批注时图片说明不进引用（NO_QUOTE），这里按网页的样子只引用文字；图片所在段落用整段批注
    expect((await annotate(t, alice.auth, id, { version: 1, block: textBlock, body: '截图太小', kind: 'comment', quote: '改完的界面如下' })).status).toBe(201);
    tick(t);
    expect((await annotate(t, alice.auth, id, { version: 1, block: imageBlock, body: '换一张深色模式的', kind: 'change_request' })).status).toBe(201);

    // 第 2 版：批注没随「已阅」交过，带到第 2 版（按文字和图片说明重新定位）
    tick(t);
    const v2 = await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, revised(IMAGE_MD, 'v2')));
    expectNoImageData('发新版本', v2.body);
    expectNoImageData('状态（待阅）', (await get(t, alice, `/api/v1/pages/${REF}`)).body);
    expectNoImageData('取结果（待阅）', (await get(t, alice, `/api/v1/pages/${REF}/review`)).body);
    await ack(t, alice, id, 2, '图片挺清楚');

    const status = await get(t, alice, `/api/v1/pages/${REF}`);
    expectNoImageData('状态', status.body);
    const result = await get(t, alice, `/api/v1/pages/${REF}/review`);
    expect(result.body.review.annotations).toHaveLength(2);
    expect(result.body.review.annotations.map((a: Json) => a.quote)).toContain('改完的界面如下');
    expectNoImageData('取结果', result.body);
    expect(result.body.markdown).toContain('写在第 1 版');
    expectNoImageData('列表', (await get(t, alice, '/api/v1/pages')).body);
    expectNoImageData('按类型的列表', (await get(t, alice, '/api/v1/pages?type=report')).body);
    expectNoImageData('网页列表', (await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages`))).body);

    // 原文原样返回，带图片
    for (const [query, md] of [
      ['', revised(IMAGE_MD, 'v2')],
      ['?version=1', IMAGE_MD],
    ] as const) {
      const source = await agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${REF}/source${query}`);
      expect(source.status).toBe(200);
      expect(await source.text()).toBe(md);
    }
  });
});

describe('上线前旧程序存下的方案，front matter 恰好写了 type: report', () => {
  it('没有选择题、用户当时给了「否决」：结论照旧是 reject，next 和摘要按方案写', async () => {
    const { t, alice } = await setup();
    const p = await publish(t, alice.key.secret, smallPlan(1));
    expect((await submit(t, alice.auth, p.page.id, { version: 1, verdict: 'reject', comment: '不做了' })).status).toBe(200);
    // 旧程序把 type 当成不认识的字段：模拟库里那一版写了 type: report
    t.deps.db.run("UPDATE page_versions SET source_md = replace(source_md, 'title:', 'type: report\ntitle:') WHERE page_id = ?", p.page.id);
    pageTypeCacheForTest.clear(t.deps.db);
    const r = await get(t, alice, '/api/v1/pages/plan-1/review?peek=true');
    expect(r.body.review.verdict).toBe('reject');
    expect(r.body.markdown).toContain('# 批阅结果：否决');
    expect(r.body.next).toContain('用户否决了方案');
    expect((await get(t, alice, '/api/v1/pages/plan-1')).body.review.verdict).toBe('reject');
  });
});
