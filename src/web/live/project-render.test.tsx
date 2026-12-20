/**
 * 项目控制台的界面：看板卡片的项目标签和筛选、待处理提示条和卡片上的审批、事项页的项目信息和时间线、
 * 待处理列表的审批、批阅页的审批条。静态渲染后看结构和文字；网站上没有任何执行动作的按钮。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { ApprovalInfo, ProjectInfo } from '../../shared/briefing/types';
import type { BoardResponse, LiveCardDTO, PageDetailResponse, PageListItemDTO, TimelineEventDTO } from '../../shared/web-api';

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));

const { BoardBody, approvalSummary } = await import('./BoardPane');
const { LiveView } = await import('./LiveView');
const { PageList } = await import('../components/PageList');
const { ApprovalBar, TimelineList, HARD_BOUNDARY_TEXT } = await import('./project');

const NOW = new Date('2026-12-11T10:00:00.000Z');
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const project = (over: Partial<ProjectInfo> = {}): ProjectInfo => ({
  phase: '测试环境联调',
  env: ['test-lane'],
  automation: 'full',
  allowed: ['派 Worker'],
  manual: ['合入主干'],
  scope: null,
  policyRev: '7',
  ...over,
});
const MERGE: ApprovalInfo = { action: 'merge', target: 'repo !12', executor: 'owner', risk: 'high', hardBoundary: true };
const DEPLOY: ApprovalInfo = { action: 'test_deploy', target: 'test-lane', executor: 'agent', risk: 'low', hardBoundary: false };

function card(id: string, over: Partial<LiveCardDTO> = {}): LiveCardDTO {
  return {
    id,
    slug: id,
    type: 'item',
    title: `事项 ${id}`,
    summary: `${id} 的现状`,
    version: 1,
    path: '/',
    state: 'working',
    stage: null,
    next: null,
    due: null,
    refresh: null,
    stateSince: ago(1),
    publishedAt: ago(1),
    lastUpdate: ago(1),
    stale: false,
    archived: false,
    pending: [],
    notes: null,
    project: null,
    ...over,
  };
}

const wrap = (node: React.ReactNode, at = '/s/sp_1/board') => renderToStaticMarkup(<MemoryRouter initialEntries={[at]}>{node}</MemoryRouter>);

describe('看板：项目标签、审批、筛选', () => {
  const board: BoardResponse = {
    displays: [card('digest', { type: 'display', title: '摘要', state: null })],
    items: [
      card('p1', { title: '支付网关', state: 'needs_you', project: project(), pending: [{ id: 'pg_merge', title: '合入网关', type: 'plan', approval: MERGE }] }),
      card('p2', { title: '对账服务', project: project({ phase: '方案评审', env: [], automation: 'assist' }), pending: [
        { id: 'pg_a', title: 'a', type: 'plan', approval: DEPLOY },
        { id: 'pg_b', title: 'b', type: 'report', approval: null },
      ] }),
      card('plain', { title: '普通事项' }),
    ],
    pending: { count: 3, reports: 1, first: 'pg_merge', approvals: 2, ownerActions: 1 },
  };

  it('卡片上有阶段、环境、自动化等级；一份待处理时标动作和「你手动做」，多份时标其中几份审批；提示条写审批数', () => {
    const html = wrap(<BoardBody spaceId="sp_1" board={board} now={NOW} />);
    expect(html).toContain('class="chip pj-phase"');
    expect(html).toContain('测试环境联调');
    expect(html).toContain('test-lane');
    expect(html).toContain('全自动');
    expect(html).toContain('半自动');
    expect(html).toContain('合入');
    expect(html).toContain('chip ap-exec is-owner');
    expect(html).toContain('你手动做');
    expect(html).toContain('其中 1 份审批');
    expect(html).toContain('其中 2 份审批，1 份要你本人做');
    // 网站上不执行动作：没有「执行」「合入」这类按钮
    expect(html).not.toMatch(/<button[^>]*>[^<]*(执行|合入|上线)/);
    // 不是项目的卡片没有项目标签
    const plain = html.slice(html.indexOf('data-card="plain"'));
    expect(plain.slice(0, plain.indexOf('</article>'))).not.toContain('pj-badges');
  });

  it('筛选条：只在有项目时出现，带每种的件数；只看项目时不显示展示页和普通事项', () => {
    const all = wrap(<BoardBody spaceId="sp_1" board={board} now={NOW} />);
    expect(all).toContain('aria-label="筛选看板"');
    expect([...all.matchAll(/data-filter="([a-z]+)"/g)].map((m) => m[1])).toEqual(['all', 'project', 'full', 'assist']);
    expect(all).toContain('aria-label="展示"');
    const only = wrap(<BoardBody spaceId="sp_1" board={board} now={NOW} />, '/s/sp_1/board?filter=project');
    expect(only).toContain('data-card="p1"');
    expect(only).toContain('data-card="p2"');
    expect(only).not.toContain('data-card="plain"');
    expect(only).not.toContain('aria-label="展示"');
    expect(only).toMatch(/class="bd-filter-opt on"[^>]*data-filter="project"/);
    const full = wrap(<BoardBody spaceId="sp_1" board={board} now={NOW} filter="full" />);
    expect(full).toContain('data-card="p1"');
    expect(full).not.toContain('data-card="p2"');
    // 没有项目的看板不出现筛选条（旧服务端不返回 project 也一样）
    const legacy = { ...board, items: board.items.map(({ project: _p, ...rest }) => rest as LiveCardDTO) };
    expect(wrap(<BoardBody spaceId="sp_1" board={legacy} now={NOW} />)).not.toContain('筛选看板');
    expect(approvalSummary({ count: 1, reports: 0, first: 'x' })).toBeNull();
  });
});

describe('事项页：项目信息和时间线', () => {
  const source = [
    '---',
    'title: 支付网关',
    'type: item',
    'slug: pay',
    'summary: 正在联调',
    'state: working',
    'project:',
    '  phase: 测试环境联调',
    '  env: [test-lane]',
    '  automation: full',
    '  allowed: [派 Worker]',
    '  manual: [合入主干]',
    '  scope: 只在测试环境里自动推进',
    '  policy_rev: 7',
    '---',
    '',
    '正文',
  ].join('\n');
  const parsed = parseBriefing(source);
  const detail = (): PageDetailResponse & { live: NonNullable<PageDetailResponse['live']> } => ({
    page: {
      id: 'pg_item',
      slug: 'pay',
      title: '支付网关',
      summary: '',
      status: 'collected',
      version: 1,
      folderId: null,
      path: '/',
      requiredCount: 0,
      keyName: 'k',
      updatedAt: ago(1),
      type: 'item',
      state: 'working',
      space: { id: 'sp_1', name: '工作' },
      breadcrumbs: [],
      versions: [{ version: 1, createdAt: ago(2), keyName: 'k' }],
      currentVersion: 1,
    },
    version: { version: 1, source, keyName: 'k', createdAt: ago(2), isCurrent: true },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
    notes: [],
    live: {
      card: card('pg_item', { project: project() }),
      related: [{ id: 'pg_merge', title: '合入网关', summary: '', type: 'plan', status: 'pending', version: 1, publishedAt: ago(1), verdict: null, approval: MERGE }],
    },
    item: null,
  });

  it('页头有项目信息（阶段、环境、自动化等级、策略版本、允许和手动的动作、硬边界、副本说明）；相关页面标审批；最后是时间线', () => {
    const html = wrap(<LiveView data={detail()} parsed={parsed} onGoVersion={() => {}} onFreshDetail={() => {}} requested={null} />, '/p/pg_item');
    expect(html).toContain('aria-label="项目信息"');
    for (const s of ['测试环境联调', 'test-lane', '全自动', '7', '派 Worker', '合入主干', '只在测试环境里自动推进', HARD_BOUNDARY_TEXT, 'Agent 本地策略的副本']) expect(html, s).toContain(s);
    expect(HARD_BOUNDARY_TEXT).toBe('合入、正式发布、生产上线、生产写入、权限变更、新建 Agent、扩大范围、对外承诺');
    expect(html).toContain('lv-rel-approval');
    expect(html).toContain('repo !12');
    const order = ['lv-head', '挂在这件事下的方案和汇报', 'aria-label="项目时间线"'].map((s) => html.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('正在加载');
  });

  it('时间线列表：时间、种类、一句话，挂着的页面可以点开，方案带审批；进展带链接', () => {
    const events: TimelineEventDTO[] = [
      { id: 'r:1', kind: 'review_submitted', at: ago(1), title: '你的结论：同意（合入网关）', detail: null, version: 1, page: { id: 'pg_merge', slug: 'm', title: '合入网关', type: 'plan' }, verdict: 'approve' },
      { id: 'p:1', kind: 'page_published', at: ago(2), title: '发来方案：合入网关', detail: null, version: 1, page: { id: 'pg_merge', slug: 'm', title: '合入网关', type: 'plan' }, approval: MERGE },
      { id: 'n:1', kind: 'progress', at: ago(3), title: 'Agent 写了一条进展', detail: '补了用例', version: 1, links: [{ url: 'https://example.com/pr/1', label: 'PR 1' }] },
      { id: 'j:1', kind: 'project_change', at: ago(4), title: '自动化等级：半自动 → 全自动', detail: null, version: 2, changed: [{ field: 'automation', from: '半自动', to: '全自动' }] },
    ];
    const html = wrap(<TimelineList events={events} />, '/p/pg_item');
    expect(html.match(/class="pt-item/g)).toHaveLength(4);
    expect(html).toMatch(/href="\/p\/pg_merge"/);
    expect(html).toContain('你手动做');
    expect(html).toContain('补了用例');
    expect(html).toContain('PR 1');
    expect(html).toContain('st-current');
    expect(wrap(<TimelineList events={[]} />)).toContain('还没有记录');
  });
});

describe('待处理列表和批阅页的审批', () => {
  const row = (over: Partial<PageListItemDTO>): PageListItemDTO => ({
    id: 'pg_1',
    slug: 'x',
    title: '合入网关',
    summary: '要你批准',
    status: 'pending',
    version: 1,
    folderId: null,
    path: '/',
    requiredCount: 1,
    keyName: 'k',
    updatedAt: ago(1),
    publishedAt: ago(1),
    type: 'plan',
    notes: null,
    ...over,
  });

  it('列表行在标题下标动作、风险、谁去做和对象；没写审批的方案和以前一样', () => {
    const html = wrap(
      <PageList folders={[]} pages={[row({ approval: MERGE }), row({ id: 'pg_2', title: '普通方案' })]} showPath={false} folderHref={() => '/'} onMove={() => {}} onArchive={() => {}} onRestore={() => {}} now={NOW} />,
      '/s/sp_1',
    );
    expect(html.match(/class="pl-approval"/g)).toHaveLength(1);
    expect(html).toContain('高风险');
    expect(html).toContain('你手动做');
    expect(html).toContain('repo !12');
  });

  it('批阅页的审批条：你手动做时说清楚 Agent 不会执行；Agent 执行时说清楚网站本身不执行', () => {
    const owner = wrap(<ApprovalBar approval={MERGE} />);
    expect(owner).toContain('ap-bar is-owner');
    expect(owner).toContain('Agent 不会执行');
    const agent = wrap(<ApprovalBar approval={DEPLOY} />);
    expect(agent).not.toContain('is-owner');
    expect(agent).toContain('网站本身不执行任何动作');
    expect(agent).toContain('低风险');
  });
});
