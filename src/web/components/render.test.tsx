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

const { AppShell } = await import('./AppShell');
const { PageList, decisionText } = await import('./PageList');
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

  it('decisionText 只对待批阅且有必答题的页面', () => {
    expect(decisionText({ status: 'pending', requiredCount: 1 })).toBe('1 项必答');
    expect(decisionText({ status: 'pending', requiredCount: 0 })).toBeNull();
    expect(decisionText({ status: 'reviewed', requiredCount: 2 })).toBeNull();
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
