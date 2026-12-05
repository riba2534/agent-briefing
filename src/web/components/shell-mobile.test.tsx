import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserDTO } from '../../shared/web-api';
import { ApiRequestError } from '../api';

// 应用外壳在手机、平板、独立窗口里的行为：离线与出错的出路、退出前确认、面包屑。只看静态渲染和纯函数。
const mocks = vi.hoisted(() => ({
  online: true,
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
vi.mock('../ui/network', async (orig) => ({ ...(await orig<typeof import('../ui/network')>()), useOnline: () => mocks.online }));

const { errorMessage, networkProblemText } = await import('../api');
const { AUTO_RETRY_GAP_MS, autoRetryDelay, LoadError, shouldAutoRetry } = await import('./StateViews');
const { AuthRetry } = await import('./AuthLayout');
const { Crumbs } = await import('./Crumbs');
const { AppShell, askBeforeLogout, LOGOUT_OFFLINE_TEXT, logoutDraftWarning, runLogout } = await import('./AppShell');
const { SessionUnavailable, PageLoadFailed, PageErrorBoundary } = await import('../App');
const AdminPage = (await import('../pages/AdminPage')).default;

function render(node: ReactNode, url = '/'): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[url]}>{node}</MemoryRouter>);
}

const admin: UserDTO = { id: 'us_1', username: 'alice', email: null, isAdmin: true, createdAt: '2026-12-01T00:00:00Z' };
const offlineError = new TypeError('Failed to fetch');
const serverError = new ApiRequestError(502, null, '请求失败（HTTP 502）');

afterEach(() => {
  mocks.online = true;
  mocks.session.user = null;
  vi.unstubAllGlobals();
});

describe('网络错误的说法', () => {
  it('浏览器明确离线时说没联网，否则说连不上服务器', () => {
    expect(networkProblemText(false)).toBe('设备没有联网');
    expect(networkProblemText(true)).toBe('连不上服务器，可能是网络断了');
    expect(networkProblemText(undefined)).toBe('连不上服务器，可能是网络断了');
  });

  it('errorMessage 对网络错误按当前浏览器状态说，服务器的错误照旧', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(errorMessage(offlineError)).toBe('设备没有联网，联网后再试一次');
    vi.stubGlobal('navigator', { onLine: true });
    expect(errorMessage(offlineError)).toBe('连不上服务器，可能是网络断了，联网后再试一次');
    expect(errorMessage(serverError)).toBe('请求失败（HTTP 502）');
  });
});

describe('LoadError', () => {
  it('没连上服务器：说现在离线、联网后自动重新加载，仍有重试按钮', () => {
    mocks.online = false;
    const html = render(<LoadError error={offlineError} onRetry={() => {}} />);
    expect(html).toContain('现在离线');
    expect(html).toContain('联网后会自动重新加载');
    expect(html).toContain('is-offline');
    expect(html).toContain('重试');
    expect(html).not.toContain('没能加载出来');
  });

  it('服务器出错：显示错误本身', () => {
    const html = render(<LoadError error={serverError} onRetry={() => {}} />);
    expect(html).toContain('没能加载出来');
    expect(html).toContain('请求失败（HTTP 502）');
    expect(html).not.toContain('现在离线');
  });

  it('同一份数据两次自动重试之间至少隔 AUTO_RETRY_GAP_MS，不会连续不停地重试', () => {
    expect(AUTO_RETRY_GAP_MS).toBeGreaterThanOrEqual(1000);
    expect(autoRetryDelay(undefined, 10_000)).toBe(0);
    expect(autoRetryDelay(10_000, 10_000)).toBe(AUTO_RETRY_GAP_MS);
    expect(autoRetryDelay(10_000, 10_000 + 1000)).toBe(AUTO_RETRY_GAP_MS - 1000);
    expect(autoRetryDelay(10_000, 10_000 + AUTO_RETRY_GAP_MS + 5)).toBe(0);
  });

  it('网络错误且已经在线时自动重试；服务器错误、仍离线时不自动重试', () => {
    expect(shouldAutoRetry(offlineError, true)).toBe(true);
    expect(shouldAutoRetry(offlineError, false)).toBe(false);
    expect(shouldAutoRetry(serverError, true)).toBe(false);
    expect(shouldAutoRetry(null, true)).toBe(false);
  });
});

describe('会话没拉下来（RequireAuth）', () => {
  it('离线：说清楚会自动重连，不再让人「刷新」', () => {
    const html = render(<SessionUnavailable offline busy={false} onRetry={() => {}} />);
    expect(html).toContain('现在离线');
    expect(html).toContain('联网后会自动重新连接');
    expect(html).not.toContain('刷新重试');
    expect(html).toContain('>重试</button>');
  });

  it('服务器出错：给重试按钮，重试中禁用', () => {
    const html = render(<SessionUnavailable offline={false} busy onRetry={() => {}} />);
    expect(html).toContain('暂时连不上服务器');
    expect(html).toContain('服务器暂时没有响应');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>正在重试…<\/button>/);
  });
});

describe('页面代码没加载出来', () => {
  it('离线和其他原因各有说法，都有重新加载按钮', () => {
    const off = render(<PageLoadFailed offline />);
    expect(off).toContain('现在离线');
    expect(off).toContain('联网后会自动重新加载');
    expect(off).toContain('重新加载');
    const other = render(<PageLoadFailed offline={false} />);
    expect(other).toContain('这一页没加载出来');
    expect(other).toContain('重新加载');
  });

  it('出错后换了地址就重新渲染页面，同一地址保持出错页', () => {
    expect(PageErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    expect(PageErrorBoundary.getDerivedStateFromProps({ path: '/b' }, { failed: true, path: '/a' })).toEqual({ failed: false, path: '/b' });
    expect(PageErrorBoundary.getDerivedStateFromProps({ path: '/a' }, { failed: true, path: '/a' })).toBeNull();
  });
});

describe('公开页的出错页', () => {
  it('重试之外留一个去登录的出口', () => {
    const html = render(<AuthRetry title="暂时没法查询。" lead="请重试。" onRetry={() => {}} />);
    expect(html).toContain('重试');
    expect(html).toContain('href="/login"');
    expect(html).toContain('去登录');
  });
});

describe('面包屑', () => {
  it('前面几项是链接，最后一项是当前页，文字按纯文本输出', () => {
    const html = render(<Crumbs items={[{ to: '/', label: '全部空间' }, { to: '/s/sp_1', label: '<b>x</b>' }, { label: '空间设置' }]} />);
    expect(html).toContain('aria-label="位置"');
    expect(html).toContain('<a href="/" data-discover="true">全部空间</a>');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).toContain('<span aria-current="page">空间设置</span>');
    expect(html.match(/class="sep"/g)).toHaveLength(2);
  });

  it('管理后台有回到全部空间的面包屑', () => {
    mocks.session.user = admin;
    const html = render(<AdminPage />, '/admin');
    expect(html).toMatch(/<nav class="crumbs" aria-label="位置">.*href="\/"[^>]*>全部空间<\/a>.*管理后台/);
  });
});

describe('退出登录前确认', () => {
  it('本机没有没同步的草稿时直接退出', () => {
    expect(askBeforeLogout(0)).toBe(false);
    mocks.session.user = admin;
    expect(render(<AppShell>内容</AppShell>)).not.toContain('仍然退出');
  });

  it('有没同步的草稿时先弹确认，只陈述退出会删掉它们，不给做不到的建议', () => {
    expect(logoutDraftWarning(2)).toBe('这台设备上还有 2 份批阅草稿没同步到服务器，退出登录后会删掉，删掉后找不回来。');
    expect(logoutDraftWarning(2)).not.toMatch(/建议|打开这些|同步完/);
    expect(askBeforeLogout(2)).toBe(true);
    mocks.session.user = admin;
    const html = render(<AppShell>内容</AppShell>);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('2 份批阅草稿');
    expect(html).toContain('仍然退出');
    expect(html.indexOf('取消')).toBeLessThan(html.indexOf('仍然退出'));
  });

  it('退出请求没联网：不跳转、确认框留着，给出「没联网，退出不了」', async () => {
    askBeforeLogout(2);
    const done = vi.fn();
    await expect(runLogout(() => Promise.reject(new TypeError('Failed to fetch')), done)).rejects.toThrow(LOGOUT_OFFLINE_TEXT);
    expect(LOGOUT_OFFLINE_TEXT).toBe('没联网，退出不了，联网后再试');
    expect(done).not.toHaveBeenCalled();
    mocks.session.user = admin;
    const html = render(<AppShell>内容</AppShell>);
    expect(html).toContain('仍然退出');
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>处理中/);
  });

  it('退出成功（或服务器说会话已失效）：关掉确认框、回登录页', async () => {
    askBeforeLogout(2);
    const done = vi.fn();
    await runLogout(() => Promise.resolve(), done);
    expect(done).toHaveBeenCalledOnce();
    mocks.session.user = admin;
    expect(render(<AppShell>内容</AppShell>)).not.toContain('仍然退出');
  });
});
