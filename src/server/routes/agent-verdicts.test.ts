/**
 * 「不归我管，别跟了」（not_mine）和「先放着」（on_hold）：网页上提交、库里怎么存、Agent 取到什么、撤回，
 * 以及回滚兼容（库里的行在旧程序眼里是 reject）和缓存的旧前端（网页接口的 verdict 照旧是三种之一）。
 */
import { describe, expect, it } from 'vitest';
import type { ReviewRow } from '../auth/rows';
import { MARKDOWN_NOTICE } from '../pages/result';
import { reviewVerdict, VERDICT_KEY } from '../pages/verdict';
import {
  EXAMPLE_MD,
  REPORT_MD,
  agentRequest,
  answer,
  call,
  publish,
  revised,
  setup,
  submit,
  webRequest,
  type Actor,
} from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

const REF = 'db-daily-backup';

function reviewRow(t: TestContext, pageId: string, version = 1): ReviewRow {
  return t.deps.db.get<ReviewRow>('SELECT * FROM reviews WHERE page_id = ? AND version = ?', pageId, version)!;
}

function collect(t: TestContext, a: Actor, query = '') {
  return call(agentRequest(t, a.key.secret, 'GET', `/api/v1/pages/${REF}/review${query}`));
}

describe('提交「不归我管，别跟了」「先放着」', () => {
  it('不用作答、不用总评和批注；库里 verdict 列存 reject，answers 里记真实结论；网页接口 verdict 给 reject、exactVerdict 给真实结论', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    const pageId = created.page.id;
    const r = await submit(t, alice.auth, pageId, { version: 1, verdict: 'not_mine' });
    expect(r.status).toBe(200);
    expect(r.body.review).toMatchObject({ state: 'submitted', verdict: 'reject', exactVerdict: 'not_mine', answers: {} });
    expect(r.body.page.status).toBe('reviewed');

    const row = reviewRow(t, pageId);
    expect(row.verdict).toBe('reject');
    expect(JSON.parse(row.answers)).toEqual({ [VERDICT_KEY]: 'not_mine' });
    expect(reviewVerdict(row)).toBe('not_mine');

    // 详情里的 review 一样
    const d = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(d.body.review).toMatchObject({ verdict: 'reject', exactVerdict: 'not_mine', answers: {} });
  });

  it('答了一半的题照草稿的规则检查、原样带给 Agent；答案里不能自己带记结论的保留键', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret)).page.id;
    const bad = await submit(t, alice.auth, pageId, { version: 1, verdict: 'on_hold', answers: { [VERDICT_KEY]: answer([]) } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_answers');
    const badDraft = await call(
      webRequest(t, alice.auth, 'PUT', `/api/web/pages/${pageId}/review/draft`, { version: 1, answers: { [VERDICT_KEY]: answer([]) }, comment: '' }),
    );
    expect(badDraft.status).toBe(400);

    const r = await submit(t, alice.auth, pageId, { version: 1, verdict: 'on_hold', answers: { storage: answer(['nas']) }, comment: '等张三那边定了再说' });
    expect(r.status).toBe(200);
    expect(r.body.review.answers).toEqual({ storage: answer(['nas']) });

    const got = await collect(t, alice);
    expect(got.status).toBe(200);
    expect(got.body.review.verdict).toBe('on_hold');
    expect(got.body.review.comment).toBe('等张三那边定了再说');
    const storage = got.body.review.decisions.find((x: { id: string }) => x.id === 'storage');
    expect(storage).toMatchObject({ answer: ['nas'], skipped: false, followed_recommendation: false });
    expect(got.body.review.decisions.filter((x: { skipped: boolean }) => x.skipped)).toHaveLength(3);
  });

  it('Agent 取到 not_mine：next 说停止跟进、记进「不做」清单、归档；摘要的标题和「决定」一节说明没有逐题拍板', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret)).page.id;
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'not_mine', comment: '这是运维组的事' });

    const peek = await collect(t, alice, '?peek=true');
    expect(peek.body.status).toBe('reviewed');
    const got = await collect(t, alice);
    expect(got.body.status).toBe('collected');
    expect(got.body.review).toMatchObject({ verdict: 'not_mine', comment: '这是运维组的事', annotations: [] });
    const next =
      '用户表示这件事不归他管，别再跟了：停止跟进，不要再为它发新版本或新页面，把它记进你自己的「不做」清单；' +
      `然后用 POST /api/v1/pages/${REF}/archive 归档这个页面。comment 里有说明（例如该交给谁）就照说明办。`;
    expect(got.body.next).toBe(next);
    const md: string = got.body.markdown;
    expect(md.startsWith(`# 批阅结果：不归我管，别跟了（第 1 版）\n${MARKDOWN_NOTICE}\n\n## 决定\n用户选了「不归我管，别跟了」，没有逐题拍板：下面答了的题只供参考，不要照着执行。\n1. storage`)).toBe(true);
    expect(md).toContain('## 总评\n> 这是运维组的事');
    expect(md.endsWith(`## 下一步\n${next}\n`)).toBe(true);

    // 查状态、按说明归档
    const status = await call(agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${REF}`));
    expect(status.body.review).toMatchObject({ state: 'submitted', verdict: 'not_mine' });
    expect(status.body.next).toBe('用户说过这件事不归他管、别再跟了（结论 not_mine）：不要再为它发新版本或新页面。');
    const archived = await call(agentRequest(t, alice.key.secret, 'POST', `/api/v1/pages/${REF}/archive`));
    expect(archived.status).toBe(200);
    // 归档后再查状态，仍然提醒别再发新版本（不是「你也可以发新版本」）
    const after = await call(agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${REF}`));
    expect(after.body.page.status).toBe('archived');
    expect(after.body.next).toBe('用户说过这件事不归他管、别再跟了（结论 not_mine）：不要再为它发新版本或新页面。');
    // 归档后结果照样能再读
    expect((await collect(t, alice)).body.review.verdict).toBe('not_mine');
  });

  it('Agent 取到 on_hold：next 说现在不做、不催，等用户或实质变化再发新版本', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret)).page.id;
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'on_hold' });
    const got = await collect(t, alice);
    expect(got.body.review.verdict).toBe('on_hold');
    expect(got.body.next).toBe(
      '用户让这件事先放着：现在不要做，也不要催用户；等用户自己回来说，或者事情有了实质变化，' +
        `再用 PUT /api/v1/pages/${REF} 发布新版本。comment 里写了要等什么，就按它等。`,
    );
    expect(got.body.markdown).toContain('# 批阅结果：先放着（第 1 版）');
    expect(got.body.markdown).toContain('## 总评\n没有总评。');
    const status = await call(agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${REF}`));
    expect(status.body.next).toBe(`用户让这件事先放着（结论 on_hold）：不要催；等用户自己回来说，或者事情有了实质变化，再用 PUT /api/v1/pages/${REF} 发布新版本。`);
  });

  it('发新版本时 uncollected_review 给真实结论；结果的结构和原来三种一样（字段不增不减）', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret)).page.id;
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'on_hold' });
    const v2 = await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, revised(EXAMPLE_MD, 'v2')));
    expect(v2.status).toBe(200);
    expect(v2.body.uncollected_review).toEqual({ version: 1, verdict: 'on_hold', submitted_at: expect.any(String) });
    const old = await collect(t, alice, '?version=1');
    expect(Object.keys(old.body).sort()).toEqual(['markdown', 'next', 'review', 'status', 'version']);
    expect(Object.keys(old.body.review).sort()).toEqual(['annotations', 'collected_at', 'comment', 'decisions', 'id', 'submitted_at', 'verdict']);
    expect(old.body.next).toContain('（注意：这是第 1 版的结果，页面现在已经是第 2 版。）');
  });

  it('撤回：记的结论跟着去掉，回到待批阅；再提交别的结论照常', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret)).page.id;
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'not_mine', answers: { storage: answer(['s3']) } });
    const re = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${pageId}/review/reopen`, { version: 1 }));
    expect(re.status).toBe(200);
    expect(re.body.review).toMatchObject({ state: 'draft', verdict: null, answers: { storage: answer(['s3']) } });
    expect(re.body.review).not.toHaveProperty('exactVerdict');
    expect(re.body.page.status).toBe('pending');
    expect(JSON.parse(reviewRow(t, pageId).answers)).toEqual({ storage: answer(['s3']) });
    expect((await collect(t, alice)).body.status).toBe('pending');

    const r = await submit(t, alice.auth, pageId, { version: 1, verdict: 'reject', comment: '还是否决' });
    expect(r.body.review.verdict).toBe('reject');
    expect(r.body.review).not.toHaveProperty('exactVerdict');
    expect((await collect(t, alice)).body.review.verdict).toBe('reject');
  });

  it('汇报上传了这两种结论也按「已阅」存（汇报只有已阅）', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret, REPORT_MD)).page.id;
    const r = await submit(t, alice.auth, pageId, { version: 1, verdict: 'not_mine' });
    expect(r.status).toBe(200);
    expect(r.body.review.verdict).toBe('approve');
    expect(r.body.review).not.toHaveProperty('exactVerdict');
    expect(reviewRow(t, pageId).answers).toBe('{}');
  });

  it('同意、要求修改、否决的规则和存法不变', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret)).page.id;
    expect((await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve' })).body.error.code).toBe('required_unanswered');
    expect((await submit(t, alice.auth, pageId, { version: 1, verdict: 'reject' })).body.error.code).toBe('comment_required');
    expect((await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise' })).body.error.code).toBe('revise_needs_feedback');
    const r = await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', comment: '改一下' });
    expect(r.status).toBe(200);
    expect(reviewRow(t, pageId).answers).toBe('{}');
    expect(r.body.review).not.toHaveProperty('exactVerdict');
  });
});

describe('reviewVerdict：库里的行 → 结论', () => {
  const row = (verdict: ReviewRow['verdict'], answers: unknown) => ({ verdict, answers: typeof answers === 'string' ? answers : JSON.stringify(answers) });
  it('只认「verdict 列是 reject、answers 里记的是两种之一」', () => {
    expect(reviewVerdict(row('reject', { [VERDICT_KEY]: 'not_mine' }))).toBe('not_mine');
    expect(reviewVerdict(row('reject', { [VERDICT_KEY]: 'on_hold', storage: { selected: ['s3'] } }))).toBe('on_hold');
    expect(reviewVerdict(row('reject', {}))).toBe('reject');
    expect(reviewVerdict(row('reject', { [VERDICT_KEY]: 'approve' }))).toBe('reject');
    expect(reviewVerdict(row('reject', '不是 JSON'))).toBe('reject');
    // 旧程序不会写这个键；就算 verdict 列是别的，也以 verdict 列为准
    expect(reviewVerdict(row('approve', { [VERDICT_KEY]: 'not_mine' }))).toBe('approve');
    expect(reviewVerdict(row('revise', { [VERDICT_KEY]: 'on_hold' }))).toBe('revise');
    expect(reviewVerdict(row(null, { [VERDICT_KEY]: 'on_hold' }))).toBeNull();
  });
});
