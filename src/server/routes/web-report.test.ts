/**
 * 汇报（type: report）在网页接口上的行为：列表项的 type、?type= 筛选、counts / typeCounts、空间的 pendingReports，
 * 以及提交汇报一律按「已阅」（approve）存。
 */
import { describe, expect, it } from 'vitest';
import type { PageListResponse, SpaceDTO } from '../../shared/web-api';
import {
  EXAMPLE_MD,
  RECOMMENDED_ANSWERS,
  REPORT_MD,
  agentRequest,
  answer,
  call,
  publish,
  setup,
  submit,
  webRequest,
  withSlug,
  type Actor,
} from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

function tick(t: TestContext, ms = 1000): void {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
}

async function list(t: TestContext, a: Actor, query = ''): Promise<PageListResponse> {
  const r = await call(webRequest(t, a.auth, 'GET', `/api/web/spaces/${a.space.id}/pages${query}`));
  expect(r.status, query).toBe(200);
  return r.body as PageListResponse;
}

async function space(t: TestContext, a: Actor): Promise<SpaceDTO> {
  const one = (await call(webRequest(t, a.auth, 'GET', `/api/web/spaces/${a.space.id}`))).body.space as SpaceDTO;
  const all = (await call(webRequest(t, a.auth, 'GET', '/api/web/spaces'))).body.items as SpaceDTO[];
  expect(all.find((s) => s.id === a.space.id)).toEqual(one);
  return one;
}

/**
 * 方案 A（待批阅，/基础设施/备份）、方案 B（已批阅）、汇报 C（待阅，/汇报）、汇报 D（已阅）、汇报 E（已归档），从旧到新。
 */
async function seed(t: TestContext, a: Actor) {
  const ids: Record<'A' | 'B' | 'C' | 'D' | 'E', string> = { A: '', B: '', C: '', D: '', E: '' };
  const sources = {
    A: withSlug(EXAMPLE_MD, 'plan-a'),
    B: withSlug(EXAMPLE_MD, 'plan-b'),
    C: withSlug(REPORT_MD, 'report-c'),
    D: withSlug(REPORT_MD, 'report-d'),
    E: withSlug(REPORT_MD, 'report-e'),
  };
  for (const k of ['A', 'B', 'C', 'D', 'E'] as const) {
    tick(t);
    ids[k] = (await publish(t, a.key.secret, sources[k])).page.id;
  }
  tick(t);
  expect((await submit(t, a.auth, ids.B, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS })).status).toBe(200);
  tick(t);
  expect((await submit(t, a.auth, ids.D, { version: 1, verdict: 'approve' })).status).toBe(200);
  tick(t);
  expect((await call(webRequest(t, a.auth, 'POST', `/api/web/pages/${ids.E}/archive`))).status).toBe(200);
  return ids;
}

describe('GET /api/web/spaces/:spaceId/pages：type', () => {
  it('列表项总是带 type；?type= 筛选；counts 在 type 范围内算，typeCounts 在 status 范围内算', async () => {
    const { t, alice } = await setup();
    const ids = await seed(t, alice);

    const all = await list(t, alice);
    // 按发布时间从新到旧（提交不改顺序）
    expect(all.items.map((i) => [i.id, i.type])).toEqual([
      [ids.D, 'report'],
      [ids.C, 'report'],
      [ids.B, 'plan'],
      [ids.A, 'plan'],
    ]);
    expect(all.counts).toEqual({ all: 4, pending: 2, reviewed: 2, collected: 0, archived: 1 });
    expect(all.typeCounts).toEqual({ plan: 2, report: 2 });
    expect(await list(t, alice, '?type=all')).toEqual(all);

    const reports = await list(t, alice, '?type=report');
    expect(reports.items.map((i) => i.id)).toEqual([ids.D, ids.C]);
    expect(reports.counts).toEqual({ all: 2, pending: 1, reviewed: 1, collected: 0, archived: 1 });
    expect(reports.typeCounts).toEqual({ plan: 2, report: 2 });

    const pendingPlans = await list(t, alice, '?type=plan&status=pending');
    expect(pendingPlans.items.map((i) => i.id)).toEqual([ids.A]);
    expect(pendingPlans.counts).toEqual({ all: 2, pending: 1, reviewed: 1, collected: 0, archived: 0 });
    expect(pendingPlans.typeCounts).toEqual({ plan: 1, report: 1 });

    const archived = await list(t, alice, '?status=archived');
    expect(archived.items.map((i) => [i.id, i.type])).toEqual([[ids.E, 'report']]);
    expect(archived.typeCounts).toEqual({ plan: 0, report: 1 });
    expect((await list(t, alice, '?status=archived&type=report')).items.map((i) => i.id)).toEqual([ids.E]);
    const none = await list(t, alice, '?status=archived&type=plan');
    expect(none.items).toEqual([]);
    expect(none.counts).toEqual({ all: 2, pending: 1, reviewed: 1, collected: 0, archived: 0 });

    // 和 folderId 一起用：汇报都在 /汇报 下
    const folderId = reports.items[0]!.folderId!;
    const inFolder = await list(t, alice, `?folderId=${folderId}&type=report`);
    expect(inFolder.items.map((i) => i.id)).toEqual([ids.D, ids.C]);
    expect(inFolder.counts).toEqual({ all: 2, pending: 1, reviewed: 1, collected: 0, archived: 1 });
    expect(inFolder.typeCounts).toEqual({ plan: 0, report: 2 });
    expect((await list(t, alice, `?folderId=${folderId}&type=plan`)).items).toEqual([]);

    const bad = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?type=summary`));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'invalid_request', field: 'type' });
  });

  it('详情、提交、撤回、移动等返回的 page 也带 type（按当前版本）', async () => {
    const { t, alice } = await setup();
    const report = await publish(t, alice.key.secret, REPORT_MD);
    const detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${report.page.id}`));
    expect(detail.body.page.type).toBe('report');
    const plan = await publish(t, alice.key.secret, EXAMPLE_MD);
    expect((await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${plan.page.id}`))).body.page.type).toBe('plan');
    const moved = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${report.page.id}/move`, { folderId: null }));
    expect(moved.body.page).toMatchObject({ type: 'report', path: '/' });

    // 发一版方案：类型跟着当前版本变
    await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${report.page.id}`, withSlug(EXAMPLE_MD, 'report-pages')));
    expect((await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${report.page.id}`))).body.page.type).toBe('plan');
    expect((await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${report.page.id}?version=1`))).body.page.type).toBe('plan');
  });
});

describe('SpaceDTO.counts.pendingReports', () => {
  it('待处理里汇报的数量；pending 照旧包含汇报，已阅、已归档的不算', async () => {
    const { t, alice } = await setup();
    expect((await space(t, alice)).counts).toMatchObject({ pending: 0, pendingReports: 0 });
    const ids = await seed(t, alice);
    expect((await space(t, alice)).counts).toEqual({ pages: 4, pending: 2, pendingReports: 1, reviewed: 2, archived: 1, folders: 3, keys: 1, unseenNotes: 0 });

    tick(t);
    await submit(t, alice.auth, ids.C, { version: 1, verdict: 'approve' });
    expect((await space(t, alice)).counts).toMatchObject({ pending: 1, pendingReports: 0, reviewed: 3 });

    // 恢复归档的汇报：回到待阅
    await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${ids.E}/restore`));
    expect((await space(t, alice)).counts).toMatchObject({ pending: 2, pendingReports: 1 });

    // 别人的空间不算进来
    const other = await setup();
    await publish(other.t, other.bob.key.secret, REPORT_MD);
    expect((await space(other.t, other.alice)).counts.pendingReports).toBe(0);
    expect((await space(other.t, other.bob)).counts.pendingReports).toBe(1);
  });
});

describe('提交汇报', () => {
  it('一律按 approve 存：旧前端传 revise / reject、没写总评和批注、带了答案，都能提交', async () => {
    const { t, alice } = await setup();
    const cases = [
      { verdict: 'revise', comment: '' },
      { verdict: 'reject', comment: '' },
      { verdict: 'approve', comment: '', answers: { storage: answer(['s3']) } },
      { verdict: 'revise', comment: '看过了' },
    ] as const;
    for (const [i, body] of cases.entries()) {
      const slug = `report-${i}`;
      const page = await publish(t, alice.key.secret, withSlug(REPORT_MD, slug));
      const r = await submit(t, alice.auth, page.page.id, { version: 1, ...body });
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect(r.body.review).toMatchObject({ state: 'submitted', verdict: 'approve', answers: {}, comment: body.comment });
      expect(r.body.page).toMatchObject({ status: 'reviewed', type: 'report' });
      const result = await call(agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${slug}/review`));
      expect(result.body.review.verdict).toBe('acknowledged');
    }
  });

  it('草稿、撤回、批注接口不变；方案的提交规则不变', async () => {
    const { t, alice } = await setup();
    const report = await publish(t, alice.key.secret, REPORT_MD);
    const draft = await call(webRequest(t, alice.auth, 'PUT', `/api/web/pages/${report.page.id}/review/draft`, { version: 1, answers: {}, comment: '先写一半' }));
    expect(draft.status).toBe(200);
    expect(draft.body.review).toMatchObject({ state: 'draft', verdict: null, comment: '先写一半' });
    const submitted = await submit(t, alice.auth, report.page.id, { version: 1, verdict: 'approve', comment: '先写一半' });
    expect(submitted.body.review.verdict).toBe('approve');
    const again = await submit(t, alice.auth, report.page.id, { version: 1, verdict: 'approve' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('review_submitted');

    const plan = await publish(t, alice.key.secret, EXAMPLE_MD);
    const revise = await submit(t, alice.auth, plan.page.id, { version: 1, verdict: 'revise' });
    expect(revise.status).toBe(400);
    expect(revise.body.error.code).toBe('revise_needs_feedback');
    const reject = await submit(t, alice.auth, plan.page.id, { version: 1, verdict: 'reject' });
    expect(reject.body.error.code).toBe('comment_required');
    const approve = await submit(t, alice.auth, plan.page.id, { version: 1, verdict: 'approve' });
    expect(approve.body.error.code).toBe('required_unanswered');
  });
});
