/**
 * 没随批阅提交的批注和总评跟到新版本（服务端，走真实的网页接口和 Agent 接口）。
 * 判定：批注所在版本的批阅没有提交过（没有批阅记录或是草稿），就还没发给 Agent，会带进当前版本。
 */
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { AnnotationDTO, PageDetailResponse } from '../../shared/web-api';
import type { AnnotationRow } from '../auth/rows';
import { blockPlainText } from '../pages/carry';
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
  type Actor,
  type Json,
} from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

/** 下一版：背景一节开头加一段，后面的块号都往后挪一位。 */
function shifted(tag: string): string {
  return revised(EXAMPLE_MD, tag).replace('## 背景\n', `## 背景\n${tag} 先补一句说明。\n\n`);
}

/** 纯文本包含 text 的第一个块。 */
function blockWith(md: string, text: string): string {
  const b = parseBriefing(md).blocks.find((x) => blockPlainText(x).includes(text));
  if (!b) throw new Error(`找不到包含「${text}」的块`);
  return b.id;
}

async function detail(t: TestContext, a: Actor, pageId: string, version?: number): Promise<PageDetailResponse> {
  const r = await call(webRequest(t, a.auth, 'GET', `/api/web/pages/${pageId}${version ? `?version=${version}` : ''}`));
  expect(r.status).toBe(200);
  return r.body as PageDetailResponse;
}

function saveDraft(t: TestContext, a: Actor, pageId: string, body: { version: number; answers: Json; comment: string }) {
  return call(webRequest(t, a.auth, 'PUT', `/api/web/pages/${pageId}/review/draft`, body));
}

async function putVersion(t: TestContext, a: Actor, pageId: string, md: string): Promise<void> {
  const r = await call(agentRequest(t, a.key.secret, 'PUT', `/api/v1/pages/${pageId}`, md));
  expect(r.status).toBe(200);
  expect(r.body.changed).toBe(true);
}

function result(t: TestContext, a: Actor, pageId: string, query = '') {
  return call(agentRequest(t, a.key.secret, 'GET', `/api/v1/pages/${pageId}/review${query}`));
}

function row(t: TestContext, id: string): AnnotationRow {
  return t.deps.db.get<AnnotationRow>('SELECT * FROM annotations WHERE id = ?', id)!;
}

function later(t: TestContext): void {
  t.clock.now = new Date(t.clock.now.getTime() + 1000);
}

const ids = (list: AnnotationDTO[]) => list.map((a) => a.id);

describe('批注跟到新版本', () => {
  it('离线情形：v1 只存了草稿（答题、总评、疑问批注），Agent 发 v2 → 批注和总评跟到 v2，提交后 Agent 拿到', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const v1Answers = { storage: answer(['nas']), retention: answer(['o3']) };
    expect((await saveDraft(t, alice, page.id, { version: 1, answers: v1Answers, comment: '先把恢复演练做了' })).status).toBe(200);
    const an = await annotate(t, alice.auth, page.id, {
      version: 1,
      block: blockIn(EXAMPLE_MD, '背景'),
      quote: '目前没有任何备份',
      body: '多久能做完？',
      kind: 'question',
    });
    const id: string = an.body.annotation.id;
    later(t);
    const v2md = shifted('v2');
    await putVersion(t, alice, page.id, v2md);
    const b2 = blockWith(v2md, '目前没有任何备份');
    expect(b2).toBe('b3');

    const d = await detail(t, alice, page.id);
    expect(d.annotations).toHaveLength(1);
    expect(d.annotations[0]).toEqual({
      ...an.body.annotation,
      version: 2,
      fromVersion: 1,
      placement: 'quote',
      submitted: false,
      anchor: { type: 'text', block: b2, section: '背景', quote: { exact: '目前没有任何备份', prefix: '', suffix: '' } },
    });
    expect(d.previousAnnotations).toEqual([]);
    expect(d.previousReview).toMatchObject({ version: 1, comment: '先把恢复演练做了', submitted: false, answers: v1Answers });
    // 读详情只是现算，不写库；提交没成功时搬过的也随事务撤回
    expect(row(t, id).version).toBe(1);
    const failed = await submit(t, alice.auth, page.id, { version: 2, verdict: 'approve', answers: {}, comment: '' });
    expect(failed.body.error.code).toBe('required_unanswered');
    expect(row(t, id).version).toBe(1);

    const sub = await submit(t, alice.auth, page.id, {
      version: 2,
      verdict: 'approve',
      answers: d.previousReview!.answers,
      comment: d.previousReview!.comment,
    });
    expect(sub.status).toBe(200);
    const r = await result(t, alice, page.id);
    expect(r.status).toBe(200);
    expect(r.body.version).toBe(2);
    expect(r.body.review.comment).toBe('先把恢复演练做了');
    expect(r.body.review.annotations).toEqual([
      { id, kind: 'question', section: '背景', block: b2, quote: '目前没有任何备份', body: '多久能做完？', from_version: 1 },
    ]);
    expect(r.body.markdown).toContain(`1. [疑问] ${id}（「背景」一节，块 ${b2}，原文「目前没有任何备份」，写在第 1 版）\n   > 多久能做完？`);
    // 内部键不出现在给 Agent 的结果里
    expect(JSON.stringify(r.body)).not.toContain('carried');

    // 库里搬到了第 2 版，anchor 记下原始位置
    expect(row(t, id).version).toBe(2);
    expect(JSON.parse(row(t, id).anchor)).toEqual({
      type: 'text',
      block: b2,
      section: '背景',
      quote: { exact: '目前没有任何备份', prefix: '', suffix: '' },
      carried: { fromVersion: 1, fromBlock: 'b2', fromSection: '背景', placement: 'quote' },
    });
    // 提交后在第 2 版里是已随批阅提交的批注
    const after = await detail(t, alice, page.id);
    expect(after.annotations).toMatchObject([{ id, version: 2, fromVersion: 1, placement: 'quote', submitted: true }]);
  });

  it('正在批时 Agent 发了新版本：v2 上的「要求修改」批注带进 v3，只有它、没有总评也能以「要求修改」提交', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const v2md = revised(EXAMPLE_MD, 'v2');
    await putVersion(t, alice, page.id, v2md);
    const risk2 = blockIn(v2md, '风险', 'list');
    const an = await annotate(t, alice.auth, page.id, { version: 2, block: risk2, body: '凭据怎么轮换要写清楚', kind: 'change_request' });
    expect(an.status).toBe(201);
    const id: string = an.body.annotation.id;
    const v3md = shifted('v3');
    await putVersion(t, alice, page.id, v3md);

    const conflict = await submit(t, alice.auth, page.id, { version: 2, verdict: 'revise' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('version_conflict');

    const risk3 = blockIn(v3md, '风险', 'list');
    expect(risk3).not.toBe(risk2);
    const d3 = await detail(t, alice, page.id);
    expect(d3.annotations).toMatchObject([
      { id, version: 3, fromVersion: 2, placement: 'block', submitted: false, kind: 'change_request', anchor: { type: 'block', block: risk3, section: '风险' } },
    ]);
    expect(d3.previousAnnotations).toEqual([]);

    const sub = await submit(t, alice.auth, page.id, { version: 3, verdict: 'revise' });
    expect(sub.status).toBe(200);
    const r = await result(t, alice, page.id);
    expect(r.body.review.annotations).toEqual([
      { id, kind: 'change_request', section: '风险', block: risk3, quote: null, body: '凭据怎么轮换要写清楚', from_version: 2 },
    ]);
    expect(r.body.markdown).toContain(`[要求修改] ${id}（「风险」一节，块 ${risk3}，写在第 2 版）`);
  });

  it('提交后、Agent 取走前点了「修改批阅」，又写了新批注，Agent 发了新版本：撤回前后的批注都带进新版本', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const before = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: '撤回前写的' });
    expect((await submit(t, alice.auth, page.id, { version: 1, verdict: 'revise' })).status).toBe(200);
    expect((await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/review/reopen`, { version: 1 }))).status).toBe(200);
    later(t);
    const afterReopen = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '风险', 'list'), body: '撤回后写的' });
    later(t);
    await putVersion(t, alice, page.id, shifted('v2'));

    const d = await detail(t, alice, page.id);
    expect(ids(d.annotations)).toEqual([before.body.annotation.id, afterReopen.body.annotation.id]);
    expect(d.annotations.every((a) => a.version === 2 && a.fromVersion === 1 && !a.submitted)).toBe(true);
    expect(d.previousAnnotations).toEqual([]);
    // 第 1 版现在是草稿，Agent 从没取到过
    expect((await result(t, alice, page.id, '?version=1')).body.status).toBe('pending');

    expect((await submit(t, alice.auth, page.id, { version: 2, verdict: 'revise' })).status).toBe(200);
    const r = await result(t, alice, page.id);
    expect(r.body.review.annotations.map((a: Json) => [a.body, a.from_version])).toEqual([
      ['撤回前写的', 1],
      ['撤回后写的', 1],
    ]);
  });

  it('已随批阅提交的旧批注（Agent 还没取走就发了新版本）不搬不带：留在上一版的批注里，旧版本结果里有它，回复和标为已解决照旧', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const an = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), quote: '目前没有任何备份', body: '补上 Caddy' });
    const id: string = an.body.annotation.id;
    expect((await submit(t, alice.auth, page.id, { version: 1, verdict: 'revise' })).status).toBe(200);
    await putVersion(t, alice, page.id, shifted('v2'));

    const d2 = await detail(t, alice, page.id);
    expect(d2.annotations).toEqual([]);
    expect(d2.previousAnnotations).toMatchObject([
      { id, version: 1, fromVersion: 1, placement: null, submitted: true, anchor: { block: 'b2', section: '背景' } },
    ]);
    // Agent 用 ?version=1 还能取到旧版本的结果，里面有它
    const old = await result(t, alice, page.id, '?version=1');
    expect(old.body.status).toBe('collected');
    expect(old.body.review.annotations).toMatchObject([{ id, block: 'b2', from_version: 1 }]);

    // 提交第 2 版不会把它搬走
    expect((await submit(t, alice.auth, page.id, { version: 2, verdict: 'approve', answers: RECOMMENDED_ANSWERS })).status).toBe(200);
    expect(row(t, id).version).toBe(1);
    expect((await result(t, alice, page.id)).body.review.annotations).toEqual([]);

    // Agent 在第 3 版里回复，侧栏照旧显示回复
    await putVersion(
      t,
      alice,
      page.id,
      shifted('v3').replace('recommendation:', `replies:\n  - { annotation: ${id}, reply: "已补上" }\nrecommendation:`),
    );
    const d3 = await detail(t, alice, page.id);
    expect(d3.annotations).toEqual([]);
    expect(d3.previousAnnotations).toMatchObject([{ id, version: 1, submitted: true, agentReply: '已补上', agentReplyVersion: 3 }]);
    const resolved = await call(webRequest(t, alice.auth, 'POST', `/api/web/annotations/${id}/resolve`, { resolved: true }));
    expect(resolved.status).toBe(200);
    expect(resolved.body.annotation).toMatchObject({ id, status: 'resolved', version: 1, submitted: true });
    expect((await detail(t, alice, page.id)).previousAnnotations).toEqual([]);
  });

  it('线上旧数据：v1 草稿里的批注、v2 当年已提交但没带上它 → Agent 发 v3 后带进 v3；v2 已提交时它在上一版的批注里、不能改', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    await saveDraft(t, alice, page.id, { version: 1, answers: {}, comment: '' });
    const an = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), quote: '目前没有任何备份', body: '旧程序丢下的' });
    const id: string = an.body.annotation.id;
    await putVersion(t, alice, page.id, revised(EXAMPLE_MD, 'v2'));
    // 模拟旧程序：直接在库里造第 2 版的已提交批阅，不搬第 1 版的批注
    const now = t.deps.now().toISOString();
    t.deps.db.run(
      `INSERT INTO reviews (id, page_id, version, state, verdict, comment, answers, updated_at, submitted_at)
       VALUES ('rv_legacy', ?, 2, 'submitted', 'approve', '', '{}', ?, ?)`,
      page.id,
      now,
      now,
    );
    t.deps.db.run(`UPDATE pages SET status = 'reviewed' WHERE id = ?`, page.id);

    const d2 = await detail(t, alice, page.id);
    expect(d2.annotations).toEqual([]);
    expect(d2.previousAnnotations).toMatchObject([{ id, version: 1, submitted: false }]);
    // 第 2 版已提交：没能带进来的不能改、不能删
    const patch = await call(webRequest(t, alice.auth, 'PATCH', `/api/web/annotations/${id}`, { body: 'x' }));
    expect(patch.status).toBe(409);
    expect(patch.body.error.code).toBe('review_submitted');
    expect((await call(webRequest(t, alice.auth, 'DELETE', `/api/web/annotations/${id}`))).status).toBe(409);

    await putVersion(t, alice, page.id, shifted('v3'));
    const d3 = await detail(t, alice, page.id);
    expect(d3.annotations).toMatchObject([{ id, version: 3, fromVersion: 1, placement: 'quote', submitted: false, anchor: { block: 'b3' } }]);
    expect(d3.previousAnnotations).toEqual([]);
  });

  it('带进来还没搬的批注能改能删（当前版本未提交时）；查看 v1 时显示已带到当前版本，提交后再看 v1 仍按原位置列出', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const bg1 = blockIn(EXAMPLE_MD, '背景');
    const keep = await annotate(t, alice.auth, page.id, { version: 1, block: bg1, quote: '目前没有任何备份', body: '原来的话' });
    const drop = await annotate(t, alice.auth, page.id, { version: 1, block: bg1, body: '删掉我' });
    const id: string = keep.body.annotation.id;
    await putVersion(t, alice, page.id, shifted('v2'));

    const patched = await call(webRequest(t, alice.auth, 'PATCH', `/api/web/annotations/${id}`, { body: '改过的话', kind: 'change_request' }));
    expect(patched.status).toBe(200);
    expect(patched.body.annotation).toMatchObject({
      id,
      body: '改过的话',
      kind: 'change_request',
      version: 2,
      fromVersion: 1,
      placement: 'quote',
      submitted: false,
      anchor: { type: 'text', block: 'b3', section: '背景' },
    });
    expect(row(t, id).version).toBe(1); // 改内容不搬行
    const del = await call(webRequest(t, alice.auth, 'DELETE', `/api/web/annotations/${drop.body.annotation.id}`));
    expect(del.status).toBe(200);
    expect(row(t, drop.body.annotation.id)).toBeUndefined();

    // 查看第 1 版：写在第 1 版的批注显示已带到第 2 版，锚点按第 1 版
    const v1 = await detail(t, alice, page.id, 1);
    expect(v1.annotations).toMatchObject([
      { id, version: 2, fromVersion: 1, submitted: false, body: '改过的话', anchor: { type: 'text', block: bg1, section: '背景' } },
    ]);

    expect((await submit(t, alice.auth, page.id, { version: 2, verdict: 'revise' })).status).toBe(200);
    expect(row(t, id).version).toBe(2);
    const patchAfter = await call(webRequest(t, alice.auth, 'PATCH', `/api/web/annotations/${id}`, { body: 'y' }));
    expect(patchAfter.status).toBe(409);
    expect(patchAfter.body.error.code).toBe('review_submitted');
    expect((await call(webRequest(t, alice.auth, 'DELETE', `/api/web/annotations/${id}`))).status).toBe(409);

    // 提交后再看第 1 版：仍列出它，按原来的块和章节定位，已随第 2 版提交
    const v1After = await detail(t, alice, page.id, 1);
    expect(v1After.annotations).toMatchObject([
      { id, version: 2, fromVersion: 1, placement: 'quote', submitted: true, anchor: { type: 'text', block: bg1, section: '背景', quote: { exact: '目前没有任何备份' } } },
    ]);
    expect(v1After.previousAnnotations).toEqual([]);
    expect(v1After.previousReview).toBeNull();
    // 第 2 版里按新位置
    expect((await detail(t, alice, page.id, 2)).annotations).toMatchObject([{ id, version: 2, anchor: { block: 'b3' } }]);
  });

  it('连续跨版本都没提交：v1 写（没有批阅记录）、v2 没打开、v3 才提交，from_version 是 1；v3 撤回后 Agent 发 v4、v4 提交，仍是 1', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const an = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '风险', 'list'), body: '整段再想想' });
    const id: string = an.body.annotation.id;
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reviews')!.n).toBe(0);
    await putVersion(t, alice, page.id, revised(EXAMPLE_MD, 'v2'));
    await putVersion(t, alice, page.id, shifted('v3'));

    expect((await submit(t, alice.auth, page.id, { version: 3, verdict: 'approve', answers: RECOMMENDED_ANSWERS })).status).toBe(200);
    const r3 = await result(t, alice, page.id, '?peek=true');
    expect(r3.body.review.annotations).toMatchObject([{ id, block: 'b15', section: '风险', from_version: 1 }]);
    expect(r3.body.markdown).toContain('写在第 1 版');

    // 撤回第 3 版、Agent 发第 4 版（风险一节整段改写，只能挂到同名章节）
    expect((await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/review/reopen`, { version: 3 }))).status).toBe(200);
    const v4md = shifted('v4').replace('- 对象存储的访问凭据要放在服务器上。', '- 凭据改放到 KMS。');
    await putVersion(t, alice, page.id, v4md);
    const d4 = await detail(t, alice, page.id);
    expect(d4.annotations).toMatchObject([{ id, version: 4, fromVersion: 1, placement: 'section', anchor: { type: 'block', block: 'b14', section: '风险' } }]);

    expect((await submit(t, alice.auth, page.id, { version: 4, verdict: 'approve', answers: RECOMMENDED_ANSWERS })).status).toBe(200);
    const r4 = await result(t, alice, page.id);
    expect(r4.body.review.annotations).toEqual([
      { id, kind: 'comment', section: '风险', block: 'b14', quote: null, body: '整段再想想', from_version: 1 },
    ]);
    expect(r4.body.markdown).toContain(`（「风险」一节，块 b14，写在第 1 版，原文在这一版里没找到，挂在这一节）`);
    // 再搬时原始位置不变
    expect(JSON.parse(row(t, id).anchor).carried).toEqual({ fromVersion: 1, fromBlock: 'b14', fromSection: '风险', placement: 'section' });
  });

  it('旧前端（不认识新字段）：带进来的批注当普通批注改、删，存草稿和提交都正常；整页的批注照样交给 Agent', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const onBg = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), quote: '目前没有任何备份', body: '背景这句' });
    later(t);
    const onRisk = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '风险', 'list'), body: '风险这段', kind: 'question' });
    later(t);
    const extra = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '下一步'), body: '这条会删掉' });
    // 第 2 版：背景一段重写（挂到同名章节），风险一节整个删掉（挂整页）
    const v2md = revised(EXAMPLE_MD, 'v2')
      .replace(/## 背景\n.*\n/, '## 背景\n两个服务都还没有备份。\n')
      .replace(/## 风险\n.*\n\n/, '');
    await putVersion(t, alice, page.id, v2md);

    const d = await detail(t, alice, page.id);
    expect(d.annotations).toMatchObject([
      { id: onBg.body.annotation.id, version: 2, placement: 'section', anchor: { block: 'b1', section: '背景' } },
      { id: onRisk.body.annotation.id, version: 2, placement: 'page', anchor: { type: 'block', block: '', section: null } },
      { id: extra.body.annotation.id, version: 2, placement: 'block' },
    ]);

    // 旧前端会发的请求：PATCH body / kind、DELETE、不带 carriedFrom 的 answers 存草稿和提交
    const p1 = await call(webRequest(t, alice.auth, 'PATCH', `/api/web/annotations/${onRisk.body.annotation.id}`, { body: '风险这段（改）' }));
    expect(p1.status).toBe(200);
    const p2 = await call(webRequest(t, alice.auth, 'PATCH', `/api/web/annotations/${onBg.body.annotation.id}`, { kind: 'change_request' }));
    expect(p2.status).toBe(200);
    expect((await call(webRequest(t, alice.auth, 'DELETE', `/api/web/annotations/${extra.body.annotation.id}`))).status).toBe(200);
    const saved = await saveDraft(t, alice, page.id, { version: 2, answers: { storage: answer(['s3']) }, comment: '' });
    expect(saved.status).toBe(200);
    expect(saved.body.review.answers).toEqual({ storage: answer(['s3']) });
    expect((await submit(t, alice.auth, page.id, { version: 2, verdict: 'revise', answers: { storage: answer(['s3']) } })).status).toBe(200);

    const r = await result(t, alice, page.id);
    expect(r.body.review.annotations).toEqual([
      { id: onBg.body.annotation.id, kind: 'change_request', section: '背景', block: 'b1', quote: '目前没有任何备份', body: '背景这句', from_version: 1 },
      { id: onRisk.body.annotation.id, kind: 'question', section: null, block: '', quote: null, body: '风险这段（改）', from_version: 1 },
    ]);
    const md: string = r.body.markdown;
    expect(md).toContain(`1. [要求修改] ${onBg.body.annotation.id}（「背景」一节，块 b1，原文「目前没有任何备份」，写在第 1 版，原文在这一版里没找到，挂在这一节）`);
    expect(md).toContain(`2. [疑问] ${onRisk.body.annotation.id}（整页，写在第 1 版，原文在这一版里没找到）\n   > 风险这段（改）`);
    expect(JSON.stringify(r.body)).not.toContain('carried');
  });
});

describe('previousReview', () => {
  it('当前版本已有批阅时也返回；那一版已提交时 comment 为空；decisions 带题干、推荐和选项名；查看旧版本时为 null', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    await submit(t, alice.auth, page.id, { version: 1, verdict: 'revise', answers: RECOMMENDED_ANSWERS, comment: '已经发给 Agent 的总评' });
    await putVersion(t, alice, page.id, revised(EXAMPLE_MD, 'v2'));
    await saveDraft(t, alice, page.id, { version: 2, answers: {}, comment: 'v2 的草稿' });

    const d = await detail(t, alice, page.id);
    expect(d.review).toMatchObject({ version: 2, state: 'draft' });
    expect(d.previousReview).toEqual({
      version: 1,
      answers: RECOMMENDED_ANSWERS,
      comment: '',
      submitted: true,
      decisions: {
        storage: { question: '备份存到哪里？', recommended: ['s3'], options: { s3: '对象存储（S3 兼容）', nas: '家里的 NAS', disk: '服务器上另一块盘' } },
        retention: { question: '备份保留多久？', recommended: ['o2'], options: { o1: '7 天', o2: '30 天', o3: '90 天' } },
        notify: { question: '备份失败时怎么通知你？', recommended: ['o1'], options: { o1: '发邮件', o2: '在这个空间建一个待批阅页面', o3: '不用通知，我每周自己看日志' } },
        extra: { question: '还有其他要一起备份的文件吗？', recommended: [], options: {} },
      },
    });
    expect((await detail(t, alice, page.id, 1)).previousReview).toBeNull();

    // 那一版没提交（草稿）时带上总评；题干是那一版的（第 3 版换了题干，这里仍是第 2 版的）
    await putVersion(t, alice, page.id, revised(EXAMPLE_MD, 'v3').replace('question: 备份存到哪里？', 'question: 日志存到哪里？'));
    const d3 = await detail(t, alice, page.id);
    expect(d3.previousReview).toMatchObject({ version: 2, comment: 'v2 的草稿', submitted: false, decisions: { storage: { question: '备份存到哪里？' } } });
    expect(parseBriefing(d3.version.source).decisions.find((x) => x.id === 'storage')?.question).toBe('日志存到哪里？');
  });
});

describe('答案里的 carriedFrom', () => {
  it('存草稿后读详情能拿回来；非法值 400；提交后给 Agent 的结果里没有', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    await putVersion(t, alice, page.id, revised(EXAMPLE_MD, 'v2'));
    const carriedAnswers = { storage: answer(['s3'], { carriedFrom: 1 }), retention: answer(['o2'], { carriedFrom: null }) };
    const saved = await saveDraft(t, alice, page.id, { version: 2, answers: carriedAnswers, comment: '' });
    expect(saved.status).toBe(200);
    expect(saved.body.review.answers).toEqual(carriedAnswers);
    expect((await detail(t, alice, page.id)).review!.answers).toEqual(carriedAnswers);

    for (const bad of [0, -1, 1.5, 'x', '1']) {
      const r = await saveDraft(t, alice, page.id, { version: 2, answers: { storage: { ...answer(['s3']), carriedFrom: bad } }, comment: '' });
      expect(r.status).toBe(400);
    }

    expect((await submit(t, alice.auth, page.id, { version: 2, verdict: 'approve', answers: carriedAnswers })).status).toBe(200);
    const r = await result(t, alice, page.id);
    expect(r.body.review.decisions.find((d: Json) => d.id === 'storage')).toMatchObject({ answer: ['s3'], followed_recommendation: true });
    const text = JSON.stringify(r.body);
    expect(text).not.toContain('carriedFrom');
    expect(text).not.toContain('carried');
  });

  it('拿着读出来的旧行去改：批注已经随提交搬走、被 Agent 取走时，改、删、标为已解决都按库里现在的样子判断（409）', async () => {
    const { updateAnnotation, deleteAnnotation, resolveAnnotation } = await import('../pages/annotations');
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const an = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: 'v1 的批注' });
    const stale = row(t, an.body.annotation.id);
    await putVersion(t, alice, page.id, shifted('v2'));
    later(t);
    expect((await submit(t, alice.auth, page.id, { version: 2, verdict: 'approve', answers: RECOMMENDED_ANSWERS })).status).toBe(200);
    expect((await result(t, alice, page.id)).body.status).toBe('collected');
    await putVersion(t, alice, page.id, shifted('v3'));
    // 旧行的 version 还是 1，看起来像「等着带进 v3」；库里它已经是 v2 的、被取走了
    expect(row(t, stale.id).version).toBe(2);
    expect(() => updateAnnotation(t.deps, stale, { body: '偷偷改掉' })).toThrow(/已经提交|不能再修改|第 2 版/);
    expect(() => deleteAnnotation(t.deps, stale)).toThrow(/已经提交|不能再修改|第 2 版/);
    expect(row(t, stale.id).body).toBe('v1 的批注');
    // 标为已解决是给「上一版的批注」用的，v2 现在就是上一版，可以；旧行里的版本号不影响判断
    expect(resolveAnnotation(t.deps, stale, true).status).toBe('resolved');
  });

  it('Agent 已经回复过的批注（用 peek 看过结果、用户又撤回了提交）算交给过 Agent，不再带进新版本', async () => {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const an = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: 'v1 的批注' });
    const id = an.body.annotation.id as string;
    expect((await submit(t, alice.auth, page.id, { version: 1, verdict: 'revise', answers: RECOMMENDED_ANSWERS })).status).toBe(200);
    expect((await result(t, alice, page.id, '?peek=true')).body.review.annotations.map((a: Json) => a.id)).toEqual([id]);
    expect((await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${page.id}/review/reopen`, { version: 1 }))).status).toBe(200);
    await putVersion(t, alice, page.id, shifted('v2').replace('recommendation:', `replies:\n  - { annotation: ${id}, reply: "看到了" }\nrecommendation:`));
    const d = await detail(t, alice, page.id);
    expect(ids(d.annotations)).not.toContain(id);
    const prev = d.previousAnnotations.find((a) => a.id === id)!;
    expect(prev).toMatchObject({ submitted: true, agentReply: '看到了', version: 1 });
  });
});


describe('页面停在旧版本时改、删、标为已解决（pageVersion）', () => {
  /**
   * v1 写一条、随 v1 提交并被取走（上一版的批注，可以标为已解决）；v2 写一条、v2 没提交（带进 v3）；v3 上再写一条，
   * 页面停在 v3 时 Agent 发了 v4。
   */
  async function staleAtV3() {
    const { t, alice } = await setup();
    const { page } = await publish(t, alice.key.secret);
    const sent = await annotate(t, alice.auth, page.id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: '随 v1 提交的' });
    expect((await submit(t, alice.auth, page.id, { version: 1, verdict: 'revise' })).status).toBe(200);
    expect((await result(t, alice, page.id)).body.status).toBe('collected');
    await putVersion(t, alice, page.id, revised(EXAMPLE_MD, 'v2'));
    const carried = await annotate(t, alice.auth, page.id, { version: 2, block: blockIn(EXAMPLE_MD, '风险', 'list'), body: 'v2 写的、带进 v3' });
    later(t);
    await putVersion(t, alice, page.id, revised(EXAMPLE_MD, 'v3'));
    const own = await annotate(t, alice.auth, page.id, { version: 3, block: blockIn(EXAMPLE_MD, '下一步'), body: 'v3 写的' });
    const d3 = await detail(t, alice, page.id);
    expect(d3.annotations).toMatchObject([
      { id: carried.body.annotation.id, version: 3, fromVersion: 2, submitted: false },
      { id: own.body.annotation.id, version: 3, fromVersion: 3, submitted: false },
    ]);
    expect(ids(d3.previousAnnotations)).toEqual([sent.body.annotation.id]);
    later(t);
    await putVersion(t, alice, page.id, revised(EXAMPLE_MD, 'v4'));
    return {
      t,
      alice,
      page,
      ids: { sent: sent.body.annotation.id as string, carried: carried.body.annotation.id as string, own: own.body.annotation.id as string },
    };
  }

  const patch = (t: TestContext, a: Actor, id: string, body: Json) => call(webRequest(t, a.auth, 'PATCH', `/api/web/annotations/${id}`, body));
  const del = (t: TestContext, a: Actor, id: string, query = '') => call(webRequest(t, a.auth, 'DELETE', `/api/web/annotations/${id}${query}`));
  const resolve = (t: TestContext, a: Actor, id: string, body: Json) => call(webRequest(t, a.auth, 'POST', `/api/web/annotations/${id}/resolve`, body));

  function expectVersionConflict(r: { status: number; body: Json }): void {
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({
      code: 'version_conflict',
      message: 'Agent 已经发布了第 4 版，第 3 版不能再修改',
      hint: '刷新页面查看最新版本',
    });
    expect(r.body.currentVersion).toBe(4);
  }

  it('带过来的、停在的那一版上写的，改、删都是 409 version_conflict；上一版的批注标为已解决也是；新建本来就是', async () => {
    const { t, alice, page, ids: id } = await staleAtV3();
    for (const which of [id.carried, id.own]) {
      expectVersionConflict(await patch(t, alice, which, { body: '停在 v3 时改', pageVersion: 3 }));
      expectVersionConflict(await patch(t, alice, which, { kind: 'question', pageVersion: 3 }));
      expectVersionConflict(await del(t, alice, which, '?pageVersion=3'));
    }
    expectVersionConflict(await resolve(t, alice, id.sent, { resolved: true, pageVersion: 3 }));
    expectVersionConflict(await annotate(t, alice.auth, page.id, { version: 3, block: blockIn(EXAMPLE_MD, '背景'), body: '停在 v3 时新建' }));

    // 什么都没改
    expect(row(t, id.carried)).toMatchObject({ version: 2, body: 'v2 写的、带进 v3', kind: 'comment' });
    expect(row(t, id.own)).toMatchObject({ version: 3, body: 'v3 写的', kind: 'comment' });
    expect(row(t, id.sent).status).toBe('open');
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM annotations')!.n).toBe(3);
  });

  it('刷新到最新版本后（pageVersion 是当前版本）照常能改、删、标为已解决', async () => {
    const { t, alice, page, ids: id } = await staleAtV3();
    const p1 = await patch(t, alice, id.carried, { body: '在 v4 上改', pageVersion: 4 });
    expect(p1.status).toBe(200);
    expect(p1.body.annotation).toMatchObject({ id: id.carried, body: '在 v4 上改', version: 4, fromVersion: 2, submitted: false });
    const p2 = await patch(t, alice, id.own, { kind: 'change_request', pageVersion: 4 });
    expect(p2.status).toBe(200);
    expect(p2.body.annotation).toMatchObject({ id: id.own, kind: 'change_request', version: 4, fromVersion: 3 });
    expect((await del(t, alice, id.own, '?pageVersion=4')).status).toBe(200);
    expect(row(t, id.own)).toBeUndefined();
    const r = await resolve(t, alice, id.sent, { resolved: true, pageVersion: 4 });
    expect(r.status).toBe(200);
    expect(r.body.annotation).toMatchObject({ id: id.sent, status: 'resolved' });
    // pageVersion 对了，其余规则照旧：当前版本的批注不能标为已解决
    const own4 = await annotate(t, alice.auth, page.id, { version: 4, block: blockIn(EXAMPLE_MD, '背景'), body: 'v4 写的' });
    const notPrev = await resolve(t, alice, own4.body.annotation.id, { resolved: true, pageVersion: 4 });
    expect(notPrev.status).toBe(409);
    expect(notPrev.body.error.code).toBe('annotation_not_previous');
  });

  it('不传 pageVersion（缓存的旧前端）时和以前一样：按批注本身判断，停在旧版本也改得动', async () => {
    const { t, alice, ids: id } = await staleAtV3();
    expect((await patch(t, alice, id.carried, { body: '旧前端改' })).status).toBe(200);
    expect((await patch(t, alice, id.own, { body: '旧前端改' })).status).toBe(200);
    expect((await del(t, alice, id.own)).status).toBe(200);
    expect((await del(t, alice, id.carried, '?pageVersion=')).status).toBe(200);
    expect((await resolve(t, alice, id.sent, { resolved: true })).status).toBe(200);
  });

  it('pageVersion 不合法时 400', async () => {
    const { t, alice, ids: id } = await staleAtV3();
    for (const bad of [0, -1, 1.5, '4', null]) {
      const r = await patch(t, alice, id.own, { body: 'x', pageVersion: bad });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatchObject({ code: 'invalid_request', field: 'pageVersion' });
      expect((await resolve(t, alice, id.sent, { resolved: true, pageVersion: bad })).status).toBe(400);
    }
    for (const bad of ['abc', '0', '-1', '1.5']) {
      const r = await del(t, alice, id.own, `?pageVersion=${bad}`);
      expect(r.status).toBe(400);
      expect(r.body.error).toMatchObject({ code: 'invalid_request', field: 'pageVersion' });
    }
    expect(row(t, id.own).body).toBe('v3 写的');
  });
});
