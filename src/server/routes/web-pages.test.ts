import { describe, expect, it } from 'vitest';
import type { PageDetailResponse, PageListResponse } from '../../shared/web-api';
import {
  EXAMPLE_MD,
  RECOMMENDED_ANSWERS,
  agentRequest,
  annotate,
  answer,
  blockIn,
  call,
  publish,
  revised,
  setup,
  submit,
  webRequest,
  withSlug,
} from '../pages/test-fixtures';

describe('GET /api/web/spaces/:spaceId/pages', () => {
  it('folderId / status 过滤，counts 按同一个目录范围统计', async () => {
    const { t, alice } = await setup();
    const a = await publish(t, alice.key.secret);
    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    const b = await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'b'));
    const bPublishedAt = t.clock.now.toISOString();
    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    const root = await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'root').replace('path: /基础设施/备份', 'path: /'));
    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    await submit(t, alice.auth, b.page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${a.page.id}/archive`);

    const list = async (q = '') => {
      const r = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages${q}`));
      expect(r.status).toBe(200);
      return r.body as PageListResponse;
    };
    const all = await list();
    // 按发布时间从新到旧：b 后来提交过（更新时间更晚），仍然排在后发布的 root 后面
    expect(all.items.map((i) => i.id)).toEqual([root.page.id, b.page.id]);
    expect(all.counts).toEqual({ all: 2, pending: 1, reviewed: 1, collected: 0, archived: 1 });
    expect(all.items[1]).toEqual({
      id: b.page.id,
      slug: 'b',
      title: '数据库每日备份方案',
      summary: expect.any(String),
      status: 'reviewed',
      version: 1,
      folderId: expect.stringMatching(/^fd_/),
      path: '/基础设施/备份',
      requiredCount: 2,
      keyName: 'alice-agent',
      updatedAt: t.clock.now.toISOString(),
      publishedAt: bPublishedAt,
      type: 'plan',
      notes: null,
    });

    expect((await list('?status=archived')).items.map((i) => i.id)).toEqual([a.page.id]);
    expect((await list('?status=archived')).items[0]!.status).toBe('archived');
    expect((await list('?status=pending')).items.map((i) => i.id)).toEqual([root.page.id]);
    const rootOnly = await list('?folderId=root');
    expect(rootOnly.items.map((i) => i.id)).toEqual([root.page.id]);
    expect(rootOnly.counts).toEqual({ all: 1, pending: 1, reviewed: 0, collected: 0, archived: 0 });
    const folderId = all.items[1]!.folderId!;
    const inFolder = await list(`?folderId=${folderId}`);
    expect(inFolder.items.map((i) => i.id)).toEqual([b.page.id]);
    expect(inFolder.counts).toEqual({ all: 1, pending: 0, reviewed: 1, collected: 0, archived: 1 });

    const bad = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?status=nope`));
    expect(bad.status).toBe(400);
  });
});

describe('GET /api/web/pages/:pageId', () => {
  it('详情：版本列表、面包屑、previousAnnotations、previousReview', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    const pageId = created.page.id;
    const d1 = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(d1.status).toBe(200);
    const body1 = d1.body as PageDetailResponse;
    expect(body1.page).toMatchObject({
      id: pageId,
      currentVersion: 1,
      version: 1,
      space: { id: alice.space.id, name: alice.space.name },
      path: '/基础设施/备份',
    });
    expect(body1.page.breadcrumbs.map((b) => b.name)).toEqual(['基础设施', '备份']);
    expect(body1.version).toMatchObject({ version: 1, source: EXAMPLE_MD, keyName: 'alice-agent', isCurrent: true });
    expect(body1.review).toBeNull();
    expect(body1.annotations).toEqual([]);
    expect(body1.previousAnnotations).toEqual([]);
    expect(body1.previousReview).toBeNull();

    const block = blockIn(EXAMPLE_MD, '背景');
    const an1 = await annotate(t, alice.auth, pageId, { version: 1, block, quote: '目前没有任何备份', body: '补上 Caddy' });
    const an2 = await annotate(t, alice.auth, pageId, { version: 1, block, body: '这段写清楚' });
    await submit(t, alice.auth, pageId, {
      version: 1,
      verdict: 'revise',
      answers: { ...RECOMMENDED_ANSWERS, notify: answer(['o2']) },
      comment: '改一下',
    });
    await agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${pageId}/review`);
    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    const v2md = revised(EXAMPLE_MD, 'v2').replace(
      'recommendation:',
      `replies:\n  - { annotation: ${an1.body.annotation.id}, reply: "已补上" }\nrecommendation:`,
    );
    await agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${pageId}`, v2md);
    // 用户把 an2 标为已解决
    const resolved = await call(webRequest(t, alice.auth, 'POST', `/api/web/annotations/${an2.body.annotation.id}/resolve`, { resolved: true }));
    expect(resolved.status).toBe(200);
    expect(resolved.body.annotation.status).toBe('resolved');

    const d2 = (await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`))).body as PageDetailResponse;
    expect(d2.page.currentVersion).toBe(2);
    expect(d2.page.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(d2.page.status).toBe('pending');
    expect(d2.version).toMatchObject({ version: 2, isCurrent: true, source: v2md });
    expect(d2.review).toBeNull();
    expect(d2.previousAnnotations).toHaveLength(1);
    expect(d2.previousAnnotations[0]).toMatchObject({
      id: an1.body.annotation.id,
      version: 1,
      status: 'open',
      agentReply: '已补上',
      agentReplyVersion: 2,
      anchor: { type: 'text', block, section: '背景', quote: { exact: '目前没有任何备份' } },
    });
    expect(d2.previousAnnotations[0]).toMatchObject({ fromVersion: 1, placement: null, submitted: true });
    expect(d2.annotations).toEqual([]);
    // 第 1 版已提交：总评已经发给 Agent，不再预填
    expect(d2.previousReview).toMatchObject({ version: 1, answers: { ...RECOMMENDED_ANSWERS, notify: answer(['o2']) }, comment: '', submitted: true });

    // 当前版本开始批阅后照样给 previousReview
    await webRequest(t, alice.auth, 'PUT', `/api/web/pages/${pageId}/review/draft`, { version: 2, answers: {}, comment: '' });
    const d3 = (await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`))).body as PageDetailResponse;
    expect(d3.previousReview).toMatchObject({ version: 1, submitted: true });
    expect(d3.review).toMatchObject({ version: 2, state: 'draft' });

    // 看旧版本：只读数据，没有上一版的东西
    const old = (await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}?version=1`))).body as PageDetailResponse;
    expect(old.version).toMatchObject({ version: 1, isCurrent: false, source: EXAMPLE_MD });
    expect(old.review).toMatchObject({ state: 'submitted', verdict: 'revise', collectedByKeyName: 'alice-agent' });
    expect(old.annotations.map((a) => a.id).sort()).toEqual([an1.body.annotation.id, an2.body.annotation.id].sort());
    expect(old.previousAnnotations).toEqual([]);
    expect(old.previousReview).toBeNull();

    for (const v of ['3', 'abc', '0']) {
      const r = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}?version=${v}`));
      expect(r.status).toBe(404);
      expect(r.body.error.code).toBe('version_not_found');
    }
  });
});

describe('批阅：草稿、提交、修改批阅', () => {
  it('草稿保存与校验', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const url = `/api/web/pages/${page.id}/review/draft`;
    const ok = await call(webRequest(t, alice.auth, 'PUT', url, { version: 1, answers: { storage: answer(['nas']) }, comment: '草稿' }));
    expect(ok.status).toBe(200);
    expect(ok.body.review).toMatchObject({ version: 1, state: 'draft', verdict: null, comment: '草稿', answers: { storage: answer(['nas']) } });
    // 再存一次是更新同一条
    const again = await call(webRequest(t, alice.auth, 'PUT', url, { version: 1, answers: {}, comment: '' }));
    expect(again.body.review.id).toBe(ok.body.review.id);
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reviews')!.n).toBe(1);

    const badOption = await call(webRequest(t, alice.auth, 'PUT', url, { version: 1, answers: { storage: answer(['zzz']) }, comment: '' }));
    expect(badOption.status).toBe(400);
    expect(badOption.body.error).toMatchObject({ code: 'invalid_answers', field: 'answers.storage' });
    const unknownQ = await call(webRequest(t, alice.auth, 'PUT', url, { version: 1, answers: { nope: answer([]) }, comment: '' }));
    expect(unknownQ.status).toBe(400);
    const twoSingle = await call(webRequest(t, alice.auth, 'PUT', url, { version: 1, answers: { storage: answer(['s3', 'nas']) }, comment: '' }));
    expect(twoSingle.status).toBe(400);
    const badShape = await call(webRequest(t, alice.auth, 'PUT', url, { version: 1, answers: { storage: { selected: 's3' } }, comment: '' }));
    expect(badShape.status).toBe(400);
    expect(badShape.body.error.code).toBe('invalid_request');
    const wrongVersion = await call(webRequest(t, alice.auth, 'PUT', url, { version: 2, answers: {}, comment: '' }));
    expect(wrongVersion.status).toBe(409);
    expect(wrongVersion.body.error.code).toBe('version_conflict');

    await submit(t, alice.auth, page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    const afterSubmit = await call(webRequest(t, alice.auth, 'PUT', url, { version: 1, answers: {}, comment: '' }));
    expect(afterSubmit.status).toBe(409);
    expect(afterSubmit.body.error.code).toBe('review_submitted');
  });

  it('三种结论各自的提交规则', async () => {
    const { t, alice } = await setup();
    const p1 = (await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'p1'))).page.id;
    const missing = await submit(t, alice.auth, p1, { version: 1, verdict: 'approve', answers: { storage: answer(['s3']) } });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatchObject({ code: 'required_unanswered', field: 'answers.retention' });
    const otherEmpty = await submit(t, alice.auth, p1, {
      version: 1,
      verdict: 'approve',
      answers: { storage: answer(['_other'], { other: '  ' }), retention: answer(['o1']) },
    });
    expect(otherEmpty.status).toBe(400);
    expect(otherEmpty.body.error.field).toBe('answers.storage');
    const approved = await submit(t, alice.auth, p1, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    expect(approved.status).toBe(200);
    expect(approved.body.review).toMatchObject({ state: 'submitted', verdict: 'approve', submittedAt: t.clock.now.toISOString() });
    expect(approved.body.page).toMatchObject({ id: p1, status: 'reviewed' });
    const twice = await submit(t, alice.auth, p1, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('review_submitted');

    const p2 = (await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'p2'))).page.id;
    const noReason = await submit(t, alice.auth, p2, { version: 1, verdict: 'reject', comment: '   ' });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error).toMatchObject({ code: 'comment_required', field: 'comment' });
    expect((await submit(t, alice.auth, p2, { version: 1, verdict: 'reject', comment: '不做' })).status).toBe(200);

    const p3 = (await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'p3'))).page.id;
    const noFeedback = await submit(t, alice.auth, p3, { version: 1, verdict: 'revise' });
    expect(noFeedback.status).toBe(400);
    expect(noFeedback.body.error.code).toBe('revise_needs_feedback');
    await annotate(t, alice.auth, p3, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: '改这里' });
    expect((await submit(t, alice.auth, p3, { version: 1, verdict: 'revise' })).status).toBe(200);

    const p4 = (await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'p4'))).page.id;
    expect((await submit(t, alice.auth, p4, { version: 1, verdict: 'revise', comment: '总评也行' })).status).toBe(200);

    const badVerdict = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${p4}/review/submit`, { version: 1, verdict: 'maybe', answers: {}, comment: '' }));
    expect(badVerdict.status).toBe(400);
  });

  it('version_conflict：Agent 发了新版本后，提交旧版本 409', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    await webRequest(t, alice.auth, 'PUT', `/api/web/pages/${page.id}/review/draft`, { version: 1, answers: RECOMMENDED_ANSWERS, comment: '' });
    await agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/db-daily-backup', revised(EXAMPLE_MD, 'v2'));
    const r = await submit(t, alice.auth, page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('version_conflict');
    expect(r.body.currentVersion).toBe(2);
    const r2 = await submit(t, alice.auth, page.id, { version: 2, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    expect(r2.status).toBe(200);
  });

  it('修改批阅：回到草稿、状态回 pending；没提交 409；已取走 409 already_collected', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const url = `/api/web/pages/${page.id}/review/reopen`;
    const notYet = await call(webRequest(t, alice.auth, 'POST', url, { version: 1 }));
    expect(notYet.status).toBe(409);
    expect(notYet.body.error.code).toBe('review_not_submitted');

    await submit(t, alice.auth, page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS, comment: '好' });
    const reopened = await call(webRequest(t, alice.auth, 'POST', url, { version: 1 }));
    expect(reopened.status).toBe(200);
    expect(reopened.body.review).toMatchObject({ state: 'draft', verdict: null, submittedAt: null, comment: '好', answers: RECOMMENDED_ANSWERS });
    expect(reopened.body.page.status).toBe('pending');
    // 草稿状态下 Agent 取不到
    const pending = await call(agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${page.id}/review`));
    expect(pending.body.status).toBe('pending');

    await submit(t, alice.auth, page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    await agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${page.id}/review`);
    const collected = await call(webRequest(t, alice.auth, 'POST', url, { version: 1 }));
    expect(collected.status).toBe(409);
    expect(collected.body.error.code).toBe('already_collected');
    expect(t.deps.db.get<{ status: string }>('SELECT status FROM pages')!.status).toBe('collected');
  });
});

describe('批注', () => {
  it('只能在当前版本、批阅未提交时增删改；block 必须存在', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const block = blockIn(EXAMPLE_MD, '方案', 'table');
    const created = await annotate(t, alice.auth, page.id, { version: 1, block, quote: '每天 03:00', body: '  改成 04:00  ', kind: 'change_request' });
    expect(created.status).toBe(201);
    expect(created.body.annotation).toMatchObject({
      version: 1,
      kind: 'change_request',
      body: '改成 04:00',
      status: 'open',
      agentReply: null,
      anchor: { type: 'text', block, section: '方案', quote: { exact: '每天 03:00', prefix: '', suffix: '' } },
    });
    const id = created.body.annotation.id;

    const badBlock = await annotate(t, alice.auth, page.id, { version: 1, block: 'b999', body: 'x' });
    expect(badBlock.status).toBe(400);
    expect(badBlock.body.error).toMatchObject({ code: 'invalid_anchor', field: 'anchor.block' });
    const empty = await annotate(t, alice.auth, page.id, { version: 1, block, body: '   ' });
    expect(empty.status).toBe(400);
    const tooLong = await annotate(t, alice.auth, page.id, { version: 1, block, body: 'x'.repeat(4001) });
    expect(tooLong.status).toBe(400);
    const wrongVersion = await annotate(t, alice.auth, page.id, { version: 2, block, body: 'x' });
    expect(wrongVersion.status).toBe(409);

    const patched = await call(webRequest(t, alice.auth, 'PATCH', `/api/web/annotations/${id}`, { body: '改成 05:00', kind: 'question' }));
    expect(patched.status).toBe(200);
    expect(patched.body.annotation).toMatchObject({ body: '改成 05:00', kind: 'question' });

    const other = await annotate(t, alice.auth, page.id, { version: 1, block, body: '删掉我' });
    const del = await call(webRequest(t, alice.auth, 'DELETE', `/api/web/annotations/${other.body.annotation.id}`));
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM annotations')!.n).toBe(1);

    // 提交后不能再增删改
    await submit(t, alice.auth, page.id, { version: 1, verdict: 'revise' });
    const afterAdd = await annotate(t, alice.auth, page.id, { version: 1, block, body: 'x' });
    expect(afterAdd.status).toBe(409);
    expect(afterAdd.body.error.code).toBe('review_submitted');
    expect((await call(webRequest(t, alice.auth, 'PATCH', `/api/web/annotations/${id}`, { body: 'y' }))).status).toBe(409);
    expect((await call(webRequest(t, alice.auth, 'DELETE', `/api/web/annotations/${id}`))).status).toBe(409);

    // 修改批阅后又可以改
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/review/reopen`, { version: 1 });
    expect((await call(webRequest(t, alice.auth, 'PATCH', `/api/web/annotations/${id}`, { body: 'z' }))).status).toBe(200);
    await submit(t, alice.auth, page.id, { version: 1, verdict: 'revise' });

    // 发布新版本后，已随批阅提交的旧版本批注只读，但可以标为已解决 / 取消（没提交过的会带进新版本，见「带到新版本」）
    await agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/db-daily-backup', revised(EXAMPLE_MD, 'v2'));
    const oldPatch = await call(webRequest(t, alice.auth, 'PATCH', `/api/web/annotations/${id}`, { body: 'w' }));
    expect(oldPatch.status).toBe(409);
    expect(oldPatch.body.error.code).toBe('version_conflict');
    expect((await call(webRequest(t, alice.auth, 'DELETE', `/api/web/annotations/${id}`))).status).toBe(409);
    const res = await call(webRequest(t, alice.auth, 'POST', `/api/web/annotations/${id}/resolve`, { resolved: true }));
    expect(res.body.annotation.status).toBe('resolved');
    const undo = await call(webRequest(t, alice.auth, 'POST', `/api/web/annotations/${id}/resolve`, { resolved: false }));
    expect(undo.body.annotation.status).toBe('open');
  });
});

describe('上一版的批注标为已解决', () => {
  it('当前版本的批注不能 resolve（409 annotation_not_previous）；旧版本的可以，已被取走也可以', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const block = blockIn(EXAMPLE_MD, '背景');
    const an = await annotate(t, alice.auth, page.id, { version: 1, block, body: '补充一下' });
    const id = an.body.annotation.id;
    const url = `/api/web/annotations/${id}/resolve`;

    const current = await call(webRequest(t, alice.auth, 'POST', url, { resolved: true }));
    expect(current.status).toBe(409);
    expect(current.body.error.code).toBe('annotation_not_previous');
    expect(t.deps.db.get<{ status: string }>('SELECT status FROM annotations WHERE id = ?', id)!.status).toBe('open');

    // 提交、被 Agent 取走、发布第 2 版之后，第 1 版的批注就是「上一版的批注」
    await submit(t, alice.auth, page.id, { version: 1, verdict: 'revise' });
    await agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${page.id}/review`);
    await agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${page.id}`, revised(EXAMPLE_MD, 'v2'));
    const ok = await call(webRequest(t, alice.auth, 'POST', url, { resolved: true }));
    expect(ok.status).toBe(200);
    expect(ok.body.annotation.status).toBe('resolved');
    const undo = await call(webRequest(t, alice.auth, 'POST', url, { resolved: false }));
    expect(undo.body.annotation.status).toBe('open');

    // 第 2 版上新写的批注同样不能 resolve
    const an2 = await annotate(t, alice.auth, page.id, { version: 2, block, body: '新的' });
    const cur2 = await call(webRequest(t, alice.auth, 'POST', `/api/web/annotations/${an2.body.annotation.id}/resolve`, { resolved: true }));
    expect(cur2.status).toBe(409);
  });
});

describe('移动、归档、恢复', () => {
  it('移动到同空间目录或根目录；归档 / 恢复只改 archived_at', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const folder = t.deps.db.get<{ id: string }>("SELECT id FROM folders WHERE path = '/基础设施'")!;
    const moved = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/move`, { folderId: folder.id }));
    expect(moved.status).toBe(200);
    expect(moved.body.page).toMatchObject({ folderId: folder.id, path: '/基础设施' });
    const toRoot = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/move`, { folderId: null }));
    expect(toRoot.body.page).toMatchObject({ folderId: null, path: '/' });
    const missing = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/move`, { folderId: 'fd_nope' }));
    expect(missing.status).toBe(404);

    await submit(t, alice.auth, page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    const archived = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/archive`));
    expect(archived.status).toBe(200);
    expect(archived.body.page.status).toBe('archived');
    expect(t.deps.db.get<{ status: string }>('SELECT status FROM pages')!.status).toBe('reviewed');
    const restored = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/restore`));
    expect(restored.body.page.status).toBe('reviewed');
  });
});
