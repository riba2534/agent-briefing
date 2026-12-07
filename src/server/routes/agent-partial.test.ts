/**
 * 按题提交（一页多题时先交已答的几题）的整个状态机：交一部分、撤回、被取走、再交一批、整页结论只管剩下的题、
 * 交了一部分之后 Agent 发新版本（题目没变、变了、被删掉）、两台设备同时操作、撤回和取走的竞态、列表和去重标记，
 * 以及没用按题提交时所有返回都和以前一样。
 */
import { describe, expect, it } from 'vitest';
import type { ReviewBatchRow } from '../auth/rows';
import {
  CHECKLIST_SLUG,
  EXAMPLE_MD,
  REPORT_MD,
  RECOMMENDED_ANSWERS,
  agentRequest,
  annotate,
  answer,
  blockIn,
  call,
  checklistAnswers,
  checklistMd,
  handOver,
  publish,
  reopen,
  setup,
  submit,
  waitForWaiters,
  webRequest,
  type Actor,
} from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

const REF = CHECKLIST_SLUG;
const ids = (nums: number[]) => nums.map((i) => `mr${i}`);

function collect(t: TestContext, a: Actor, query = '') {
  return call(agentRequest(t, a.key.secret, 'GET', `/api/v1/pages/${REF}/review${query}`));
}

function status(t: TestContext, a: Actor) {
  return call(agentRequest(t, a.key.secret, 'GET', `/api/v1/pages/${REF}`));
}

async function listItem(t: TestContext, a: Actor, query: string) {
  const r = await call(agentRequest(t, a.key.secret, 'GET', `/api/v1/pages${query}`));
  expect(r.status).toBe(200);
  return (r.body.items as { slug: string }[]).find((p) => p.slug === REF) ?? null;
}

function batches(t: TestContext, pageId: string, version = 1): ReviewBatchRow[] {
  return t.deps.db.all<ReviewBatchRow>('SELECT * FROM review_batches WHERE page_id = ? AND version = ? ORDER BY seq', pageId, version);
}

async function checklist(t: TestContext, a: Actor): Promise<string> {
  return (await publish(t, a.key.secret, checklistMd())).page.id;
}

describe('按题提交：交一部分、取走、再交一批、整页结论', () => {
  it('9 题先交 6 题：页面在网页上仍待批阅、列表标已交 6/9；Agent 看到 reviewed、取到 partial（只有这 6 题，undecided 列出其余 3 题）', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    const all = checklistAnswers([1, 2, 3, 4, 5, 6]);
    const r = await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2, 3, 4, 5, 6]), answers: all, comment: '总评草稿' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.review.state).toBe('draft');
    expect(r.body.page.status).toBe('pending');
    expect(r.body.page.handover).toEqual({ done: 6, total: 9, batches: 1 });
    expect(r.body.handover).toMatchObject({ batches: 1, uncollected: 1 });
    expect(Object.keys(r.body.handover.decisions)).toEqual(ids([1, 2, 3, 4, 5, 6]));
    expect(r.body.handover.decisions.mr1).toMatchObject({ version: 1, batch: 1, collectedAt: null, answer: answer(['o1']) });

    // 网页：仍在待批阅，列表标已交 6/9
    const web = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?status=pending`));
    expect(web.body.items.map((p: { id: string }) => p.id)).toEqual([pageId]);
    expect(web.body.items[0].handover).toEqual({ done: 6, total: 9, batches: 1 });
    const detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(detail.body.review.comment).toBe('总评草稿');
    expect(detail.body.handover.batches).toBe(1);

    // Agent：status=reviewed 能扫到，带 batch；status=pending 扫不到
    expect(await listItem(t, alice, '?status=reviewed')).toMatchObject({ status: 'reviewed', version: 1, batch: 1 });
    expect(await listItem(t, alice, '?status=pending')).toBeNull();
    const s = await status(t, alice);
    expect(s.body.page.status).toBe('reviewed');
    expect(s.body.review).toMatchObject({ state: 'draft', verdict: 'partial', batch: 1, collected_at: null, decided: ids([1, 2, 3, 4, 5, 6]), undecided: ids([7, 8, 9]) });
    expect(s.body.next).toMatch(/^用户按题提交了其中 6 题，还有 3 题没定，整页还没有结论/);

    const got = await collect(t, alice);
    expect(got.status).toBe(200);
    expect(got.body.status).toBe('collected');
    expect(got.body.review).toMatchObject({ verdict: 'partial', batch: 1, comment: '', annotations: [], decided_earlier: [] });
    expect(got.body.review.id).toMatch(/^rb_/);
    expect(got.body.review.decisions.map((d: { id: string }) => d.id)).toEqual(ids([1, 2, 3, 4, 5, 6]));
    expect(got.body.review.decisions[0]).toMatchObject({ answer: ['o1'], answer_labels: ['合入'], skipped: false, batch: 1, followed_recommendation: true });
    expect(got.body.review.undecided).toEqual([7, 8, 9].map((i) => ({ id: `mr${i}`, question: `MR !${100 + i} 怎么处理？`, required: true })));
    expect(got.body.next).toMatch(/^这只是其中 6 题的决定，还有 3 题用户没定，整页还没有结论。/);
    expect(got.body.next).toContain('不要按推荐办');
    expect(got.body.next).toContain('slug + version + batch');
    expect(got.body.markdown).toMatch(/^# 批阅结果：只交了一部分题（第 1 版，第 1 批）\n这只是其中 6 题的决定，还有 3 题用户没定，整页还没有结论。\n/);
    expect(got.body.markdown).toContain('## 还没决定的题（3 题）');
    expect(got.body.markdown).not.toContain('未作答');

    // 取走后：Agent 看到 pending（还有题没定），列表 status=reviewed 不再有它
    expect((await status(t, alice)).body.page.status).toBe('pending');
    expect(await listItem(t, alice, '?status=reviewed')).toBeNull();
    expect(await listItem(t, alice, '?status=pending')).toMatchObject({ status: 'pending', batch: 1 });
    // 不带 wait 再取：把上次取到的再给一遍（status collected，同一个 id）
    const again = await collect(t, alice);
    expect(again.body.review.id).toBe(got.body.review.id);
    expect(again.body.status).toBe('collected');
  });

  it('取走后带 wait 等下一批：用户再交 2 题时返回第 2 批，只有这 2 题，decided_earlier 列出之前的 6 题；最后整页同意只管剩下的 1 题', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2, 3, 4, 5, 6]), answers: checklistAnswers([1, 2, 3, 4, 5, 6]) });
    expect((await collect(t, alice)).body.review.batch).toBe(1);

    // 挂着等：不会马上把第 1 批再给一遍
    const waiting = collect(t, alice, '?wait=50');
    await waitForWaiters(t, pageId);
    const answers = { ...checklistAnswers([1, 2, 3, 4, 5, 6]), ...checklistAnswers([7, 8], 'o2') };
    const second = await handOver(t, alice.auth, pageId, { version: 1, ids: ids([7, 8]), answers });
    expect(second.status).toBe(200);
    const got = await waiting;
    expect(got.body.review).toMatchObject({ verdict: 'partial', batch: 2 });
    expect(got.body.review.decisions.map((d: { id: string; answer_labels: string[] }) => [d.id, d.answer_labels])).toEqual([
      ['mr7', ['关掉']],
      ['mr8', ['关掉']],
    ]);
    expect(got.body.review.decided_earlier.map((d: { id: string; batch: number; version: number }) => `${d.id}@${d.version}#${d.batch}`)).toEqual(
      [1, 2, 3, 4, 5, 6].map((i) => `mr${i}@1#1`),
    );
    expect(got.body.review.undecided.map((d: { id: string }) => d.id)).toEqual(['mr9']);
    expect(got.body.next).toMatch(/^这只是其中 2 题的决定，还有 1 题用户没定/);

    // 列表上的 batch 每次有新的可取结果都会变：1 → 2 → 整页结论 3
    expect(await listItem(t, alice, '?status=pending')).toMatchObject({ batch: 2 });
    const fin = await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers: { ...answers, ...checklistAnswers([9]) }, comment: '其余照推荐' });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    expect(fin.body.page.status).toBe('reviewed');
    expect(await listItem(t, alice, '?status=reviewed')).toMatchObject({ status: 'reviewed', batch: 3 });

    const last = await collect(t, alice);
    expect(last.body.status).toBe('collected');
    expect(last.body.review).toMatchObject({ verdict: 'approve', batch: 3, comment: '其余照推荐', undecided: [] });
    expect(last.body.review.id).toMatch(/^rv_/);
    expect(last.body.review.decisions.map((d: { id: string; batch: number }) => `${d.id}#${d.batch}`)).toEqual(['mr9#3']);
    expect(last.body.review.decided_earlier).toHaveLength(8);
    expect(last.body.next).toMatch(/^这是整页结论，只管这次交的 1 题；之前分批交过的 8 题照那时的决定办，不受这个结论影响。用户同意了方案/);
    expect(last.body.markdown).toMatch(/^# 批阅结果：同意（第 1 版，第 3 批，整页结论）\n这是整页结论/);
    expect((await status(t, alice)).body.page.status).toBe('collected');
    expect(await listItem(t, alice, '?status=collected')).toMatchObject({ batch: 3 });
  });

  it('几批都还没取时一次一起给；整页结论也一起：decisions 里各题带是第几批交的', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    const answers = checklistAnswers([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2]), answers });
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([3]), answers });
    expect(await listItem(t, alice, '?status=reviewed')).toMatchObject({ batch: 2 });
    const r = await submit(t, alice.auth, pageId, { version: 1, verdict: 'on_hold', answers });
    expect(r.status).toBe(200);
    const got = await collect(t, alice);
    expect(got.body.review).toMatchObject({ verdict: 'on_hold', batch: 3, decided_earlier: [], undecided: [] });
    expect(got.body.review.decisions.map((d: { id: string; batch: number }) => `${d.id}#${d.batch}`)).toEqual([
      'mr1#1',
      'mr2#1',
      'mr3#2',
      ...[4, 5, 6, 7, 8, 9].map((i) => `mr${i}#3`),
    ]);
    // 先交的几题是逐题拍板的，整页「先放着」管的题只供参考：摘要分开写
    expect(got.body.markdown).toContain('## 这次交的决定（3 题，用户逐题拍板的，照着做）');
    expect(got.body.markdown).toContain('## 整页结论管的题（6 题）');
    expect(got.body.markdown).toContain('这几题答了的只供参考');
    expect(got.body.next).toContain('另有 3 题是这次一起取到的先交的几题');
    expect(batches(t, pageId).every((b) => b.collected_at !== null)).toBe(true);
  });

  it('peek 只看不取：status reviewed，之后照样能取走', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1]), answers: checklistAnswers([1]) });
    const p = await collect(t, alice, '?peek=true');
    expect(p.body).toMatchObject({ status: 'reviewed', review: { verdict: 'partial', batch: 1, collected_at: null } });
    expect(batches(t, pageId)[0]!.collected_at).toBeNull();
    expect((await collect(t, alice)).body.status).toBe('collected');
  });
});

describe('按题提交的规则', () => {
  it('只写了备注、没选的题能交：Agent 拿到 answer 为 null、skipped 为 false 和备注，next 说按备注办；选了「其他」并填了内容的也能交', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret, EXAMPLE_MD)).page.id;
    const answers = {
      storage: answer(['_other'], { other: '公司的对象存储' }),
      retention: answer([], { note: '先问一下运维' }),
      notify: answer(['o1']),
      extra: answer([], { text: 'Caddy 配置' }),
    };
    // 全部都交就是整页：要留一道
    const all = await handOver(t, alice.auth, pageId, { version: 1, ids: ['storage', 'retention', 'notify', 'extra'], answers });
    expect(all.status).toBe(400);
    expect(all.body.error.code).toBe('handover_all');
    const r = await handOver(t, alice.auth, pageId, { version: 1, ids: ['storage', 'retention'], answers });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const got = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup/review'));
    expect(got.body.review.decisions).toEqual([
      expect.objectContaining({ id: 'storage', answer: ['_other'], answer_labels: ['其他：公司的对象存储'], other: '公司的对象存储', skipped: false, batch: 1 }),
      expect.objectContaining({ id: 'retention', answer: null, answer_labels: null, note: '先问一下运维', skipped: false, batch: 1 }),
    ]);
    expect(got.body.review.undecided).toEqual([
      { id: 'notify', question: '备份失败时怎么通知你？', required: false },
      { id: 'extra', question: '还有其他要一起备份的文件吗？', required: false },
    ]);
    expect(got.body.next).toContain('只写了备注、没选也没填的题（answer 和 text 为 null，note 有内容）按备注办，不要按推荐。');
    expect(got.body.markdown).toContain(
      '2. retention 备份保留多久？→ 没选，只写了备注：\n   > 先问一下运维\n   按备注办，不要按推荐（推荐的是「30 天」，用户没选）。\n',
    );
    expect(got.body.markdown).toContain('extra 还有其他要一起备份的文件吗？（可不答）');
  });

  it('没作答的题、已经交过的题、不存在的题、汇报、只有一道题的页面、已归档、已整页提交：都不能交', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    const unanswered = await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1]), answers: {} });
    expect(unanswered.body.error.code).toBe('handover_unanswered');
    expect((await handOver(t, alice.auth, pageId, { version: 1, ids: ['nope'], answers: {} })).body.error.code).toBe('invalid_request');
    expect((await handOver(t, alice.auth, pageId, { version: 1, ids: [], answers: {} })).status).toBe(400);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1]), answers: checklistAnswers([1]) });
    const twice = await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2]), answers: checklistAnswers([1, 2]) });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('already_handed_over');
    expect(batches(t, pageId)).toHaveLength(1);

    const report = (await publish(t, alice.key.secret, REPORT_MD)).page.id;
    expect((await handOver(t, alice.auth, report, { version: 1, ids: ['x'], answers: {} })).body.error.code).toBe('handover_not_allowed');
    const one = (await publish(t, alice.key.secret, checklistMd({ drop: [2, 3, 4, 5, 6, 7, 8, 9] }).replace(`slug: ${REF}`, 'slug: one'))).page.id;
    expect((await handOver(t, alice.auth, one, { version: 1, ids: ids([1]), answers: checklistAnswers([1]) })).body.error.code).toBe('handover_not_allowed');

    const archived = (await publish(t, alice.key.secret, checklistMd().replace(`slug: ${REF}`, 'slug: other'))).page.id;
    await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${archived}/archive`));
    expect((await handOver(t, alice.auth, archived, { version: 1, ids: ids([1]), answers: checklistAnswers([1]) })).body.error.code).toBe('page_archived');

    await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers: checklistAnswers([1, 2, 3, 4, 5, 6, 7, 8, 9]) });
    expect((await handOver(t, alice.auth, pageId, { version: 1, ids: ids([2]), answers: checklistAnswers([2]) })).body.error.code).toBe('review_submitted');
  });

  it('交出去的题锁住：存草稿、整页提交时都按交出去的答案（缓存的旧前端改了也不算）；整页结论只管其余的题', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2]), answers: checklistAnswers([1, 2]) });
    // 旧前端不知道锁：把第 1 题改成「关掉」存草稿
    const draft = await call(
      webRequest(t, alice.auth, 'PUT', `/api/web/pages/${pageId}/review/draft`, { version: 1, answers: { ...checklistAnswers([2]), ...checklistAnswers([1, 3], 'o2') }, comment: '' }),
    );
    expect(draft.status).toBe(200);
    expect(draft.body.review.answers.mr1).toEqual(answer(['o1']));
    expect(draft.body.review.answers.mr3).toEqual(answer(['o2']));
    // 旧前端整页「要求修改」：答案里第 1 题还是「关掉」；只写了总评
    const fin = await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: checklistAnswers([1, 3], 'o2'), comment: '第 3 题再想想' });
    expect(fin.status).toBe(200);
    expect(fin.body.review.answers.mr1).toEqual(answer(['o1']));
    expect(fin.body.review.answers.mr2).toEqual(answer(['o1']));
    const got = await collect(t, alice);
    // 两批一起取到：先交的 2 题（原样）+ 整页「要求修改」管的 7 题
    expect(got.body.review.verdict).toBe('revise');
    const byId = Object.fromEntries(got.body.review.decisions.map((d: { id: string }) => [d.id, d]));
    expect(byId.mr1).toMatchObject({ answer_labels: ['合入'], batch: 1 });
    expect(byId.mr3).toMatchObject({ answer_labels: ['关掉'], batch: 2 });
    expect(got.body.review.comment).toBe('第 3 题再想想');
  });

  it('整页同意时，交出去的题算已答；批注只随整页结论交，分批时不带', async () => {
    const { t, alice } = await setup();
    const md = checklistMd();
    const pageId = (await publish(t, alice.key.secret, md)).page.id;
    expect((await annotate(t, alice.auth, pageId, { version: 1, block: blockIn(md, '背景'), body: '先合小的' })).status).toBe(201);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2, 3, 4, 5, 6, 7, 8]), answers: checklistAnswers([1, 2, 3, 4, 5, 6, 7, 8]) });
    const first = await collect(t, alice);
    expect(first.body.review.annotations).toEqual([]);
    expect(first.body.markdown).toContain('分批交的时候不带批注和总评');
    // 前端只传了第 9 题：其余 8 题按交出去的算已答
    const fin = await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers: checklistAnswers([9]) });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    const last = await collect(t, alice);
    expect(last.body.review.annotations.map((a: { body: string }) => a.body)).toEqual(['先合小的']);
    expect(last.body.review.decisions.map((d: { id: string }) => d.id)).toEqual(['mr9']);
  });
});

describe('撤回', () => {
  it('Agent 取走之前可以撤回：先交的几批删掉、那几题回到可以改的草稿，Agent 看到 pending；取走之后不能撤回', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2]), answers: checklistAnswers([1, 2]) });
    const r = await reopen(t, alice.auth, pageId, 1);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.handover).toBeUndefined();
    expect(r.body.review.answers.mr1).toEqual(answer(['o1']));
    expect(batches(t, pageId)).toEqual([]);
    expect((await collect(t, alice)).body.status).toBe('pending');
    expect((await status(t, alice)).body.page.status).toBe('pending');
    // 草稿可以改了
    const d = await call(webRequest(t, alice.auth, 'PUT', `/api/web/pages/${pageId}/review/draft`, { version: 1, answers: checklistAnswers([1], 'o2'), comment: '' }));
    expect(d.body.review.answers.mr1).toEqual(answer(['o2']));
    // 再交一次是第 1 批（之前的那批 Agent 没见过）
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1]), answers: checklistAnswers([1], 'o2') });
    expect(batches(t, pageId).map((b) => b.seq)).toEqual([1]);
    expect((await collect(t, alice)).body.review).toMatchObject({ batch: 1 });
    const late = await reopen(t, alice.auth, pageId, 1);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('already_collected');
    // 没交过任何东西时撤回：照旧 review_not_submitted
    const other = (await publish(t, alice.key.secret, checklistMd().replace(`slug: ${REF}`, 'slug: other'))).page.id;
    expect((await reopen(t, alice.auth, other, 1)).body.error.code).toBe('review_not_submitted');
  });

  it('第 1 批已取走、第 2 批和整页结论还没取走：撤回只撤回没取走的，第 1 批的题仍然锁着', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    const answers = checklistAnswers([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1]), answers });
    await collect(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([2]), answers });
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers });
    const r = await reopen(t, alice.auth, pageId, 1);
    expect(r.status).toBe(200);
    expect(r.body.review.state).toBe('draft');
    expect(r.body.handover).toMatchObject({ batches: 1, uncollected: 0 });
    expect(Object.keys(r.body.handover.decisions)).toEqual(['mr1']);
    expect(r.body.page.status).toBe('pending');
    expect((await collect(t, alice, '?wait=0')).body.review.batch).toBe(1);
  });

  it('撤回和取走同时发生：只会有一方成功，不会撤回成功了 Agent 却也拿到', async () => {
    for (let round = 0; round < 20; round++) {
      const { t, alice } = await setup();
      const pageId = await checklist(t, alice);
      await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2]), answers: checklistAnswers([1, 2]) });
      const [w, c] = round % 2 === 0
        ? await Promise.all([reopen(t, alice.auth, pageId, 1), collect(t, alice)])
        : await Promise.all([collect(t, alice), reopen(t, alice.auth, pageId, 1)]).then(([x, y]) => [y, x] as const);
      const withdrew = w.status === 200;
      const got = c.body.status === 'collected';
      expect(withdrew !== got, `第 ${round} 轮：撤回 ${w.status}，取到 ${c.body.status}`).toBe(true);
      if (withdrew) {
        expect(c.body.status).toBe('pending');
        expect(batches(t, pageId)).toEqual([]);
      } else {
        expect(w.body.error.code).toBe('already_collected');
        expect(batches(t, pageId)[0]!.collected_at).not.toBeNull();
      }
    }
  });
});

describe('两台设备同时操作', () => {
  it('A 刚交了第 1 题，没刷新的 B 再交第 1、2 题：409 already_handed_over，什么都没交；B 存草稿改第 1 题不生效', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    expect((await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1]), answers: checklistAnswers([1]) })).status).toBe(200);
    const b = await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2]), answers: checklistAnswers([1, 2], 'o3') });
    expect(b.status).toBe(409);
    expect(b.body.error.code).toBe('already_handed_over');
    expect(batches(t, pageId)).toHaveLength(1);
    const d = await call(webRequest(t, alice.auth, 'PUT', `/api/web/pages/${pageId}/review/draft`, { version: 1, answers: checklistAnswers([1, 2], 'o3'), comment: '' }));
    expect(d.body.review.answers).toEqual({ mr1: answer(['o1']), mr2: answer(['o3']) });
  });

  it('A 整页提交了，B 再按题提交：409 review_submitted；A 撤回后 B 交得上', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    const answers = checklistAnswers([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers });
    expect((await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1]), answers })).body.error.code).toBe('review_submitted');
    await reopen(t, alice.auth, pageId, 1);
    expect((await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1]), answers })).status).toBe(200);
  });
});

describe('交了一部分之后 Agent 发新版本', () => {
  it('题目没变的：第 2 版里仍算已交（第 1 版），锁住、不用再答，Agent 取第 2 版的结果时放在 decided_earlier；题目变了的不算已交；被删掉的不再出现', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2, 3]), answers: checklistAnswers([1, 2, 3]) });
    expect((await collect(t, alice)).body.review.batch).toBe(1);
    // 第 2 版：第 2 题题干改了，第 3 题删掉（已经办完）
    const put = await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, checklistMd({ edit: { 2: 'MR !102 改成只合前半部分，怎么处理？' }, drop: [3] })));
    expect(put.status).toBe(200);
    expect(put.body.uncollected_review).toBeNull();

    const detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(detail.body.handover).toEqual({
      decisions: { mr1: { version: 1, batch: 1, submittedAt: expect.any(String), collectedAt: expect.any(String), answer: answer(['o1']) } },
      batches: 0,
      uncollected: 0,
    });
    const web = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?status=pending`));
    expect(web.body.items[0].handover).toEqual({ done: 1, total: 8, batches: 0 });
    // 第 2 版存草稿改第 1 题不生效
    const d = await call(webRequest(t, alice.auth, 'PUT', `/api/web/pages/${pageId}/review/draft`, { version: 2, answers: checklistAnswers([1], 'o3'), comment: '' }));
    expect(d.body.review.answers.mr1).toEqual(answer(['o1']));
    // 第 2 版整页同意：第 1 题不用再答
    const rest = checklistAnswers([2, 4, 5, 6, 7, 8, 9]);
    const fin = await submit(t, alice.auth, pageId, { version: 2, verdict: 'approve', answers: rest });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    const got = await collect(t, alice);
    expect(got.body.version).toBe(2);
    // 第 2 版自己没交过：不带批次号（和列表、查状态一致）
    expect(got.body.review).toMatchObject({ verdict: 'approve', undecided: [] });
    expect(got.body.review.batch).toBeUndefined();
    expect(got.body.review.decisions.every((d: { batch?: number }) => d.batch === undefined)).toBe(true);
    expect(got.body.markdown).toMatch(/^# 批阅结果：同意（第 2 版，整页结论）/);
    expect(got.body.review.decided_earlier).toEqual([{ id: 'mr1', question: 'MR !101 怎么处理？', version: 1, batch: 1, collected: true }]);
    expect(got.body.review.decisions.map((d: { id: string }) => d.id)).toEqual(ids([2, 4, 5, 6, 7, 8, 9]));
    expect(got.body.next).toContain('之前分批交过的 1 题照那时的决定办');
  });

  it('选项文字变了也不算同一题；只是推荐变了仍算已交；第 2 版又被改掉、第 3 版改回去时不再算已交', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2, 3]), answers: checklistAnswers([1, 2, 3]) });
    let md = checklistMd({ summary: '第 2 版' });
    md = md.replace(/(id: mr2\n[\s\S]*?)options: \[合入, 关掉, 先放着\]\nrecommended: 合入/, '$1options: [合入到 main, 关掉, 先放着]\nrecommended: 合入到 main');
    md = md.replace(/(id: mr3\n[\s\S]*?)recommended: 合入/, '$1recommended: 关掉');
    md = md.replace(/(id: mr1\n)question: .*/, '$1question: MR !101 换了实现，怎么处理？');
    expect((await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, md))).status).toBe(200);
    let detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(Object.keys(detail.body.handover.decisions)).toEqual(['mr3']);
    // 第 3 版把第 1 题改回原样：中间断过，不再算已交
    await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, checklistMd({ summary: '第 3 版' })));
    detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(Object.keys(detail.body.handover.decisions)).toEqual(['mr3']);
  });

  it('第 1 版先交的几题还没取走就发了第 2 版：发布响应的 uncollected_review 是 partial，照样能按 version 取到', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2]), answers: checklistAnswers([1, 2]) });
    const put = await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, checklistMd({ summary: '第 2 版' })));
    expect(put.body.uncollected_review).toMatchObject({ version: 1, verdict: 'partial', batch: 1 });
    expect(put.body.next).toContain('第 1 版用户先交的几题还没取走（结论 partial）');
    expect((await status(t, alice)).body.page.status).toBe('pending');
    const old = await collect(t, alice, '?version=1');
    expect(old.body).toMatchObject({ status: 'collected', version: 1, review: { verdict: 'partial', batch: 1 } });
    expect(old.body.next).toContain('页面现在已经是第 2 版');
    // 第 2 版里这两题仍算已交（第 1 版）
    const detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(Object.keys(detail.body.handover.decisions)).toEqual(['mr1', 'mr2']);
  });
});

describe('审查后补的情况', () => {
  it('只写了备注的必答题交出去之后，整页同意不再说它没答（锁住改不了）', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    const noteOnly = { mr1: answer([], { note: '这个先问一下作者' }) };
    expect((await handOver(t, alice.auth, pageId, { version: 1, ids: ['mr1'], answers: noteOnly })).status).toBe(200);
    const fin = await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers: checklistAnswers([2, 3, 4, 5, 6, 7, 8, 9]) });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
  });

  it('第 1 版先交的几题没取走、第 2 版整页同意：decided_earlier 里标 collected false，next 说去第 1 版取', async () => {
    const { t, alice } = await setup();
    const pageId = await checklist(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ids([1, 2]), answers: checklistAnswers([1, 2]) });
    await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${REF}`, checklistMd({ summary: '第 2 版' })));
    await submit(t, alice.auth, pageId, { version: 2, verdict: 'approve', answers: checklistAnswers([3, 4, 5, 6, 7, 8, 9]) });
    const got = await collect(t, alice);
    expect(got.body.review.decided_earlier.map((d: { id: string; collected: boolean }) => [d.id, d.collected])).toEqual([
      ['mr1', false],
      ['mr2', false],
    ]);
    expect(got.body.next).toContain(`其中 2 题是第 1 版先交的、你还没取走：用 GET /api/v1/pages/${REF}/review?version=1 取`);
    expect(got.body.markdown).toContain('（第 1 版第 1 批，你还没取走）');
  });
});

describe('只写了备注的题和没作答的题', () => {
  type D = { id: string; answer: string[] | null; text: string | null; note: string | null; skipped: boolean; batch?: number };
  const pick = (ds: D[]) => Object.fromEntries(ds.map((d) => [d.id, { answer: d.answer, text: d.text, note: d.note, skipped: d.skipped, batch: d.batch }]));
  const page = async (t: TestContext, a: Actor, slug: string) =>
    (await publish(t, a.key.secret, EXAMPLE_MD.replace('slug: db-daily-backup', `slug: ${slug}`))).page.id as string;
  const result = async (t: TestContext, a: Actor, slug: string) => call(agentRequest(t, a.key.secret, 'GET', `/api/v1/pages/${slug}/review`));

  it('整页结论（同意、不归我管、先放着）管的题：只写了备注的 skipped 也是 true、note 有内容，没作答的 note 为 null；必答题只写备注不能整页同意', async () => {
    const { t, alice } = await setup();
    const approveId = await page(t, alice, 'approve');
    const required = await submit(t, alice.auth, approveId, {
      version: 1,
      verdict: 'approve',
      answers: { storage: answer(['s3']), retention: answer([], { note: '先问一下运维' }) },
    });
    expect(required.status).toBe(400);
    expect(required.body.error.code).toBe('required_unanswered');
    const ok = await submit(t, alice.auth, approveId, {
      version: 1,
      verdict: 'approve',
      answers: { ...RECOMMENDED_ANSWERS, notify: answer([], { note: '等告警平台接好' }) },
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const approved = await result(t, alice, 'approve');
    expect(pick(approved.body.review.decisions)).toMatchObject({
      storage: { answer: ['s3'], note: null, skipped: false },
      notify: { answer: null, note: '等告警平台接好', skipped: true },
      extra: { answer: null, text: null, note: null, skipped: true },
    });

    for (const verdict of ['not_mine', 'on_hold'] as const) {
      const id = await page(t, alice, verdict.replace('_', '-'));
      const r = await submit(t, alice.auth, id, {
        version: 1,
        verdict,
        answers: { retention: answer([], { note: '这个归运维管' }), extra: answer([], { note: '填空题只写备注' }) },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const got = await result(t, alice, verdict.replace('_', '-'));
      expect(got.body.review.verdict).toBe(verdict);
      expect(pick(got.body.review.decisions)).toEqual({
        storage: { answer: null, text: null, note: null, skipped: true, batch: undefined },
        retention: { answer: null, text: null, note: '这个归运维管', skipped: true, batch: undefined },
        notify: { answer: null, text: null, note: null, skipped: true, batch: undefined },
        extra: { answer: null, text: null, note: '填空题只写备注', skipped: true, batch: undefined },
      });
    }
  });

  // 给 Agent 的摘要（markdown）和 next：只写了备注的题不能读成「按推荐办」；真正没作答的题写法不变
  const NOTE_RULE = '只写了备注、没选也没填的题（answer 和 text 为 null，note 有内容）按备注办，不要按推荐';
  const OLD_APPROVE_NEXT = '用户同意了方案：按方案和 decisions 里的选择开始执行；没作答的题按推荐或你的判断处理，并在汇报里说明。';
  const NOTE_ANSWERS = {
    ...RECOMMENDED_ANSWERS,
    notify: answer([], { note: '先别定，等告警平台接好再说' }),
    extra: answer([], { note: '问一下运维' }),
  };
  const decide = (md: string) => md.slice(md.indexOf('## '), md.indexOf('## 批注'));

  it('整页同意：只写了备注的题写「没选，只写了备注」、备注紧跟着、按备注办，推荐只作参考；next 把它们和没作答的题分开说', async () => {
    const { t, alice } = await setup();
    const id = await page(t, alice, 'note-approve');
    expect((await submit(t, alice.auth, id, { version: 1, verdict: 'approve', answers: NOTE_ANSWERS })).status).toBe(200);
    const got = await result(t, alice, 'note-approve');
    expect(decide(got.body.markdown)).toBe(
      [
        '## 决定',
        '1. storage 备份存到哪里？→ 对象存储（S3 兼容）［采纳推荐］',
        '2. retention 备份保留多久？→ 30 天［采纳推荐］',
        '3. notify 备份失败时怎么通知你？→ 没选，只写了备注：',
        '   > 先别定，等告警平台接好再说',
        '   按备注办，不要按推荐（推荐的是「发邮件」，用户没选）。',
        '4. extra 还有其他要一起备份的文件吗？→ 没填，只写了备注：',
        '   > 问一下运维',
        '   按备注办。',
        '',
        '',
      ].join('\n'),
    );
    expect(got.body.markdown).not.toContain('未作答');
    expect(got.body.next).toBe(`用户同意了方案：按方案和 decisions 里的选择开始执行；${NOTE_RULE}；没作答、也没写备注的题按推荐或你的判断处理，并在汇报里说明。`);
    expect(got.body.markdown).toContain(`## 下一步\n${got.body.next}`);
    // 结构化字段不变
    expect(pick(got.body.review.decisions)).toMatchObject({ notify: { answer: null, note: '先别定，等告警平台接好再说', skipped: true } });
  });

  it('真正没作答的题（没有备注）写法不变：「未作答（推荐：…）」，next 和以前一字不差', async () => {
    const { t, alice } = await setup();
    const id = await page(t, alice, 'plain-approve');
    expect((await submit(t, alice.auth, id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS })).status).toBe(200);
    const got = await result(t, alice, 'plain-approve');
    expect(got.body.markdown).toContain('3. notify 备份失败时怎么通知你？→ 未作答（推荐：发邮件）\n4. extra 还有其他要一起备份的文件吗？→ 未作答\n\n## 批注');
    expect(got.body.markdown).not.toContain('只写了备注');
    expect(got.body.next).toBe(OLD_APPROVE_NEXT);
    // 同一页里既有只写了备注的、也有没作答的：没作答的照旧
    const mixed = await page(t, alice, 'mixed-approve');
    await submit(t, alice.auth, mixed, { version: 1, verdict: 'approve', answers: { ...RECOMMENDED_ANSWERS, notify: answer([], { note: '等告警平台接好' }) } });
    const m = await result(t, alice, 'mixed-approve');
    expect(m.body.markdown).toContain('3. notify 备份失败时怎么通知你？→ 没选，只写了备注：\n   > 等告警平台接好\n');
    expect(m.body.markdown).toContain('4. extra 还有其他要一起备份的文件吗？→ 未作答\n');
  });

  it('要求修改：只写了备注的题同样按备注办，next 说改的时候按备注办', async () => {
    const { t, alice } = await setup();
    const id = await page(t, alice, 'note-revise');
    expect((await submit(t, alice.auth, id, { version: 1, verdict: 'revise', answers: NOTE_ANSWERS, comment: '把告警那一节补上' })).status).toBe(200);
    const got = await result(t, alice, 'note-revise');
    expect(got.body.markdown).toContain('3. notify 备份失败时怎么通知你？→ 没选，只写了备注：\n   > 先别定，等告警平台接好再说\n   按备注办，不要按推荐（推荐的是「发邮件」，用户没选）。\n');
    expect(got.body.markdown).not.toContain('未作答');
    expect(got.body.next).toBe(
      '用户要求修改：按 annotations 和 comment 改完后，用 PUT /api/v1/pages/note-revise 发布第 2 版，并在 front matter 的 replies 里逐条回复批注（annotation 写批注 id）。' +
        `改的时候，${NOTE_RULE}。`,
    );
  });

  it('不归我管、先放着、否决：只写了备注的题只列出来（推荐写明用户没选），不写按备注办、不写未作答；next 不变', async () => {
    const { t, alice } = await setup();
    const nexts: Record<string, string> = {};
    for (const verdict of ['not_mine', 'on_hold', 'reject'] as const) {
      const slug = `note-${verdict.replace('_', '-')}`;
      const id = await page(t, alice, slug);
      expect((await submit(t, alice.auth, id, { version: 1, verdict, answers: NOTE_ANSWERS, comment: verdict === 'reject' ? '方向不对' : '' })).status).toBe(200);
      const got = await result(t, alice, slug);
      const md = decide(got.body.markdown);
      expect(md).toContain('3. notify 备份失败时怎么通知你？→ 没选，只写了备注：\n   > 先别定，等告警平台接好再说\n   （推荐的是「发邮件」，用户没选。）\n4. extra');
      expect(md).toContain('4. extra 还有其他要一起备份的文件吗？→ 没填，只写了备注：\n   > 问一下运维\n\n');
      expect(md).not.toContain('按备注办');
      expect(md).not.toContain('未作答');
      if (verdict !== 'reject') expect(md).toContain('没有逐题拍板：下面答了的题只供参考，不要照着执行。');
      expect(got.body.next).not.toContain('备注');
      nexts[verdict] = got.body.next;
    }
    expect(nexts.reject).toBe('用户否决了方案：不要执行，先向用户确认接下来怎么做。');
    expect(nexts.on_hold).toContain('comment 里写了要等什么，就按它等。');
  });

  it('按题提交后整页同意：整页结论管的只写了备注的题和整页同意的写法一样；先交的只写了备注的题摘要和 next 的说法与之一致', async () => {
    const { t, alice } = await setup();
    const id = await page(t, alice, 'note-final');
    const answers = { storage: answer(['s3']), retention: answer([], { note: '先问一下运维' }), notify: answer([], { note: '等告警平台接好' }) };
    expect((await handOver(t, alice.auth, id, { version: 1, ids: ['storage', 'retention'], answers })).status).toBe(200);
    const first = await result(t, alice, 'note-final');
    expect(first.body.markdown).toContain('2. retention 备份保留多久？→ 没选，只写了备注：\n   > 先问一下运维\n   按备注办，不要按推荐（推荐的是「30 天」，用户没选）。\n');
    expect(first.body.next).toContain(`${NOTE_RULE}。`);
    expect((await submit(t, alice.auth, id, { version: 1, verdict: 'approve', answers })).status).toBe(200);
    const fin = await result(t, alice, 'note-final');
    expect(fin.body.markdown).toContain('## 整页结论管的题（2 题）\n1. notify 备份失败时怎么通知你？→ 没选，只写了备注：\n   > 等告警平台接好\n   按备注办，不要按推荐（推荐的是「发邮件」，用户没选）。\n2. extra 还有其他要一起备份的文件吗？→ 未作答\n');
    expect(fin.body.next).toContain(`用户同意了方案：按方案和 decisions 里的选择开始执行；${NOTE_RULE}；没作答、也没写备注的题按推荐或你的判断处理`);
    // 和整页「不归我管」一次取到：先交的题逐题照着做（写按备注办），整页结论管的只写备注的题只列出来
    const both = await page(t, alice, 'note-both');
    await handOver(t, alice.auth, both, { version: 1, ids: ['retention'], answers });
    await submit(t, alice.auth, both, { version: 1, verdict: 'not_mine', answers });
    const b = await result(t, alice, 'note-both');
    expect(b.body.markdown).toContain('## 这次交的决定（1 题，用户逐题拍板的，照着做）\n1. retention 备份保留多久？→ 没选，只写了备注：\n   > 先问一下运维\n   按备注办，不要按推荐（推荐的是「30 天」，用户没选）。\n');
    expect(b.body.markdown).toContain('2. notify 备份失败时怎么通知你？→ 没选，只写了备注：\n   > 等告警平台接好\n   （推荐的是「发邮件」，用户没选。）\n');
    // next 里同样说先交的只写了备注的题按备注办（结论本身的 next 不管这几题）
    expect(b.body.next).toContain(`另有 1 题是这次一起取到的先交的几题，逐题照着做）。先交的几题里，${NOTE_RULE}。用户表示这件事不归他管`);
  });

  it('先交的只写了备注的题 skipped 为 false；和整页结论一次取到时，先交的 batch 小于 review.batch，整页结论管的等于 review.batch', async () => {
    const { t, alice } = await setup();
    const id = await page(t, alice, 'together');
    const answers = { retention: answer([], { note: '先问一下运维' }), notify: answer([], { note: '等告警平台接好' }) };
    expect((await handOver(t, alice.auth, id, { version: 1, ids: ['retention'], answers })).status).toBe(200);
    expect((await submit(t, alice.auth, id, { version: 1, verdict: 'not_mine', answers })).status).toBe(200);
    const got = await result(t, alice, 'together');
    expect(got.body.review).toMatchObject({ verdict: 'not_mine', batch: 2, undecided: [], decided_earlier: [] });
    expect(pick(got.body.review.decisions)).toEqual({
      storage: { answer: null, text: null, note: null, skipped: true, batch: 2 },
      retention: { answer: null, text: null, note: '先问一下运维', skipped: false, batch: 1 },
      notify: { answer: null, text: null, note: '等告警平台接好', skipped: true, batch: 2 },
      extra: { answer: null, text: null, note: null, skipped: true, batch: 2 },
    });
    expect(got.body.next).toContain('另有 1 题是这次一起取到的先交的几题，逐题照着做');
  });
});

describe('没用按题提交时一切照旧', () => {
  it('列表项没有 batch，取结果、查状态没有 batch / undecided / decided_earlier，status=reviewed 和以前一样', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret, EXAMPLE_MD)).page.id;
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    const list = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages?status=reviewed'));
    expect(Object.keys(list.body.items[0]).sort()).toEqual(['id', 'path', 'slug', 'status', 'title', 'updated_at', 'url', 'version']);
    const s = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup'));
    expect(Object.keys(s.body.review).sort()).toEqual(['collected_at', 'state', 'submitted_at', 'verdict', 'version']);
    const got = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup/review'));
    expect(Object.keys(got.body.review).sort()).toEqual(['annotations', 'collected_at', 'comment', 'decisions', 'id', 'submitted_at', 'verdict']);
    expect(Object.keys(got.body.review.decisions[0]).sort()).toEqual([
      'answer',
      'answer_labels',
      'followed_recommendation',
      'id',
      'note',
      'other',
      'question',
      'recommended',
      'skipped',
      'text',
      'type',
    ]);
    const detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(detail.body.handover).toBeNull();
    expect(detail.body.page.handover).toBeUndefined();
  });
});

describe('说明文档', () => {
  it('/agent-guide.md 有按题提交和同时管很多页面两节，写明去重规则；/llms.txt 链过去；/openapi.json 的结论有 partial、列表项有 batch', async () => {
    const { t } = await setup();
    const guide = await call(t.app.request('/agent-guide.md'));
    expect(guide.body).toContain('## 一页多题、按题提交 {#partial}');
    expect(guide.body).toContain('## 同时管很多页面 {#many-pages}');
    expect(guide.body).toContain('只按 slug + version 去重会漏掉同一版后面的批次和整页结论');
    expect(guide.body).toContain('`id` 要稳定');
    const llms = await call(t.app.request('/llms.txt'));
    expect(llms.body).toContain('agent-guide.md#partial');
    expect(llms.body).toContain('agent-guide.md#many-pages');
    const api = await call(t.app.request('/openapi.json'));
    const schemas = api.body.components.schemas;
    expect(schemas.ReviewResultResponse.properties.review.properties.verdict.enum).toContain('partial');
    expect(schemas.ListPagesResponse.properties.items.items.allOf[1].properties.batch.type).toBe('integer');
  });

  it('#verdicts 最后一段对 not_mine、on_hold、partial 分开说；只写了备注和没作答的区别在 #review、#partial、/openapi.json 都写了', async () => {
    const { t } = await setup();
    const guide = (await call(t.app.request('/agent-guide.md'))).body as string;
    const section = (anchor: string) => guide.slice(guide.indexOf(`{#${anchor}}`), guide.indexOf('\n## ', guide.indexOf(`{#${anchor}}`)));
    const verdicts = section('verdicts');
    expect(verdicts).not.toContain('结果的其他字段和另外三种完全一样');
    expect(verdicts).toContain('`partial` 不是用户选的结论');
    expect(verdicts).toContain('结果多 `batch`、`undecided`、`decided_earlier` 三项');
    expect(section('partial')).toContain('`note` 是备注，`skipped` 为 false');
    expect(section('partial')).toContain('`decisions[].batch` 等于 `review.batch` 的是整页结论管的题');
    const review = guide.slice(guide.indexOf('{#review}'), guide.indexOf('{#list}'));
    expect(review).toContain('没作答：`note` 为 null，`skipped` 为 true');
    expect(review).toContain('只写了备注、整页结论管的题：`note` 有内容，`skipped` 也是 true');
    expect(review).toContain('只写了备注、按题提交先交出来的题（#partial）：`note` 有内容，`skipped` 为 false');
    // 摘要的说法跟着改了：不再写「未作答」
    expect(review).toContain('`markdown` 摘要里写成「没选，只写了备注」');
    expect(review).not.toContain('写成「未作答」');
    expect(verdicts).toContain('只写了备注、没选的题按备注办，不要按推荐；没作答、也没写备注的题按推荐或你的判断处理');
    expect(section('partial')).toContain('`markdown` 摘要里写「没选，只写了备注」');
    const decision = (await call(t.app.request('/openapi.json'))).body.components.schemas.ReviewDecision.properties;
    expect(decision.skipped.description).toContain('整页结论管的题只写了备注也是 true');
    expect(decision.skipped.description).toContain('按题提交先交出来的题一律为 false');
    expect(decision.skipped.description).toContain('只写了备注的题不是没作答');
    expect(decision.note.anyOf[0].description).toContain('有内容是只写了备注');
  });
});
