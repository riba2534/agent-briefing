import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolderTreeResponse, PageListItemDTO, PageListResponse, SpaceDTO, UserDTO } from '../../shared/web-api';

// 空间页的静态渲染：按地址里的 status、type 请求列表，类型筛选的数字和链接，状态标签页的说法。
// useApiGet 换成按路径取假数据，并记下请求了哪些路径（effect 不执行，不发真请求）。
const mocks = vi.hoisted(() => ({
  responses: new Map<string, unknown>(),
  requested: [] as string[],
  session: {
    status: 'ready' as const,
    user: { id: 'us_1', username: 'alice', email: null, isAdmin: false, createdAt: '2026-12-01T00:00:00Z' } as UserDTO,
    publicUrl: 'https://briefing.example.com',
    version: 'abc1234',
    inviteRequestsOpen: true,
    setInviteRequestsOpen: () => {},
    adminPending: 0,
    setAdminPending: () => {},
    refresh: async () => {},
    setAuth: () => {},
    logout: async () => {},
  },
}));
vi.mock('../session', () => ({ useSession: () => mocks.session }));
vi.mock('../components/hooks', async (orig) => ({
  ...(await orig<typeof import('../components/hooks')>()),
  usePageTitle: () => {},
  useApiGet: (path: string | null) => {
    if (path !== null) mocks.requested.push(path);
    const data = path === null ? null : (mocks.responses.get(path) ?? null);
    return { data, error: null, loading: data === null, reload: () => {} };
  },
}));

const SpacePage = (await import('./SpacePage')).default;

function space(pending: number, pendingReports?: number): SpaceDTO {
  return {
    id: 'sp_1',
    name: '工作',
    description: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    counts: { pages: 10, pending, pendingReports, reviewed: 2, archived: 0, folders: 0, keys: 1 },
  };
}

function item(id: string, over: Partial<PageListItemDTO> = {}): PageListItemDTO {
  return {
    id,
    slug: null,
    title: `页面 ${id}`,
    summary: '',
    status: 'pending',
    version: 1,
    folderId: null,
    path: '/',
    requiredCount: 0,
    keyName: null,
    updatedAt: '2026-12-04T00:00:00Z',
    ...over,
  };
}

const TREE: FolderTreeResponse = { folders: [], rootPageCount: 10 };

function setup(spaceDto: SpaceDTO, lists: Record<string, PageListResponse>): void {
  mocks.responses.set('/api/web/spaces/sp_1', { space: spaceDto });
  mocks.responses.set('/api/web/spaces/sp_1/folders', TREE);
  for (const [path, list] of Object.entries(lists)) mocks.responses.set(path, list);
}

function render(url: string): string {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/s/:spaceId" element={<SpacePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** 分段控件（role=tablist 的状态标签页、role=group 的类型筛选）里每一项：[文字, 数字, 地址, 是否选中]。 */
function segItems(html: string, label: string): [string, string, string, boolean][] {
  const start = html.indexOf(`aria-label="${label}"`);
  if (start === -1) return [];
  const end = html.indexOf('</div>', start);
  const seg = html.slice(start, end);
  return [...seg.matchAll(/<a([^>]*)>([^<]*)<span class="n[^"]*">(\d+)<\/span><\/a>/g)].map((m) => [
    m[2],
    m[3],
    (m[1].match(/href="([^"]*)"/)?.[1] ?? '').replaceAll('&amp;', '&'),
    /class="on"/.test(m[1]),
  ]);
}

afterEach(() => {
  mocks.responses.clear();
  mocks.requested.length = 0;
});

describe('空间页：方案和汇报都有', () => {
  const counts = { all: 7, pending: 5, reviewed: 2, collected: 0, archived: 0 };

  it('不筛类型：请求不带 type；类型筛选显示全部 / 方案 / 汇报的数字；状态标签页用待处理 / 已处理', () => {
    setup(space(5, 2), {
      '/api/web/spaces/sp_1/pages': { items: [item('pg_1'), item('pg_2', { type: 'report' })], counts, typeCounts: { plan: 4, report: 3 } },
    });
    const html = render('/s/sp_1');
    expect(mocks.requested).toContain('/api/web/spaces/sp_1/pages');
    expect(segItems(html, '按类型筛选')).toEqual([
      ['全部', '7', '/s/sp_1', true],
      ['方案', '4', '/s/sp_1?type=plan', false],
      ['汇报', '3', '/s/sp_1?type=report', false],
    ]);
    expect(segItems(html, '按状态筛选').map((t) => t[0])).toEqual(['全部', '待处理', '已处理', '已被取走']);
    // 左侧视图和目录：待处理是方案和汇报的总数，title 分开写
    expect(html).toMatch(/<span class="label">待处理<\/span><span class="count hot" title="3 份待批阅 · 2 份待阅">5<\/span>/);
    expect(html).toContain('pane-bar has-type');
  });

  it('筛汇报：请求带 type=report，状态标签页用待阅 / 已阅，数字随类型变，链接保留 type', () => {
    setup(space(5, 2), {
      '/api/web/spaces/sp_1/pages?status=pending&type=report': {
        items: [item('pg_2', { type: 'report' })],
        counts: { all: 3, pending: 2, reviewed: 1, collected: 0, archived: 0 },
        typeCounts: { plan: 3, report: 2 },
      },
    });
    const html = render('/s/sp_1?status=pending&type=report');
    expect(mocks.requested).toContain('/api/web/spaces/sp_1/pages?status=pending&type=report');
    expect(segItems(html, '按状态筛选')).toEqual([
      ['全部', '3', '/s/sp_1?type=report', false],
      ['待阅', '2', '/s/sp_1?status=pending&type=report', true],
      ['已阅', '1', '/s/sp_1?status=reviewed&type=report', false],
      ['已被取走', '0', '/s/sp_1?status=collected&type=report', false],
    ]);
    // 类型筛选：数字是同一状态范围内的，切换类型时保留状态
    expect(segItems(html, '按类型筛选')).toEqual([
      ['全部', '5', '/s/sp_1?status=pending', false],
      ['方案', '3', '/s/sp_1?status=pending&type=plan', false],
      ['汇报', '2', '/s/sp_1?status=pending&type=report', true],
    ]);
    expect(html).toMatch(/<a aria-current="true" class="on" href="\/s\/sp_1\?status=pending&amp;type=report"[^>]*>汇报/);
    expect(html).toContain('chip type-tag');
  });

  it('筛方案：请求带 type=plan，状态标签页用待批阅 / 已批阅', () => {
    setup(space(5, 2), {
      '/api/web/spaces/sp_1/pages?type=plan': { items: [item('pg_1')], counts: { all: 4, pending: 3, reviewed: 1, collected: 0, archived: 0 }, typeCounts: { plan: 4, report: 3 } },
    });
    const html = render('/s/sp_1?type=plan');
    expect(mocks.requested).toContain('/api/web/spaces/sp_1/pages?type=plan');
    expect(segItems(html, '按状态筛选').map((t) => t.slice(0, 2))).toEqual([
      ['全部', '4'],
      ['待批阅', '3'],
      ['已批阅', '1'],
      ['已被取走', '0'],
    ]);
  });

  it('筛汇报、列表为空：说「没有待阅的汇报」', () => {
    setup(space(3, 0), {
      '/api/web/spaces/sp_1/pages?status=pending&type=report': {
        items: [],
        counts: { all: 2, pending: 0, reviewed: 2, collected: 0, archived: 0 },
        typeCounts: { plan: 3, report: 0 },
      },
    });
    const html = render('/s/sp_1?status=pending&type=report');
    expect(html).toContain('没有待阅的汇报。');
    // 正在筛类型：即使这个范围里没有汇报也留着筛选，能切回去
    expect(segItems(html, '按类型筛选').map((t) => t[0])).toEqual(['全部', '方案', '汇报']);
  });

  it('这个范围里没有汇报、但空间里有待阅的汇报：仍然显示筛选', () => {
    setup(space(4, 1), {
      '/api/web/spaces/sp_1/pages?status=reviewed': { items: [item('pg_1', { status: 'reviewed' })], counts, typeCounts: { plan: 2, report: 0 } },
    });
    const html = render('/s/sp_1?status=reviewed');
    expect(segItems(html, '按类型筛选').map((t) => t.slice(0, 2))).toEqual([
      ['全部', '2'],
      ['方案', '2'],
      ['汇报', '0'],
    ]);
  });
});

describe('空间页：只用方案', () => {
  const counts = { all: 6, pending: 2, reviewed: 1, collected: 3, archived: 0 };

  it('没有汇报：不显示类型筛选，说法和以前一样', () => {
    setup(space(2, 0), {
      '/api/web/spaces/sp_1/pages': { items: [item('pg_1', { type: 'plan', requiredCount: 1 })], counts, typeCounts: { plan: 6, report: 0 } },
    });
    const html = render('/s/sp_1');
    expect(html).not.toContain('按类型筛选');
    expect(html).not.toContain('has-type');
    expect(html).toContain('<div class="pane-bar"><div class="seg status-seg"');
    expect(segItems(html, '按状态筛选').map((t) => t[0])).toEqual(['全部', '待批阅', '已批阅', '已被取走']);
    expect(html).toMatch(/<span class="label">待批阅<\/span><span class="count hot" title="2 份待批阅">2<\/span>/);
    expect(html).not.toContain('type-tag');
  });

  it('旧服务端（没有 type、typeCounts、pendingReports）：照旧', () => {
    setup(space(2), {
      '/api/web/spaces/sp_1/pages?status=pending': { items: [item('pg_1', { requiredCount: 2 })], counts },
    });
    const html = render('/s/sp_1?status=pending');
    expect(html).not.toContain('按类型筛选');
    expect(segItems(html, '按状态筛选').map((t) => t[0])).toEqual(['全部', '待批阅', '已批阅', '已被取走']);
    expect(html).toContain('<h1>待批阅</h1>');
    expect(html).toContain('2 项必答');
  });
});

describe('空间页：看板', () => {
  function renderBoard(url: string): string {
    return renderToStaticMarkup(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/s/:spaceId" element={<SpacePage />} />
          <Route path="/s/:spaceId/board" element={<SpacePage />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it('/s/:spaceId/board：请求看板、不请求列表；侧栏「看板」是视图组第一项并选中，等你的数是琥珀色', () => {
    setup({ ...space(0), counts: { ...space(0).counts, live: 3, items: 2, itemsNeedYou: 1 } }, {});
    mocks.responses.set('/api/web/spaces/sp_1/board', { displays: [], items: [], pending: { count: 0, reports: 0, first: null } });
    const html = renderBoard('/s/sp_1/board');
    expect(mocks.requested).toContain('/api/web/spaces/sp_1/board');
    expect(mocks.requested.some((p) => p.startsWith('/api/web/spaces/sp_1/pages'))).toBe(false);
    const views = html.slice(html.indexOf('<div class="side-title">视图</div>'), html.indexOf('<div class="side-title with-action">'));
    expect([...views.matchAll(/<span class="label">([^<]*)<\/span>/g)].map((m) => m[1])).toEqual(['看板', '全部页面', '待批阅', '等 Agent 取走']);
    expect(views).toMatch(/class="side-link on" aria-current="page" href="\/s\/sp_1\/board"/);
    expect(views).toMatch(/<span class="count hot" title="1 件事在等你">1<\/span>/);
    expect(views.match(/side-link on/g)).toHaveLength(1);
    expect(html).toContain('看板上还没有东西');
  });

  it('列表视图：请求列表、不请求看板；有事项时类型筛选多「事项」一档', () => {
    setup(space(1), {
      '/api/web/spaces/sp_1/pages': { items: [item('pg_1')], counts: { all: 3, pending: 1, reviewed: 0, collected: 0, archived: 0 }, typeCounts: { plan: 1, report: 0, item: 2 } },
    });
    const html = renderBoard('/s/sp_1');
    expect(mocks.requested.some((p) => p.includes('/board'))).toBe(false);
    expect(segItems(html, '按类型筛选').map((t) => [t[0], t[1]])).toEqual([
      ['全部', '3'],
      ['方案', '1'],
      ['汇报', '0'],
      ['事项', '2'],
    ]);
  });

  it('只有方案和活页的空间：筛事项、展示、方案后叫法还是待批阅 / 已批阅，类型筛选还在、能点回全部', () => {
    for (const type of ['item', 'display', 'plan'] as const) {
      mocks.responses.clear();
      setup(space(1, 0), {
        [`/api/web/spaces/sp_1/pages?type=${type}`]: {
          items: [item('pg_1', { type })],
          counts: { all: 1, pending: type === 'plan' ? 1 : 0, reviewed: 0, collected: 0, archived: 0 },
          typeCounts: { plan: 1, report: 0, item: 2, display: 1 },
        },
      });
      const html = renderBoard(`/s/sp_1?type=${type}`);
      expect(html, type).toMatch(/<span class="label">待批阅<\/span>/);
      expect(html, type).not.toContain('待处理');
      expect(segItems(html, '按状态筛选').map((t) => t[0]), type).toEqual(['全部', '待批阅', '已批阅', '已被取走']);
      expect(segItems(html, '按类型筛选').find((t) => t[3])?.[2], type).toBe(`/s/sp_1?type=${type}`);
      expect(segItems(html, '按类型筛选')[0]![2], type).toBe('/s/sp_1');
    }
  });
});

describe('空间页：有工作台', () => {
  const list = { items: [], counts: { all: 3, pending: 1, reviewed: 0, collected: 0, archived: 0 }, typeCounts: { plan: 1, report: 0, item: 2 } };
  const busy = { ...space(1).counts, live: 3, items: 2, itemsNeedYou: 2 };
  const work = [{ slug: 'home', hasSnapshot: true }, { slug: 'work-progress', hasSnapshot: true }];

  function open(url: string, dashboards: SpaceDTO['dashboards'], counts: SpaceDTO['counts'] = busy): string {
    setup({ ...space(1), counts, dashboards }, { '/api/web/spaces/sp_1/pages': list, '/api/web/spaces/sp_1/pages?status=pending': list });
    mocks.responses.set('/api/web/spaces/sp_1/board', { displays: [], items: [], pending: { count: 0, reports: 0, first: null } });
    return renderToStaticMarkup(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/s/:spaceId" element={<SpacePage />} />
          <Route path="/s/:spaceId/board" element={<SpacePage />} />
        </Routes>
      </MemoryRouter>,
    );
  }
  /** 侧栏「视图」一组：[文字, 地址, 数字]。 */
  const views = (html: string) =>
    [...html.slice(html.indexOf('<div class="side-title">视图</div>'), html.indexOf('<div class="side-title with-action">')).matchAll(/<a([^>]*)>(.*?)<\/a>/g)].map((m) => [
      m[2]!.match(/class="label">([^<]*)/)![1],
      m[1]!.match(/href="([^"]*)"/)![1],
      m[2]!.match(/class="(count[^"]*)"[^>]*>(\d+)/)?.slice(1).join(' ') ?? null,
    ]);

  it('侧栏：日常看的那个工作台排第一，看板改叫「历史看板」、不带数字；待处理的数字还在；「全部页面」是写明了的地址', () => {
    expect(views(open('/s/sp_1?status=all', work))).toEqual([
      ['工作台', '/s/sp_1/dashboard/work-progress', null],
      ['工作台 · home', '/s/sp_1/dashboard/home', null],
      ['历史看板', '/s/sp_1/board', null],
      ['全部页面', '/s/sp_1?status=all', 'count 10'],
      ['待批阅', '/s/sp_1?status=pending', 'count hot 1'],
      ['等 Agent 取走', '/s/sp_1?status=reviewed', 'count 2'],
    ]);
  });

  it('没有工作台、或者工作台还没发过快照：看板照旧叫「看板」、照旧标几件在等你，「全部页面」的地址不变', () => {
    const plain = views(open('/s/sp_1?status=pending', undefined));
    expect(plain).toEqual([
      ['看板', '/s/sp_1/board', 'count hot 2'],
      ['全部页面', '/s/sp_1', 'count 10'],
      ['待批阅', '/s/sp_1?status=pending', 'count hot 1'],
      ['等 Agent 取走', '/s/sp_1?status=reviewed', 'count 2'],
    ]);
    expect(views(open('/s/sp_1?status=pending', [{ slug: 'work-progress', hasSnapshot: false }]))).toEqual([['工作台', '/s/sp_1/dashboard/work-progress', null], ...plain]);
  });

  it('?status=all 是「全部页面」：选中这一项，请求整个空间的列表；标签页和类型筛选里回到全部的链接也写明参数', () => {
    const html = open('/s/sp_1?status=all', work);
    expect(mocks.requested).toContain('/api/web/spaces/sp_1/pages');
    expect(html).toContain('<h1>全部页面</h1>');
    expect(html).toMatch(/class="side-link on" aria-current="page" href="\/s\/sp_1\?status=all"/);
    expect(segItems(html, '按状态筛选')[0]).toEqual(['全部', '3', '/s/sp_1?status=all', true]);
    expect(segItems(html, '按类型筛选')[0]).toEqual(['全部', '3', '/s/sp_1?status=all', true]);
    // 面包屑、侧栏顶上的空间名是「回到这个空间」，落在工作台
    expect(html).toMatch(/<nav class="crumbs"[^>]*><span class="crumb"><a href="\/s\/sp_1"/);
    expect(html).toMatch(/<a class="side-space"[^>]*href="\/s\/sp_1"/);
  });

  it('地址不带参数：马上换走，不先闪一下列表；没有工作台也没有活页时就是列表', () => {
    const html = open('/s/sp_1', work);
    expect(html).toContain('加载中…');
    expect(html).not.toMatch(/class="sidebar"|<h1>/);
    expect(open('/s/sp_1', undefined, space(1).counts)).toContain('<h1>全部页面</h1>');
  });

  it('历史看板：标题下面说明日常进展去哪看；没有工作台时没有这句话', () => {
    const html = open('/s/sp_1/board', work);
    expect(html).toContain('<h1>历史看板</h1>');
    expect(html).toContain('<span aria-current="page">历史看板</span>');
    expect(html).toContain('日常进展看<a href="/s/sp_1/dashboard/work-progress" data-discover="true">工作台</a>，这里留作批阅和历史查询');
    expect(open('/s/sp_1/board', [{ slug: 'home' }])).toContain('href="/s/sp_1/dashboard/home" data-discover="true">工作台</a>，');
    const plain = open('/s/sp_1/board', undefined);
    expect(plain).toContain('<h1>看板</h1>');
    expect(plain).not.toContain('日常进展');
  });
});
