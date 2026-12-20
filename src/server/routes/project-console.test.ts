/**
 * 项目控制台在接口上的行为：事项的 project、方案的 approval 出现在看板、页面对象、列表和事项详情里；
 * 硬边界动作一律由用户本人做；项目时间线（Agent API 和网页接口）把版本、state 和项目变化、进展、挂着的方案汇报和批阅串起来。
 * 网站只展示：这些接口都不改任何状态。
 */
import { describe, expect, it } from 'vitest';
import type { BoardResponse, PageDetailResponse, PageListResponse, ProjectTimelineResponse } from '../../shared/web-api';
import { EXAMPLE_MD, RECOMMENDED_ANSWERS, REPORT_MD, agentRequest, call, handOver, publish, setup, submit, webRequest, withSlug, type Actor } from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

function projectItem(opts: { state?: string; phase?: string; automation?: string; rev?: number; changes?: string } = {}): string {
  return [
    '---',
    'title: 支付网关切换',
    'type: item',
    'slug: pay',
    'summary: 新网关在测试环境联调',
    `state: ${opts.state ?? 'working'}`,
    'project:',
    `  phase: ${opts.phase ?? '方案评审'}`,
    '  env: [test-lane]',
    `  automation: ${opts.automation ?? 'assist'}`,
    '  allowed: [派 Worker]',
    '  manual: [合入主干]',
    `  policy_rev: ${opts.rev ?? 6}`,
    ...(opts.changes ? [`changes: ${opts.changes}`] : []),
    '---',
    '',
    '正文',
  ].join('\n');
}

/** 挂在 pay 上的一份方案（EXAMPLE_MD 的选择题），带 approval。 */
function approvalPlan(slug: string, approval: string): string {
  return withSlug(EXAMPLE_MD, slug).replace(/^slug: .*$/m, `slug: ${slug}\nitem: pay\napproval: ${approval}`);
}

function tick(t: TestContext, ms = 60_000): void {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
}

async function agentGet(t: TestContext, a: Actor, path: string) {
  return call(agentRequest(t, a.key.secret, 'GET', path));
}

async function webGet<T>(t: TestContext, a: Actor, path: string): Promise<T> {
  const r = await call(webRequest(t, a.auth, 'GET', path));
  expect(r.status, path).toBe(200);
  return r.body as T;
}

describe('事项的 project 和方案的 approval', () => {
  it('看板、页面对象、列表、事项详情都带上；硬边界动作的 executor 按 owner；没写的方案和以前一样', async () => {
    const { t, alice } = await setup();
    const item = await publish(t, alice.key.secret, projectItem());
    expect(item.warnings).toEqual([]);
    expect(item.page.project).toEqual({ phase: '方案评审', env: ['test-lane'], automation: 'assist', allowed: ['派 Worker'], manual: ['合入主干'], scope: null, policy_rev: '6' });
    tick(t);
    const merge = await publish(t, alice.key.secret, approvalPlan('pay-merge', '{ action: merge, target: "repo !12", executor: agent, risk: high }'));
    expect(merge.warnings.map((w: { code: string }) => w.code)).toEqual(['owner_only']);
    expect(merge.page.approval).toEqual({ action: 'merge', target: 'repo !12', executor: 'owner', risk: 'high', hard_boundary: true });
    tick(t);
    const deploy = await publish(t, alice.key.secret, approvalPlan('pay-test', '{ action: test_deploy, target: test-lane, risk: low }'));
    expect(deploy.page.approval).toMatchObject({ executor: 'agent', hard_boundary: false });
    tick(t);
    const plain = await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'plain'));
    expect(plain.page).not.toHaveProperty('approval');

    // Agent 的看板：事项带 project，pending_pages 每项带 approval，pending 数审批
    const board = (await agentGet(t, alice, '/api/v1/board')).body;
    const card = board.items[0];
    expect(card.project).toMatchObject({ phase: '方案评审', automation: 'assist', policy_rev: '6' });
    expect(card.pending_pages.map((p: { slug: string; approval: { executor: string } | null }) => [p.slug, p.approval?.executor ?? null])).toEqual([
      ['pay-merge', 'owner'],
      ['pay-test', 'agent'],
    ]);
    expect(board.pending).toEqual({ count: 3, reports: 0, approvals: 2, owner_actions: 1 });
    expect(board.next).toContain('1 份审批同意后要用户本人手动做');

    // 单个页面、列表
    expect((await agentGet(t, alice, '/api/v1/pages/pay')).body.page.project.phase).toBe('方案评审');
    expect((await agentGet(t, alice, '/api/v1/pages/pay-merge')).body.page.approval.executor).toBe('owner');
    const list = (await agentGet(t, alice, '/api/v1/pages?limit=10')).body.items as { slug: string; approval?: unknown; project?: unknown }[];
    expect(list.find((p) => p.slug === 'pay-merge')?.approval).toMatchObject({ action: 'merge' });
    expect(list.find((p) => p.slug === 'plain')).not.toHaveProperty('approval');
    expect(list.find((p) => p.slug === 'pay')?.project).toMatchObject({ automation: 'assist' });

    // 网页：看板、待处理列表、事项详情
    const web = await webGet<BoardResponse>(t, alice, `/api/web/spaces/${alice.space.id}/board`);
    expect(web.items[0]!.project).toMatchObject({ phase: '方案评审', policyRev: '6' });
    expect(web.items[0]!.pending.map((p) => p.approval?.action ?? null)).toEqual(['merge', 'test_deploy']);
    expect(web.pending).toMatchObject({ count: 3, approvals: 2, ownerActions: 1 });
    const pending = await webGet<PageListResponse>(t, alice, `/api/web/spaces/${alice.space.id}/pages?status=pending`);
    expect(pending.items.map((p) => [p.slug, p.approval?.executor ?? null])).toEqual([
      ['pay-merge', 'owner'],
      ['pay-test', 'agent'],
      ['plain', null],
    ]);
    const detail = await webGet<PageDetailResponse>(t, alice, `/api/web/pages/${item.page.id}`);
    expect(detail.live?.card.project?.automation).toBe('assist');
    expect(detail.live?.related.map((p) => p.approval?.hardBoundary ?? null)).toEqual([true, false]);
  });

  it('旧页面：没写 project 的事项 project 为 null；事项里写了不认识的字段照样能发（只给警告）', async () => {
    const { t, alice } = await setup();
    const r = await publish(t, alice.key.secret, projectItem().replace('type: item', 'type: item\nowner_note: 以后再说'));
    expect(r.warnings.map((w: { code: string }) => w.code)).toEqual(['unknown_field']);
    const old = await publish(t, alice.key.secret, ['---', 'title: 旧事项', 'type: item', 'slug: old', 'summary: s', 'state: waiting', '---', ''].join('\n'));
    expect(old.page.project).toBeNull();
    const board = (await agentGet(t, alice, '/api/v1/board')).body;
    expect(board.items.find((c: { slug: string }) => c.slug === 'old').project).toBeNull();
  });
});

describe('项目时间线', () => {
  async function story() {
    const { t, alice, bob } = await setup();
    const v1 = await publish(t, alice.key.secret, projectItem({ state: 'working' }));
    tick(t);
    // 第 2 版：state 和阶段、自动化等级、策略版本都变了
    const v2 = await call(
      agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/pay', projectItem({ state: 'needs_you', phase: '测试环境联调', automation: 'full', rev: 7, changes: '进入联调' })),
    );
    expect(v2.status).toBe(200);
    tick(t);
    const note = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/pay/notes', { text: '对账用例补了 2 条', links: [{ url: 'https://example.com/pr/1', label: 'PR 1' }] }));
    expect(note.status).toBe(201);
    tick(t);
    const plan = await publish(t, alice.key.secret, approvalPlan('pay-release', '{ action: prod_deploy, target: 生产, risk: high }'));
    tick(t);
    expect((await submit(t, alice.auth, plan.page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS })).status).toBe(200);
    tick(t);
    expect((await agentGet(t, alice, '/api/v1/pages/pay-release/review')).status).toBe(200);
    tick(t);
    const report = await publish(t, alice.key.secret, REPORT_MD.replace(/^slug: .*$/m, 'slug: pay-report\nitem: pay'));
    tick(t);
    expect((await submit(t, alice.auth, report.page.id, { version: 1, verdict: 'approve' })).status).toBe(200);
    tick(t);
    expect((await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${report.page.id}/archive`))).status).toBe(200);
    // 不相干的页面不进时间线
    await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, 'other'));
    return { t, alice, bob, item: v1, plan, report };
  }

  it('Agent API：新的在前，串起版本、state 和项目变化、进展、挂着的方案汇报的发布、结论、取走、归档', async () => {
    const { t, alice, plan, report } = await story();
    const r = await agentGet(t, alice, '/api/v1/pages/pay/timeline');
    expect(r.status).toBe(200);
    const kinds = (r.body.events as { kind: string }[]).map((e) => e.kind);
    expect(kinds).toEqual([
      'page_archived',
      'review_submitted',
      'page_published',
      'review_collected',
      'review_submitted',
      'page_published',
      'progress',
      'project_change',
      'state_change',
      'item_version',
      'project_change',
      'state_change',
      'item_version',
    ]);
    const ev = r.body.events as Record<string, any>[];
    expect(ev[1]).toMatchObject({ verdict: 'acknowledged', page: { id: report.page.id, type: 'report' } });
    expect(ev[4]).toMatchObject({ verdict: 'approve', page: { id: plan.page.id, slug: 'pay-release', url: `https://briefing.example.com/p/${plan.page.id}` } });
    expect(ev[5]).toMatchObject({ kind: 'page_published', approval: { action: 'prod_deploy', executor: 'owner', hard_boundary: true } });
    expect(ev[6]).toMatchObject({ detail: '对账用例补了 2 条', links: [{ url: 'https://example.com/pr/1', label: 'PR 1' }] });
    expect(ev[7]!.changed).toEqual([
      { field: 'phase', from: '方案评审', to: '测试环境联调' },
      { field: 'automation', from: '半自动', to: '全自动' },
      { field: 'policy_rev', from: '6', to: '7' },
    ]);
    expect(ev[8]).toMatchObject({ title: 'Agent 在做 → 等你', state: { from: 'working', to: 'needs_you' } });
    expect(ev[9]).toMatchObject({ title: '发布第 2 版', detail: '进入联调', version: 2 });
    expect(ev[12]).toMatchObject({ kind: 'item_version', title: '建立事项', version: 1 });
    expect(r.body.next_cursor).toBeNull();
    // 每条都有固定的几个字段
    for (const e of ev) for (const k of ['id', 'kind', 'at', 'title', 'detail', 'version']) expect(e, k).toHaveProperty(k);
  });

  it('翻页：limit 加 before，接着取更早的，不重不漏；游标写错 400', async () => {
    const { t, alice } = await setup().then(async (s) => {
      await publish(s.t, s.alice.key.secret, projectItem());
      for (let i = 0; i < 5; i++) {
        tick(s.t);
        await call(agentRequest(s.t, s.alice.key.secret, 'POST', '/api/v1/pages/pay/notes', { text: `进展 ${i}` }));
      }
      return s;
    });
    const all = (await agentGet(t, alice, '/api/v1/pages/pay/timeline')).body.events as { id: string }[];
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const q: string = cursor ? `?limit=3&before=${cursor}` : '?limit=3';
      const page = (await agentGet(t, alice, `/api/v1/pages/pay/timeline${q}`)).body;
      seen.push(...(page.events as { id: string }[]).map((e) => e.id));
      cursor = page.next_cursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(all.map((e) => e.id));
    expect((await agentGet(t, alice, '/api/v1/pages/pay/timeline?before=bad')).body.error.code).toBe('invalid_request');
    expect((await agentGet(t, alice, '/api/v1/pages/pay/timeline?limit=0')).status).toBe(400);
    expect((await agentGet(t, alice, '/api/v1/pages/pay/timeline?limit=201')).status).toBe(400);
  });

  it('只有事项有时间线：方案 400 not_item；别的空间的 404', async () => {
    const { t, alice, bob, plan } = await story();
    const r = await agentGet(t, alice, '/api/v1/pages/pay-release/timeline');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('not_item');
    expect(r.body.error.docs).toBe('https://briefing.example.com/agent-guide.md#project-timeline');
    expect((await agentGet(t, bob, '/api/v1/pages/pay/timeline')).status).toBe(404);
    expect((await call(webRequest(t, bob.auth, 'GET', `/api/web/pages/${plan.page.id}/timeline`))).status).toBe(404);
  });

  it('网页接口：同样的记录（camelCase 的 nextCursor），不改任何状态；按题先交的批次也在', async () => {
    const { t, alice } = await setup();
    const item = await publish(t, alice.key.secret, projectItem());
    tick(t);
    const plan = await publish(t, alice.key.secret, approvalPlan('pay-pick', '{ action: phase_change }'));
    tick(t);
    expect((await handOver(t, alice.auth, plan.page.id, { version: 1, ids: ['storage'], answers: RECOMMENDED_ANSWERS })).status).toBe(200);
    const before = (await agentGet(t, alice, '/api/v1/pages/pay-pick')).body.page.status;
    const web = await webGet<ProjectTimelineResponse>(t, alice, `/api/web/pages/${item.page.id}/timeline`);
    expect(web.nextCursor).toBeNull();
    expect(web.events.map((e) => e.kind)).toEqual(['review_batch', 'page_published', 'project_change', 'state_change', 'item_version']);
    expect(web.events[0]!.title).toContain('你先交了 1 题');
    expect(web.events[1]!.approval).toMatchObject({ action: 'phase_change', executor: 'agent', hardBoundary: false });
    expect((await agentGet(t, alice, '/api/v1/pages/pay-pick')).body.page.status).toBe(before);
  });
});
