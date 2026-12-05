import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { useSession } from './session';

// 页面组件按路由懒加载。
const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const ApplyPage = lazy(() => import('./pages/ApplyPage'));
const ApplyStatusPage = lazy(() => import('./pages/ApplyStatusPage'));
const AdminPage = lazy(() => import('./pages/AdminPage'));
const SpacesPage = lazy(() => import('./pages/SpacesPage'));
const SpacePage = lazy(() => import('./pages/SpacePage'));
const SpaceSettingsPage = lazy(() => import('./pages/SpaceSettingsPage'));
const AccountPage = lazy(() => import('./pages/AccountPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const ReviewPage = lazy(() => import('./review/ReviewPage'));
const NextPendingPage = lazy(() => import('./pages/NextPendingPage'));

function Loading() {
  return <div className="center-pad">加载中…</div>;
}

/** 需要登录的路由：未登录跳到 /login?next=<原地址>。 */
function RequireAuth({ children }: { children: ReactNode }) {
  const { status, user } = useSession();
  const location = useLocation();
  if (status === 'loading') return <Loading />;
  if (status === 'error') return <div className="center-pad">无法连接服务器，请刷新重试</div>;
  if (!user) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <>{children}</>;
}

/**
 * 路由表：
 * /login                    登录
 * /register                 用邀请码注册（?code= 预填邀请码）
 * /invite/:token            上一版的一次性邀请链接，继续能用（同一个注册页，不显示邀请码输入框）
 * /apply                    申请邀请码（入口关闭时显示已关闭）
 * /apply/:token             申请人的专属查询链接：待处理 / 已通过（邀请码 + 去注册）/ 未通过
 * /                         空间列表
 * /s/:spaceId               空间：目录树 + 页面列表（?folder=fd_… | root，?status=pending|reviewed|collected|archived）
 * /s/:spaceId/settings      空间设置（?tab=overview|keys）
 * /p/:pageId                批阅视图（?v=版本号）
 * /next                     打开下一份待批阅（主屏幕图标长按菜单里的快捷方式）
 * /account                  用户设置（账号信息、改密码）
 * /admin                    管理后台，只有管理员（?tab=requests|invites|users）
 */
export function App() {
  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/invite/:token" element={<RegisterPage />} />
        <Route path="/apply" element={<ApplyPage />} />
        <Route path="/apply/:token" element={<ApplyStatusPage />} />
        <Route path="/" element={<RequireAuth><SpacesPage /></RequireAuth>} />
        <Route path="/s/:spaceId" element={<RequireAuth><SpacePage /></RequireAuth>} />
        <Route path="/s/:spaceId/settings" element={<RequireAuth><SpaceSettingsPage /></RequireAuth>} />
        <Route path="/p/:pageId" element={<RequireAuth><ReviewPage /></RequireAuth>} />
        <Route path="/next" element={<RequireAuth><NextPendingPage /></RequireAuth>} />
        <Route path="/account" element={<RequireAuth><AccountPage /></RequireAuth>} />
        <Route path="/admin" element={<RequireAuth><AdminPage /></RequireAuth>} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}
