import { Component, lazy, Suspense, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { networkProblemText } from './api';
import { EmptyState } from './components/EmptyState';
import { useOnline, useReconnect } from './ui/network';
import { useSession } from './session';

// 页面组件按路由懒加载。
const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const ApplyPage = lazy(() => import('./pages/ApplyPage'));
const ApplyStatusPage = lazy(() => import('./pages/ApplyStatusPage'));
const AdminPage = lazy(() => import('./pages/AdminPage'));
const SpacesPage = lazy(() => import('./pages/SpacesPage'));
const SpacePage = lazy(() => import('./pages/SpacePage'));
const DashboardPage = lazy(() => import('./dashboard/DashboardPage'));
const SpaceSettingsPage = lazy(() => import('./pages/SpaceSettingsPage'));
const AccountPage = lazy(() => import('./pages/AccountPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const ReviewPage = lazy(() => import('./review/ReviewPage'));
const NextPendingPage = lazy(() => import('./pages/NextPendingPage'));

function Loading() {
  return <div className="center-pad">加载中…</div>;
}

/**
 * 会话没拉下来时的整页。离线：说清楚，联网后 SessionProvider 自动重新拉取（独立窗口里没有刷新按钮）；
 * 服务器出错：给一个重试按钮。这里不引图标和顶栏，保持首屏代码小。
 */
export function SessionUnavailable({ offline, busy, onRetry }: { offline: boolean; busy: boolean; onRetry: () => void }) {
  return (
    <div className="center-pad">
      <EmptyState
        title={offline ? '现在离线' : '暂时连不上服务器'}
        actions={
          <button type="button" className="btn" disabled={busy} onClick={onRetry}>
            {busy ? '正在重试…' : '重试'}
          </button>
        }
      >
        {offline ? `${networkProblemText()}。联网后会自动重新连接，不用手动刷新。` : '服务器暂时没有响应，请稍后重试。'}
      </EmptyState>
    </div>
  );
}

/** 需要登录的路由：未登录跳到 /login?next=<原地址>。 */
function RequireAuth({ children }: { children: ReactNode }) {
  const { status, user, refresh } = useSession();
  const location = useLocation();
  const online = useOnline();
  const [retrying, setRetrying] = useState(false);
  if (status === 'loading') return <Loading />;
  if (status === 'error') {
    const retry = () => {
      setRetrying(true);
      void refresh().finally(() => setRetrying(false));
    };
    return <SessionUnavailable offline={!online} busy={retrying} onRetry={retry} />;
  }
  if (!user) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <>{children}</>;
}

/**
 * 页面代码没加载出来时的整页（断网且这一页还没缓存到本机、部署后旧页面取不到新文件，或者页面渲染出错）。
 * 只能重新加载页面：React 会记住懒加载失败的结果。离线时联网后自动重新加载。
 */
export function PageLoadFailed({ offline }: { offline: boolean }) {
  useReconnect(() => window.location.reload());
  return (
    <div className="center-pad">
      <EmptyState
        title={offline ? '现在离线' : '这一页没加载出来'}
        actions={
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>
            重新加载
          </button>
        }
      >
        {offline ? `${networkProblemText()}，这一页还没存到本机。联网后会自动重新加载。` : '可能是应用刚更新过，重新加载一次就好。'}
      </EmptyState>
    </div>
  );
}

function PageLoadFailedView() {
  return <PageLoadFailed offline={!useOnline()} />;
}

/** 接住页面渲染时抛出的错误（含懒加载失败），换成 PageLoadFailed，不留白屏。换了地址就重新渲染。 */
export class PageErrorBoundary extends Component<{ path: string; children: ReactNode }, { failed: boolean; path: string }> {
  override state = { failed: false, path: this.props.path };
  static getDerivedStateFromError(): Partial<{ failed: boolean }> {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: { path: string }, state: { failed: boolean; path: string }) {
    return props.path === state.path ? null : { failed: false, path: props.path };
  }
  override render() {
    return this.state.failed ? <PageLoadFailedView /> : this.props.children;
  }
}

/**
 * 路由表：
 * /login                    登录
 * /register                 用邀请码注册（?code= 预填邀请码）
 * /invite/:token            上一版的一次性邀请链接，继续能用（同一个注册页，不显示邀请码输入框）
 * /apply                    申请邀请码（入口关闭时显示已关闭）
 * /apply/:token             申请人的专属查询链接：待处理 / 已通过（邀请码 + 去注册）/ 未通过
 * /                         空间列表
 * /s/:spaceId               空间：目录树 + 页面列表（?folder=fd_… | root，?status=pending|reviewed|collected|archived）；
 *                           不带参数时，空间有工作台就换到工作台；没有工作台、有事项或展示页的，从别处进来落在看板。
 *                           ?status=all 是写明了的「全部页面」，不换
 * /s/:spaceId/board         空间的看板：事项和展示页（有工作台的空间里叫「历史看板」）
 * /s/:spaceId/dashboard/:slug  工作台：项目进展、在做、待决定（?view=、?project=、?task=…，见 dashboard/url.ts）；不写 slug 时换到 work-progress
 * /s/:spaceId/settings      空间设置（?tab=overview|keys）
 * /p/:pageId                批阅视图（?v=版本号）
 * /next                     打开下一份待批阅（主屏幕图标长按菜单里的快捷方式）
 * /account                  用户设置（账号信息、改密码）
 * /admin                    管理后台，只有管理员（?tab=requests|invites|users）
 */
export function App() {
  const { pathname } = useLocation();
  return (
    <PageErrorBoundary path={pathname}>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/invite/:token" element={<RegisterPage />} />
          <Route path="/apply" element={<ApplyPage />} />
          <Route path="/apply/:token" element={<ApplyStatusPage />} />
          <Route path="/" element={<RequireAuth><SpacesPage /></RequireAuth>} />
          <Route path="/s/:spaceId" element={<RequireAuth><SpacePage /></RequireAuth>} />
          <Route path="/s/:spaceId/board" element={<RequireAuth><SpacePage /></RequireAuth>} />
          <Route path="/s/:spaceId/dashboard" element={<RequireAuth><DashboardPage /></RequireAuth>} />
          <Route path="/s/:spaceId/dashboard/:slug" element={<RequireAuth><DashboardPage /></RequireAuth>} />
          <Route path="/s/:spaceId/settings" element={<RequireAuth><SpaceSettingsPage /></RequireAuth>} />
          <Route path="/p/:pageId" element={<RequireAuth><ReviewPage /></RequireAuth>} />
          <Route path="/next" element={<RequireAuth><NextPendingPage /></RequireAuth>} />
          <Route path="/account" element={<RequireAuth><AccountPage /></RequireAuth>} />
          <Route path="/admin" element={<RequireAuth><AdminPage /></RequireAuth>} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </PageErrorBoundary>
  );
}
