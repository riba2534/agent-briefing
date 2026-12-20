/**
 * 说明文档的 #project、#approval、#project-timeline 和 OpenAPI、/llms.txt 跟真实行为同步：
 * 示例能零警告解析、响应示例的字段和真实响应一致、错误码和警告都写了。
 */
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import { EXAMPLE_MD, agentRequest, call, publish, setup, withSlug, type Json } from '../pages/test-fixtures';

const BASE = 'https://briefing.example.com';
const keys = (o: Json) => Object.keys(o).sort();

/** {#anchor} 小节的正文：从这个标题到下一个带锚点的标题。 */
function sectionOf(guide: string, anchor: string): string {
  const start = guide.search(new RegExp(`^#{2,3} .*\\{#${anchor}\\}$`, 'm'));
  expect(start, `#${anchor}`).toBeGreaterThanOrEqual(0);
  const bodyStart = guide.indexOf('\n', start) + 1;
  const end = guide.slice(bodyStart).search(/^#{2,3} .*\{#[a-z-]+\}$/m);
  return guide.slice(start, end < 0 ? undefined : bodyStart + end);
}

const fenced = (section: string, lang: string) => [...section.matchAll(new RegExp(`\`\`\`${lang}\\n([\\s\\S]*?)\\n\`\`\``, 'g'))].map((m) => m[1]!);
const markdownExamples = (section: string) => [...section.matchAll(/````markdown\n([\s\S]*?)\n````/g)].map((m) => m[1]!);

describe('说明文档：项目、审批、项目时间线', () => {
  it('#project 的完整示例零警告，#approval 的写法按硬边界解析；字段表和警告都写了', async () => {
    const { t } = await setup();
    const guide = await (await t.app.request('/agent-guide.md')).text();
    const project = sectionOf(guide, 'project');
    const [md] = markdownExamples(project);
    const r = parseBriefing(`${md}\n`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.frontMatter?.type).toBe('item');
    expect(r.frontMatter?.project).toMatchObject({ automation: 'full', policyRev: '7' });
    for (const f of ['phase', 'env', 'automation', 'allowed', 'manual', 'scope', 'policy_rev']) expect(project, f).toContain(`\`${f}\``);
    expect(project).toContain('展示副本');

    const approval = sectionOf(guide, 'approval');
    const [yaml] = fenced(approval, 'yaml');
    const plan = parseBriefing(`---\ntitle: t\nsummary: s\n${yaml}\n---\n\n正文\n`);
    expect(plan.errors).toEqual([]);
    expect(plan.warnings).toEqual([]);
    expect(plan.frontMatter?.approval).toMatchObject({ action: 'prod_deploy', executor: 'owner', hardBoundary: true });
    for (const a of ['merge', 'release', 'prod_deploy', 'prod_write', 'permission', 'new_agent']) expect(approval, a).toContain(`\`${a}\``);
    expect(approval).toContain('owner_only');
    expect(approval).toContain('不要自己执行');

    // 字段总表、事项的字段表、错误和警告
    expect(sectionOf(guide, 'front-matter')).toContain('| `project` |');
    expect(sectionOf(guide, 'front-matter')).toContain('| `approval` |');
    expect(sectionOf(guide, 'item')).toContain('| `project` |');
    const errors = sectionOf(guide, 'errors');
    expect(errors).toContain('`not_item`');
    expect(errors).toContain('`owner_only`');
  });

  it('#project-timeline 和 #board 的响应示例和真实响应的字段一致；接口表、/llms.txt、/openapi.json 同步', async () => {
    const { t, alice } = await setup();
    const guide = await (await t.app.request('/agent-guide.md')).text();
    const [md] = markdownExamples(sectionOf(guide, 'project'));
    await publish(t, alice.key.secret, md!);
    await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/payment-gateway/notes', { text: '对账用例补完了', links: [{ url: 'https://example.com/pr/2', label: 'PR' }] }));
    await publish(
      t,
      alice.key.secret,
      withSlug(EXAMPLE_MD, 'gateway-release').replace(/^slug: .*$/m, 'slug: gateway-release\nitem: payment-gateway\napproval: { action: test_deploy, target: 测试机, risk: low }'),
    );
    const real = (await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/payment-gateway/timeline'))).body;

    const section = sectionOf(guide, 'project-timeline');
    const [example] = fenced(section, 'json').map((s) => JSON.parse(s) as Json);
    expect(keys(example)).toEqual(keys(real));
    // 同一种记录，示例和真实响应的字段一样
    const byKind = (events: Json[], kind: string) => events.find((e) => e.kind === kind);
    for (const kind of ['item_version', 'project_change']) expect(keys(byKind(example.events, kind)), kind).toEqual(keys(byKind(real.events, kind)));
    expect(keys(byKind(example.events, 'review_submitted').page)).toEqual(keys(byKind(real.events, 'page_published').page));
    // 示例里的游标是真的游标格式：能原样传回去
    expect((await call(agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/payment-gateway/timeline?before=${example.next_cursor}`))).status).toBe(200);

    // 看板示例：项目信息、审批信息的字段和真实的一样
    const board = (await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/board'))).body;
    const boardSection = sectionOf(guide, 'board');
    const [boardExample] = fenced(boardSection, 'json').map((s) => JSON.parse(s) as Json);
    expect(keys(boardExample.items[0].pending_pages[0].approval)).toEqual(keys(board.items[0].pending_pages[0].approval));
    expect(keys(boardExample.pending)).toEqual(keys(board.pending));

    expect(sectionOf(guide, 'api')).toContain('| `GET /api/v1/pages/{ref}/timeline[?limit=&before=]` |');
    const llms = await (await t.app.request('/llms.txt')).text();
    for (const a of ['project', 'approval', 'project-timeline']) expect(llms).toContain(`${BASE}/agent-guide.md#${a}`);

    const doc = JSON.parse(await (await t.app.request('/openapi.json')).text()) as Json;
    expect(Object.keys(doc.paths['/api/v1/pages/{ref}/timeline'])).toEqual(['get']);
    const schemas = doc.components.schemas;
    expect(keys(schemas.TimelineResponse.properties)).toEqual(keys(real));
    for (const e of real.events as Json[]) for (const k of Object.keys(e)) expect(schemas.TimelineEvent.properties, `${e.kind}.${k}`).toHaveProperty(k);
    expect(schemas.TimelineEvent.properties.kind.enum).toEqual(expect.arrayContaining([...new Set((real.events as Json[]).map((e) => e.kind))]));
    expect(keys(schemas.ProjectInfo.properties)).toEqual(keys(board.items[0].project));
    expect(keys(schemas.ApprovalInfo.properties)).toEqual(keys(board.items[0].pending_pages[0].approval));
    expect(schemas.PageSummary.properties).toHaveProperty('project');
    expect(schemas.PageSummary.properties).toHaveProperty('approval');
    expect(keys(schemas.BoardResponse.properties.pending.properties)).toEqual(keys(board.pending));
  });
});
