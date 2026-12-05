import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../session', () => ({
  useSession: () => ({
    user: { id: 'us_1', username: 'alice', email: null, isAdmin: false, createdAt: '2026-12-01T00:00:00Z' },
    version: 'abc1234',
    publicUrl: 'https://briefing.example.com',
    adminPending: 0,
    inviteRequestsOpen: false,
    logout: async () => {},
  }),
}));

const AccountPage = (await import('./AccountPage')).default;

describe('用户设置页的「装到手机或平板」', () => {
  it('显示卡片，告诉用户在手机上打开哪个地址', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AccountPage />
      </MemoryRouter>,
    );
    expect(html).toContain('<h3>装到手机或平板</h3>');
    // 测试环境（Node）既不是 iOS 也没有安装事件：给一般说法，地址取 PUBLIC_URL 的主机名
    expect(html).toContain('<b class="install-host">briefing.example.com</b>');
    expect(html).not.toContain('https://briefing.example.com</b>');
  });
});
