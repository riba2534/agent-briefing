/** 工作台和空间别的页面之间的来回：页头的入口，打不开时的出口。 */
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FULL_SNAPSHOT } from '../../shared/dashboard/fixture';
import { normalizeSnapshot } from '../../shared/dashboard/validate';
import type { SpaceDTO } from '../../shared/web-api';
import { ApiRequestError } from '../api';
import type { DashboardState } from './context';

const mocks = vi.hoisted(() => ({ space: { data: null as unknown, error: null as unknown }, feed: { state: null as unknown, error: null as unknown } }));
vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('../components/hooks', async (orig) => ({
  ...(await orig<typeof import('../components/hooks')>()),
  useApiGet: () => ({ ...mocks.space, loading: false, reload: () => {} }),
}));
vi.mock('./data', async (orig) => ({
  ...(await orig<typeof import('./data')>()),
  useDashboardFeed: () => ({ ...mocks.feed, clock: null, refresh: () => {}, markRead: async () => {} }),
  useServerNow: () => new Date('2026-01-15T02:03:00.000Z'),
}));

const DashboardPage = (await import('./DashboardPage')).default;

const SPACE: SpaceDTO = {
  id: 'sp_1',
  name: '照片归档',
  description: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  counts: { pages: 3, pending: 0, reviewed: 0, archived: 0, folders: 0, keys: 1 },
};
const plan = (id: string): DashboardState['pending'][number] => ({ id, slug: null, title: `方案 ${id}`, type: 'plan', item: null, approval: null });

function feed(over: Partial<DashboardState> = {}): DashboardState {
  return {
    slug: 'work-progress',
    revision: 3,
    checkedAt: '2026-01-15T02:00:00.000Z',
    updatedAt: '2026-01-15T01:55:00.000Z',
    data: normalizeSnapshot(FULL_SNAPSHOT),
    fallback: {},
    unread: {},
    read: null,
    refs: {},
    pending: [],
    eventsCursor: null,
    hashes: {},
    template: null,
    ...over,
  };
}

const notFound = (code: string, message: string) => new ApiRequestError(404, { error: { code, message }, errors: [{ code, message }] }, message);

const render = () =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={['/s/sp_1/dashboard/work-progress']}>
      <Routes>
        <Route path="/s/:spaceId/dashboard/:slug" element={<DashboardPage />} />
      </Routes>
    </MemoryRouter>,
  );
/** 一段里的链接：[文字, 地址]。 */
const links = (html: string) => [...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((m) => [m[2]!.replace(/<[^>]+>/g, ''), m[1]]);
const headLinks = (html: string) => links(html.match(/<nav class="db-head-links".*?<\/nav>/)![0]);

beforeEach(() => {
  mocks.space = { data: { space: { ...SPACE, dashboards: [{ slug: 'work-progress', hasSnapshot: true }] } }, error: null };
  mocks.feed = { state: null, error: null };
});

describe('工作台页头的入口', () => {
  it('待处理带数字，全部页面是写明了的地址，看板叫「历史看板」', () => {
    mocks.feed.state = feed({ pending: [plan('pg_1'), plan('pg_2')] });
    const html = render();
    expect(headLinks(html)).toEqual([
      ['待处理2 份', '/s/sp_1?status=pending'],
      ['全部页面', '/s/sp_1?status=all'],
      ['历史看板', '/s/sp_1/board'],
    ]);
    expect(html).toMatch(/待处理<span class="n hot">2<span class="sr-only"> 份<\/span><\/span>/);
  });

  it('没有待处理时不带数字、没有琥珀色', () => {
    mocks.feed.state = feed();
    const nav = render().match(/<nav class="db-head-links".*?<\/nav>/)![0];
    expect(headLinks(nav)[0]).toEqual(['待处理', '/s/sp_1?status=pending']);
    expect(nav).not.toContain('hot');
  });

  it('只存了模板、还没发过快照：看板还是日常入口，照旧叫「看板」；空间里别的工作台发过快照时叫「历史看板」', () => {
    mocks.feed.state = feed({ revision: 0, checkedAt: null });
    mocks.space.data = { space: { ...SPACE, dashboards: [{ slug: 'work-progress', hasSnapshot: false }] } };
    expect(headLinks(render())[2]).toEqual(['看板', '/s/sp_1/board']);
    mocks.space.data = { space: { ...SPACE, dashboards: [{ slug: 'work-progress', hasSnapshot: false }, { slug: 'home', hasSnapshot: true }] } };
    expect(headLinks(render())[2]).toEqual(['历史看板', '/s/sp_1/board']);
  });
});

describe('工作台打不开', () => {
  const EXITS = [
    ['全部页面', '/s/sp_1?status=all'],
    ['历史看板', '/s/sp_1/board'],
  ];

  it('出错：说明原因、能重试，给「全部页面」「历史看板」', () => {
    mocks.feed.error = new ApiRequestError(500, null, '服务器出错了');
    const html = render();
    expect(html).toContain('没能加载出来');
    expect(html).toContain('服务器出错了');
    expect(html).toContain('重试');
    expect(links(html.slice(html.indexOf('db-exits')))).toEqual(EXITS);
  });

  it('没有这个工作台：说明怎么才会有，出口也在；空间里没有工作台时看板叫「看板」', () => {
    mocks.feed.error = notFound('dashboard_not_found', '这个空间里没有工作台');
    const acts = () => links(render().match(/<div class="empty-acts">.*?<\/div>/)![0]);
    expect(render()).toContain('这里还没有工作台');
    expect(acts().slice(1)).toEqual(EXITS);
    mocks.space.data = { space: SPACE };
    expect(acts().slice(1)).toEqual([EXITS[0], ['看板', '/s/sp_1/board']]);
  });

  it('空间不存在或不是自己的：和以前一样只说找不到，不给这个空间里的任何地址', () => {
    mocks.space = { data: null, error: notFound('space_not_found', '空间不存在') };
    mocks.feed.error = mocks.space.error;
    const html = render();
    expect(html).toContain('找不到这个空间');
    expect(html).not.toContain('/s/sp_1');
  });
});
