import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { InviteRequestStatusResponse, UserDTO } from '../../shared/web-api';

// 公开页（登录、注册、申请、查询）的静态渲染：只看首屏结构和属性，不发请求（effect 不执行）。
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

const LoginPage = (await import('./LoginPage')).default;
const RegisterPage = (await import('./RegisterPage')).default;
const ApplyPage = (await import('./ApplyPage')).default;
const { ApplyStatusView } = await import('./ApplyStatusPage');

function render(node: ReactNode, url = '/'): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[url]}>{node}</MemoryRouter>);
}
function renderRegister(url: string): string {
  return render(
    <Routes>
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/invite/:token" element={<RegisterPage />} />
    </Routes>,
    url,
  );
}
function withRequests<T>(open: boolean, fn: () => T): T {
  mocks.session.inviteRequestsOpen = open;
  try {
    return fn();
  } finally {
    mocks.session.inviteRequestsOpen = true;
  }
}

const EVIL = '<img src=x onerror=alert(1)>';

describe('LoginPage', () => {
  it('底部是「用邀请码注册」，申请入口打开时再加「申请邀请码」', () => {
    const open = render(<LoginPage />, '/login');
    expect(open).toContain('href="/register"');
    expect(open).toContain('用邀请码注册');
    expect(open).toContain('href="/apply"');
    const closed = withRequests(false, () => render(<LoginPage />, '/login'));
    expect(closed).toContain('href="/register"');
    expect(closed).not.toContain('href="/apply"');
  });
});

describe('RegisterPage', () => {
  it('/register：邀请码一栏在最前，必填，入口打开时有申请链接', () => {
    const html = renderRegister('/register');
    expect(html).toContain('name="invite-code"');
    expect(html.indexOf('name="invite-code"')).toBeLessThan(html.indexOf('name="username"'));
    expect(html).toContain('12 位字母和数字');
    expect(html).toContain('href="/apply"');
    expect(html).toContain('href="/login"');
    expect(withRequests(false, () => renderRegister('/register'))).not.toContain('href="/apply"');
  });

  it('?code= 预填并整理成显示形式，然后检查一次', () => {
    const html = renderRegister('/register?code=7kqm-w4xr-9hzd');
    expect(html).toContain('value="7KQM-W4XR-9HZD"');
    expect(html).toContain('正在检查邀请码');
  });

  it('预填的邀请码格式就不对：直接报错，不发检查请求', () => {
    const html = renderRegister('/register?code=abc');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('正在检查邀请码');
  });

  it('/invite/:token：先检查邀请链接，表单里没有邀请码一栏', () => {
    const html = renderRegister('/invite/Zm9vYmFyLWV4YW1wbGVfdG9rZW4');
    expect(html).toContain('正在检查邀请链接');
    expect(html).not.toContain('name="invite-code"');
  });
});

describe('ApplyPage', () => {
  it('表单：称呼、联系方式、申请理由（字数）；机器人字段在屏幕外、聚焦不到、读屏跳过', () => {
    const html = render(<ApplyPage />, '/apply');
    expect(html).toContain('name="name"');
    expect(html).toContain('name="contact"');
    expect(html).toMatch(/<textarea[^>]*name="reason"/);
    expect(html).toContain('0 / 1000');
    expect(html).toContain('管理员会在站外联系你');
    const trap = /<div class="apply-trap" aria-hidden="true">.*?<\/div>/.exec(html)?.[0] ?? '';
    expect(trap).toContain('tabindex="-1"');
    // 不能用浏览器和密码管理器会自动填充的名字，并显式让它们忽略
    expect(trap).not.toMatch(/name="(website|url|homepage|email|name)"/);
    expect(trap).toMatch(/autocomplete="off"/i);
    expect(trap).toContain('data-1p-ignore="true"');
    expect(trap).toContain('data-lpignore="true"');
    expect(trap).toMatch(/autocomplete="off"/i);
    expect(trap).not.toContain('type="hidden"');
    expect(html).not.toContain('display:none');
  });

  it('入口关闭：显示已关闭和去登录、去注册', () => {
    const html = withRequests(false, () => render(<ApplyPage />, '/apply'));
    expect(html).toContain('申请入口');
    expect(html).toContain('暂时关闭');
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/register"');
    expect(html).not.toContain('name="contact"');
  });

  it('会话还在加载时不显示表单，也不显示已关闭', () => {
    mocks.session.status = 'loading';
    try {
      const html = render(<ApplyPage />, '/apply');
      expect(html).not.toContain('name="contact"');
      expect(html).not.toContain('暂时关闭');
    } finally {
      mocks.session.status = 'ready';
    }
  });
});

describe('ApplyStatusView', () => {
  const base: InviteRequestStatusResponse = {
    status: 'pending',
    name: EVIL,
    createdAt: '2026-12-04T02:42:00Z',
    decidedAt: null,
    rejectReason: null,
    invite: null,
  };
  const invite = (status: 'active' | 'exhausted' | 'expired' | 'revoked') => ({
    code: '7KQM-W4XR-9HZD',
    status,
    expiresAt: null,
    registerUrl: 'https://briefing.example.com/register?code=7KQM-W4XR-9HZD',
  });
  const approved = (inv: InviteRequestStatusResponse['invite']): InviteRequestStatusResponse => ({
    ...base,
    status: 'approved',
    decidedAt: '2026-12-05T03:00:00Z',
    invite: inv,
  });
  const view = (data: InviteRequestStatusResponse) => render(<ApplyStatusView data={data} />, '/apply/tok');

  it('称呼按纯文本显示', () => {
    const html = view(base);
    expect(html).not.toContain(EVIL);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('待处理：琥珀点「待处理」和说明', () => {
    const html = view(base);
    expect(html).toContain('mark needs');
    expect(html).toContain('待处理');
    expect(html).toContain('管理员处理后，这个页面会显示结果');
    expect(html).not.toContain('去注册');
  });

  it('已通过且能用：邀请码可复制、长期有效、去注册带上邀请码', () => {
    const html = view(approved(invite('active')));
    expect(html).toContain('data-testid="invite-code"');
    expect(html).toContain('7KQM-W4XR-9HZD');
    expect(html).toContain('长期有效');
    expect(html).toContain('href="/register?code=7KQM-W4XR-9HZD"');
    expect(html).toContain('去注册');
  });

  it('邀请码已用完、已过期、已吊销、已删除：不显示去注册', () => {
    for (const data of [approved(invite('exhausted')), approved(invite('expired')), approved(invite('revoked')), approved(null)]) {
      const html = view(data);
      expect(html).not.toContain('href="/register?code=');
      expect(html).not.toContain('data-testid="invite-code"');
      expect(html).toContain('联系管理员');
    }
    expect(view(approved(null))).toContain('删除');
  });

  it('未通过：原因按纯文本显示', () => {
    const html = view({ ...base, status: 'rejected', decidedAt: '2026-12-05T03:00:00Z', rejectReason: EVIL });
    expect(html).toContain('未通过');
    expect(html).not.toContain(EVIL);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
