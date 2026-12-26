import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { FolderNodeDTO, PageListItemDTO, SpaceDTO, UserDTO } from '../../shared/web-api';

const mocks = vi.hoisted(() => ({
  session: {
    status: 'ready' as 'loading' | 'ready' | 'error',
    user: null as UserDTO | null,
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

const { AppShell, SpacePendingCount } = await import('./AppShell');
const { PageList, decisionText, REPORT_GLANCE_TEXT } = await import('./PageList');
const { FolderTree } = await import('./FolderTree');
const { KeyCreated } = await import('./KeyCreated');
const { MoveDialog } = await import('./dialogs');
const { EmptyState } = await import('./StateViews');
const { SpaceCard } = await import('../pages/SpacesPage');
const LoginPage = (await import('../pages/LoginPage')).default;

function render(node: ReactNode, url = '/'): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[url]}>{node}</MemoryRouter>);
}

const user: UserDTO = { id: 'us_1', username: 'alice', email: null, isAdmin: false, createdAt: '2026-12-01T00:00:00Z' };
const EVIL = '<img src=x onerror=alert(1)>';

function folder(id: string, name: string, parentId: string | null, children: FolderNodeDTO[] = [], pendingCount = 0): FolderNodeDTO {
  return { id, name, path: `/${name}`, parentId, pageCount: 1, pendingCount, children };
}
const tree: FolderNodeDTO[] = [
  folder('fd_a', '基础设施', null, [folder('fd_b', '备份', 'fd_a', [folder('fd_c', '恢复演练', 'fd_b')], 1)], 1),
  folder('fd_d', EVIL, null),
];

function page(over: Partial<PageListItemDTO>): PageListItemDTO {
  return {
    id: 'pg_1',
    slug: null,
    title: '数据库每日备份方案',
    summary: '需要你定存储位置',
    status: 'pending',
    version: 2,
    folderId: 'fd_b',
    path: '/基础设施/备份',
    requiredCount: 2,
    keyName: 'laptop-agent',
    updatedAt: '2026-12-04T00:00:00Z',
    ...over,
  };
}

describe('PageList', () => {
  const noop = () => {};
  const html = render(
    <PageList
      folders={[folder('fd_x', '恢复演练', 'fd_b')]}
      pages={[
        page({}),
        page({ id: 'pg_2', title: EVIL, summary: EVIL, status: 'collected', requiredCount: 3, keyName: null, path: '/' }),
        page({ id: 'pg_3', title: '旧笔记本清理', status: 'archived', requiredCount: 0 }),
      ]}
      showPath
      folderHref={(id) => `/s/sp_1?folder=${id}`}
      onMove={noop}
      onArchive={noop}
      onRestore={noop}
      now={new Date('2026-12-04T00:05:00Z')}
    />,
  );

  it('Agent 给的文字按纯文本输出', () => {
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('子目录排在页面前面，行里带状态、必答数、版本、来源 key、路径', () => {
    expect(html.indexOf('恢复演练')).toBeLessThan(html.indexOf('数据库每日备份方案'));
    expect(html).toContain('href="/s/sp_1?folder=fd_x"');
    expect(html).toContain('href="/p/pg_1"');
    expect(html).toContain('2 项必答');
    expect(html).not.toContain('3 项必答');
    expect(html).toContain('v2');
    expect(html).toContain('laptop-agent');
    expect(html).toContain('/基础设施/备份');
    expect(html).toContain('根目录');
    expect(html).toContain('已被取走');
    expect(html).toContain('已归档');
  });

  it('decisionText 只对待批阅且有必答题的方案', () => {
    expect(decisionText({ status: 'pending', requiredCount: 1 })).toBe('1 项必答');
    expect(decisionText({ status: 'pending', requiredCount: 1, type: 'plan' })).toBe('1 项必答');
    expect(decisionText({ status: 'pending', requiredCount: 0 })).toBeNull();
    expect(decisionText({ status: 'reviewed', requiredCount: 2 })).toBeNull();
    expect(decisionText({ status: 'pending', requiredCount: 1, type: 'report' })).toBeNull();
  });

  it('方案（含旧服务端没有 type 的）没有「汇报」标签，状态是待批阅、已批阅', () => {
    expect(html).not.toContain('type-tag');
    expect(html).not.toContain('待阅');
    expect(html).not.toContain(REPORT_GLANCE_TEXT);
    const typed = render(
      <PageList
        folders={[]}
        pages={[page({ type: 'plan' }), page({ id: 'pg_2', type: 'plan', status: 'reviewed' })]}
        showPath={false}
        folderHref={(id) => id}
        onMove={noop}
        onArchive={noop}
        onRestore={noop}
        now={new Date('2026-12-04T00:05:00Z')}
      />,
    );
    const legacy = render(
      <PageList
        folders={[]}
        pages={[page({}), page({ id: 'pg_2', status: 'reviewed' })]}
        showPath={false}
        folderHref={(id) => id}
        onMove={noop}
        onArchive={noop}
        onRestore={noop}
        now={new Date('2026-12-04T00:05:00Z')}
      />,
    );
    expect(typed).toBe(legacy);
    expect(typed).toContain('待批阅');
    expect(typed).toContain('已批阅');
    expect(typed).toMatch(/class="c-dec meta hot"[^>]*>2 项必答</);
  });

  describe('汇报', () => {
    const mixed = render(
      <PageList
        folders={[folder('fd_x', '恢复演练', 'fd_b', [], 3)]}
        pages={[
          page({ id: 'pg_r1', type: 'report', title: '备份上线汇报', status: 'pending', requiredCount: 0 }),
          page({ id: 'pg_r2', type: 'report', title: '迁移汇报', status: 'reviewed', requiredCount: 0 }),
          page({ id: 'pg_p1', type: 'plan', title: '存储位置方案', status: 'pending', requiredCount: 2 }),
        ]}
        showPath
        pendingWord="待处理"
        folderHref={(id) => `/s/sp_1?folder=${id}`}
        onMove={noop}
        onArchive={noop}
        onRestore={noop}
        now={new Date('2026-12-04T00:05:00Z')}
      />,
    );
    const rowOf = (id: string) => {
      const start = mixed.indexOf(`href="/p/${id}"`);
      const rowStart = mixed.lastIndexOf('<div class="row', start);
      const next = mixed.indexOf('<div class="row', start);
      return mixed.slice(rowStart, next === -1 ? undefined : next);
    };

    it('标题前有「汇报」标签，状态写待阅 / 已阅', () => {
      const r1 = rowOf('pg_r1');
      expect(r1).toMatch(/<div class="title"><span class="chip type-tag">汇报<\/span><a[^>]*href="\/p\/pg_r1"/);
      expect(r1).toContain('待阅');
      expect(r1).not.toContain('待批阅');
      const r2 = rowOf('pg_r2');
      expect(r2).toContain('type-tag');
      expect(r2).toContain('已阅');
      expect(r2).not.toContain('已批阅');
    });

    it('「待你决定」一列：待阅的汇报写「看一眼」，不用琥珀色；已阅的写「—」', () => {
      expect(rowOf('pg_r1')).toMatch(/<div class="c-dec meta" role="cell">看一眼<\/div>/);
      expect(rowOf('pg_r2')).toMatch(/<div class="c-dec meta" role="cell">—<\/div>/);
    });

    it('同一列表里的方案不变：没有标签、待批阅、必答数琥珀色', () => {
      const p1 = rowOf('pg_p1');
      expect(p1).not.toContain('type-tag');
      expect(p1).toContain('待批阅');
      expect(p1).toMatch(/class="c-dec meta hot"[^>]*>2 项必答</);
    });

    it('子目录的待处理数按传进来的叫法写', () => {
      expect(mixed).toMatch(/class="c-dec meta hot"[^>]*>3 个待处理</);
      expect(html).not.toContain('个待处理');
    });
  });
});

describe('FolderTree', () => {
  it('按展开状态显示，待批阅数标成 hot，目录名按纯文本输出', () => {
    const html = render(
      <FolderTree spaceId="sp_1" tree={tree} rootPageCount={3} activeId="fd_b" expanded={new Set(['fd_a'])} onToggle={() => {}} />,
    );
    expect(html).toContain('根目录');
    expect(html).toContain('备份');
    expect(html).not.toContain('恢复演练');
    expect(html).toContain('href="/s/sp_1?folder=fd_b"');
    expect(html).toContain('href="/s/sp_1?folder=root"');
    expect(html).toMatch(/class="node lvl1 on"/);
    expect(html).toMatch(/class="count hot"[^>]*>1</);
    expect(html).not.toContain('<img');
  });
});

describe('KeyCreated', () => {
  it('显示完整 key 和交给 Agent 的说明', () => {
    const html = renderToStaticMarkup(<KeyCreated secret="abk_demo1234_EXAMPLE" publicUrl="https://briefing.example.com/" />);
    expect(html).toContain('abk_demo1234_EXAMPLE');
    expect(html).toContain('地址：https://briefing.example.com\nAPI key：abk_demo1234_EXAMPLE');
    expect(html).toContain('先读使用说明：curl -s https://briefing.example.com/agent-guide.md');
    expect(html).toContain('只显示这一次');
  });
});

describe('MoveDialog', () => {
  it('列出根目录和其他目录，排除自己和子孙，当前位置不可选', () => {
    const html = renderToStaticMarkup(
      <MoveDialog title="移动目录" tree={tree} currentId="fd_a" excludeId="fd_b" onSubmit={async () => {}} onClose={() => {}} />,
    );
    expect(html).toContain('根目录');
    expect(html).toContain('基础设施');
    expect(html).not.toContain('备份');
    expect(html).not.toContain('恢复演练');
    expect(html).toContain('当前位置');
    expect(html).not.toContain('<img');
  });

  it('取消按钮带 Esc 键帽（读屏不念），主按钮在右', () => {
    const html = renderToStaticMarkup(
      <MoveDialog title="移动目录" tree={tree} currentId={null} onSubmit={async () => {}} onClose={() => {}} />,
    );
    expect(html).toContain('<kbd aria-hidden="true">Esc</kbd>');
    expect(html.indexOf('取消')).toBeLessThan(html.indexOf('移动到这里'));
  });
});

describe('EmptyState', () => {
  it('色板记号、标题、说明和按钮按纯文本输出', () => {
    const html = renderToStaticMarkup(
      <EmptyState icon={<span>i</span>} title={EVIL} actions={<button type="button">重试</button>}>
        {EVIL}
      </EmptyState>,
    );
    expect(html).toContain('empty-tile');
    expect(html).toContain('重试');
    expect(html).not.toContain('<img');
  });
});

describe('AppShell', () => {
  it('登录后显示空间切换和头像', () => {
    mocks.session.user = user;
    const html = render(
      <AppShell space={{ id: 'sp_1', name: EVIL }}>
        <p>内容</p>
      </AppShell>,
    );
    expect(html).toContain('Agent Briefing');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img');
    expect(html).toContain('>A</button>');
    expect(html).toContain('<p>内容</p>');
    mocks.session.user = null;
  });

  it('空间切换菜单里的待处理数：只有方案时只写数字，有汇报时分开写', () => {
    const counts = (pending: number, pendingReports?: number) => ({ pages: 9, pending, pendingReports, reviewed: 0, archived: 0, folders: 0, keys: 1 });
    // 只有方案、旧服务端：和以前一样
    const plain = renderToStaticMarkup(<SpacePendingCount counts={counts(3, 0)} />);
    expect(plain).toBe('<span class="menu-count hot" title="待批阅 3 个">3</span>');
    expect(renderToStaticMarkup(<SpacePendingCount counts={counts(3)} />)).toBe(plain);
    // 方案和汇报都有：短写法给眼睛，完整说法给 title 和读屏
    const both = renderToStaticMarkup(<SpacePendingCount counts={counts(5, 2)} />);
    expect(both).toContain('title="3 份待批阅 · 2 份待阅"');
    expect(both).toContain('<span aria-hidden="true">3 · 2 待阅</span>');
    expect(both).toContain('<span class="sr-only">3 份待批阅 · 2 份待阅</span>');
    const reportsOnly = renderToStaticMarkup(<SpacePendingCount counts={counts(2, 2)} />);
    expect(reportsOnly).toContain('<span aria-hidden="true">2 待阅</span>');
    expect(reportsOnly).toContain('title="2 份待阅"');
    expect(renderToStaticMarkup(<SpacePendingCount counts={counts(0, 0)} />)).toBe('');
  });

  it('未登录时没有头像菜单', () => {
    const html = render(
      <AppShell>
        <p>内容</p>
      </AppShell>,
    );
    expect(html).not.toContain('class="avatar"');
  });
});

describe('SpaceCard', () => {
  it('显示名称、待批阅数和统计', () => {
    const space: SpaceDTO = {
      id: 'sp_1',
      name: '个人基础设施',
      description: EVIL,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      counts: { pages: 14, pending: 3, reviewed: 1, archived: 5, folders: 6, keys: 2 },
    };
    const html = render(<SpaceCard space={space} />);
    expect(html).toContain('href="/s/sp_1"');
    expect(html).toContain('待批阅');
    expect(html).toMatch(/class="sc-num">3</);
    expect(html).toMatch(/<b>14<\/b> 个页面/);
    expect(html).toMatch(/<b>6<\/b> 个目录/);
    expect(html).toMatch(/<b>2<\/b> 个 key/);
    expect(html).not.toContain('<img');
  });

  it('有工作台的空间不写事项里「等你 N 件」，事项数、待批阅、待阅照旧；没有工作台时照旧', () => {
    const space: SpaceDTO = {
      id: 'sp_1',
      name: '照片归档',
      description: '',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      counts: { pages: 14, pending: 3, pendingReports: 1, reviewed: 0, archived: 0, folders: 6, keys: 2, live: 4, items: 4, itemsNeedYou: 2 },
    };
    const items = (dashboards: SpaceDTO['dashboards']) => render(<SpaceCard space={{ ...space, dashboards }} />).match(/<p class="sc-items">.*?<\/p>/)![0].replace(/<[^>]+>/g, '');
    expect(items([{ slug: 'work-progress', hasSnapshot: true }])).toBe('事项 4 件');
    expect(items(undefined)).toBe('事项 4 件等你 2 件');
    expect(items([{ slug: 'work-progress', hasSnapshot: false }])).toBe('事项 4 件等你 2 件');
    expect(render(<SpaceCard space={{ ...space, dashboards: [{ slug: 'work-progress' }] }} />)).toContain('2 份待批阅 · 1 份待阅');
  });

  it('没有待批阅时显示对勾和安静的文字，不出现琥珀点', () => {
    const space: SpaceDTO = {
      id: 'sp_2',
      name: '个人笔记',
      description: '',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      counts: { pages: 0, pending: 0, reviewed: 0, archived: 0, folders: 0, keys: 0 },
    };
    const html = render(<SpaceCard space={space} />);
    expect(html).toContain('没有待批阅');
    expect(html).toContain('还没有页面');
    expect(html).not.toContain('mark needs');
    expect(html).not.toContain('sc-num');
  });

  describe('待处理里有汇报', () => {
    const card = (pending: number, pendingReports?: number) =>
      render(
        <SpaceCard
          space={{
            id: 'sp_3',
            name: '工作',
            description: '',
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z',
            counts: { pages: 9, pending, pendingReports, reviewed: 1, archived: 0, folders: 0, keys: 1 },
          }}
        />,
      );
    const label = (html: string) => html.match(/<span class="sc-label">(.*?)<\/span><span class="sc-big">/)?.[1].replace(/<span class="mark needs"[^>]*><\/span>/, '');

    it('两类都有：小字分开写，大数字是合计', () => {
      const html = card(5, 2);
      expect(label(html)).toBe('3 份待批阅 · 2 份待阅');
      expect(html).toMatch(/class="sc-num">5</);
      expect(html).toContain('mark needs');
    });

    it('只有汇报：写「待阅」', () => {
      const html = card(2, 2);
      expect(label(html)).toBe('待阅');
      expect(html).toMatch(/class="sc-num">2</);
    });

    it('只有方案、或者旧服务端没有 pendingReports：和以前一样', () => {
      const plain = card(3, 0);
      expect(label(plain)).toBe('待批阅');
      expect(plain).toMatch(/class="sc-num">3</);
      expect(card(3)).toBe(plain);
    });
  });
});

describe('LoginPage', () => {
  it('未登录时显示用户名和密码表单', () => {
    const html = render(<LoginPage />, '/login?next=%2Fs%2Fsp_1');
    expect(html).toContain('name="username"');
    expect(html).toContain('type="password"');
    expect(html).toContain('用邀请码注册');
  });

  it('会话还在加载时不显示表单', () => {
    mocks.session.status = 'loading';
    const html = render(<LoginPage />, '/login');
    expect(html).not.toContain('name="username"');
    mocks.session.status = 'ready';
  });
});
