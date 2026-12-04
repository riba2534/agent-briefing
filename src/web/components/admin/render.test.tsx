import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { AdminUserDTO, InviteDTO, InviteRequestDTO, UserDTO } from '../../../shared/web-api';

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
vi.mock('../../session', () => ({ useSession: () => mocks.session }));

const { RequestCard } = await import('./RequestsTab');
const { InviteTable } = await import('./InvitesTab');
const { UserTable } = await import('./UsersTab');
const { AppShell } = await import('../AppShell');
const AdminPage = (await import('../../pages/AdminPage')).default;
const AccountPage = (await import('../../pages/AccountPage')).default;

/** 会话里的待处理数和入口开关（SessionProvider 拉到或后台写回的值）。 */
function setSummary(pending: number, open: boolean): void {
  mocks.session.adminPending = pending;
  mocks.session.inviteRequestsOpen = open;
}

function render(node: ReactNode, url = '/'): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[url]}>{node}</MemoryRouter>);
}

const EVIL = '<img src=x onerror=alert(1)>';
const now = new Date('2026-12-04T12:00:00Z');
const admin: UserDTO = { id: 'us_1', username: 'admin', email: null, isAdmin: true, createdAt: '2026-12-01T00:00:00Z' };
const alice: UserDTO = { id: 'us_2', username: 'alice', email: null, isAdmin: false, createdAt: '2026-12-02T00:00:00Z' };
const noop = () => {};

function request(over: Partial<InviteRequestDTO>): InviteRequestDTO {
  return {
    id: 'rq_1',
    name: EVIL,
    contact: `mailto:${EVIL}@briefing.example.com`,
    reason: `第一行\n${EVIL}`,
    status: 'pending',
    createdAt: '2026-12-04T10:00:00Z',
    decidedAt: null,
    decidedByUsername: null,
    rejectReason: null,
    invite: null,
    ...over,
  };
}

function invite(over: Partial<InviteDTO>): InviteDTO {
  return {
    id: 'iv_1',
    kind: 'code',
    code: '7KQM-W4XR-9HZD',
    registerUrl: 'https://briefing.example.com/register?code=7KQM-W4XR-9HZD',
    note: EVIL,
    createdAt: '2026-12-03T00:00:00Z',
    createdByUsername: 'admin',
    expiresAt: '2026-12-10T12:00:00Z',
    maxUses: 3,
    useCount: 1,
    revokedAt: null,
    status: 'active',
    users: [{ id: 'us_2', username: EVIL, createdAt: '2026-12-03T01:00:00Z' }],
    request: { id: 'rq_1', name: EVIL },
    ...over,
  };
}

describe('RequestCard', () => {
  it('申请人填的内容按纯文本输出，联系方式不变成链接', () => {
    const html = render(
      <RequestCard request={request({ status: 'rejected', decidedAt: now.toISOString(), rejectReason: EVIL })} now={now} onApprove={noop} onReject={noop} onDelete={noop} />,
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('href=');
    expect(html).toContain('第一行\n&lt;img');
    expect(html).toContain('未通过');
    expect(html).toContain('原因：&lt;img');
  });

  it('待处理有通过、拒绝、删除；已处理只能删除', () => {
    const pending = render(<RequestCard request={request({})} now={now} onApprove={noop} onReject={noop} onDelete={noop} />);
    expect(pending).toContain('待处理');
    expect(pending).toContain('>通过</button>');
    expect(pending).toContain('>拒绝</button>');
    expect(pending).toContain('>删除</button>');

    const approved = render(
      <RequestCard
        request={request({
          status: 'approved',
          decidedAt: now.toISOString(),
          decidedByUsername: 'admin',
          invite: { id: 'iv_1', code: '7KQM-W4XR-9HZD', status: 'active', useCount: 0, maxUses: 1 },
        })}
        now={now}
        onApprove={noop}
        onReject={noop}
        onDelete={noop}
      />,
    );
    expect(approved).toContain('已通过');
    expect(approved).toContain('7KQM-W4XR-9HZD');
    expect(approved).toContain('已用 0 / 1');
    expect(approved).toContain('aria-label="复制邀请码 7KQM-W4XR-9HZD"');
    expect(approved).not.toContain('>通过</button>');
    expect(approved).toContain('>删除</button>');

    const gone = render(<RequestCard request={request({ status: 'approved', decidedAt: now.toISOString() })} now={now} onApprove={noop} onReject={noop} onDelete={noop} />);
    expect(gone).toContain('邀请码已被删除');
  });
});

describe('InviteTable', () => {
  const html = render(
    <InviteTable
      items={[
        invite({}),
        invite({ id: 'iv_2', code: 'ABCD-EFGH-JKMN', registerUrl: 'https://briefing.example.com/register?code=ABCD-EFGH-JKMN', status: 'exhausted', useCount: 3, users: [], request: null, note: '' }),
        invite({ id: 'iv_3', kind: 'link', code: null, registerUrl: null, maxUses: 1, useCount: 0, status: 'revoked', users: [], request: null, expiresAt: null }),
      ]}
      now={now}
      onRevoke={noop}
      onDelete={noop}
    />,
  );
  it('备注、用户名、申请人称呼按纯文本输出', () => {
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
  it('列：邀请码、已用、有效期、状态；有效的能吊销，其余能删除', () => {
    expect(html).toContain('7KQM-W4XR-9HZD');
    expect(html).toContain('1 / 3');
    expect(html).toContain('2026-12-10');
    expect(html).toContain('剩 6 天');
    expect(html).toContain('有效');
    expect(html).toContain('已用完');
    expect(html).toContain('已吊销');
    expect(html).toContain('长期');
    expect((html.match(/>吊销<\/button>/g) ?? []).length).toBe(1);
    expect((html.match(/>删除<\/button>/g) ?? []).length).toBe(2);
    expect(html).toContain('无备注');
  });
  it('服务端说有效、本地时钟已过到期时间：显示已过期，但仍然给吊销（服务端还不允许删除）', () => {
    const late = render(
      <InviteTable items={[invite({ expiresAt: '2026-12-03T00:00:00Z' })]} now={now} onRevoke={noop} onDelete={noop} />,
    );
    expect(late).toContain('已过期');
    expect((late.match(/>吊销<\/button>/g) ?? []).length).toBe(1);
    expect(late).not.toContain('>删除</button>');
  });
  it('旧邀请链接不能复制', () => {
    expect(html).toContain('旧邀请链接');
    expect((html.match(/>复制链接<\/button>/g) ?? []).length).toBe(2);
    expect((html.match(/class="code-text"/g) ?? []).length).toBe(2);
  });
});

describe('UserTable', () => {
  const users: AdminUserDTO[] = [
    { ...admin, invite: null },
    { ...alice, username: EVIL, email: EVIL, invite: { id: 'iv_1', code: '7KQM-W4XR-9HZD', note: EVIL } },
    { ...alice, id: 'us_3', username: 'carol', invite: { id: 'iv_9', code: null, note: '' } },
  ];
  const html = render(<UserTable items={users} currentUserId="us_1" now={now} onDelete={noop} />);
  it('用户名、邮箱、备注按纯文本输出', () => {
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
  it('注册方式；只有普通用户能删除', () => {
    expect(html).toContain('管理员初始化');
    expect(html).toContain('7KQM-W4XR-9HZD');
    expect(html).toContain('旧邀请链接');
    expect(html).toContain('（你）');
    expect((html.match(/>删除<\/button>/g) ?? []).length).toBe(2);
    expect(html).toContain('aria-label="删除用户 carol"');
  });
});

describe('头像上的待处理记号', () => {
  it('管理员有待处理时头像带琥珀点，读屏念出数量', () => {
    mocks.session.user = admin;
    setSummary(3, true);
    const html = render(
      <AppShell>
        <p>内容</p>
      </AppShell>,
    );
    expect(html).toContain('class="avatar has-badge"');
    expect(html).toContain('aria-label="用户菜单（admin），3 条待处理申请"');
    expect(html).toContain('class="avatar-badge"');
    mocks.session.user = null;
  });

  it('没有待处理、或不是管理员时没有记号', () => {
    mocks.session.user = admin;
    setSummary(0, true);
    expect(render(<AppShell>x</AppShell>)).toContain('>A</button>');
    // 普通用户的待处理数恒为 0（SessionProvider 只给管理员拉，换账号时清零）
    mocks.session.user = alice;
    const html = render(<AppShell>x</AppShell>);
    expect(html).not.toContain('avatar-badge');
    expect(html).toContain('aria-label="用户菜单（alice）"');
    mocks.session.user = null;
  });
});

describe('AdminPage', () => {
  it('不是管理员时只显示提示', () => {
    mocks.session.user = alice;
    const html = render(<AdminPage />, '/admin');
    expect(html).toContain('只有管理员能访问这个页面');
    expect(html).not.toContain('role="tablist"');
    mocks.session.user = null;
  });

  it('管理员：三个分段，「申请」上显示待处理数，按 ?tab= 选中', () => {
    mocks.session.user = admin;
    setSummary(2, true);
    const html = render(<AdminPage />, '/admin?tab=users');
    expect(html).toContain('管理后台');
    expect(html).toMatch(/href="\/admin"[^>]*>申请<span class="n hot">2<span class="sr-only"> 条待处理<\/span><\/span><\/a>/);
    expect(html).toMatch(/aria-selected="true" class="on" href="\/admin\?tab=users"/);
    expect(html).toMatch(/aria-selected="false" href="\/admin\?tab=invites"/);
    mocks.session.user = null;
  });
});

describe('AccountPage', () => {
  it('管理员看到「管理后台」卡片和待处理数，不再有邀请、用户卡片', () => {
    mocks.session.user = admin;
    setSummary(4, false);
    const html = render(<AccountPage />, '/account');
    expect(html).toContain('进入管理后台');
    expect(html).toContain('href="/admin"');
    expect(html).toContain('4 条待处理申请');
    expect(html).toContain('申请入口关着');
    expect(html).not.toContain('生成邀请链接');
    mocks.session.user = null;
  });

  it('普通用户没有这张卡片', () => {
    mocks.session.user = alice;
    const html = render(<AccountPage />, '/account');
    expect(html).not.toContain('管理后台');
    mocks.session.user = null;
  });
});
