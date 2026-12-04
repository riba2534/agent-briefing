import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { useSession } from './session';

// 页面组件按路由懒加载。文件归属：pages/* 归 F1，review/* 归 F2。
const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const SpacesPage = lazy(() => import('./pages/SpacesPage'));
const SpacePage = lazy(() => import('./pages/SpacePage'));
const SpaceSettingsPage = lazy(() => import('./pages/SpaceSettingsPage'));
const AccountPage = lazy(() => import('./pages/AccountPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const ReviewPage = lazy(() => import('./review/ReviewPage'));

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
 * 路由表（leader 负责）：
 * /login                    登录
 * /invite/:token            邀请注册
 * /                         空间列表
 * /s/:spaceId               空间：目录树 + 页面列表（?folder=fd_… | root，?status=pending|reviewed|collected|archived）
 * /s/:spaceId/settings      空间设置（?tab=overview|keys）
 * /p/:pageId                批阅视图（?v=版本号）
 * /account                  用户设置（改密码；管理员另有邀请与用户）
 */
export function App() {
  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/invite/:token" element={<RegisterPage />} />
        <Route path="/" element={<RequireAuth><SpacesPage /></RequireAuth>} />
        <Route path="/s/:spaceId" element={<RequireAuth><SpacePage /></RequireAuth>} />
        <Route path="/s/:spaceId/settings" element={<RequireAuth><SpaceSettingsPage /></RequireAuth>} />
        <Route path="/p/:pageId" element={<RequireAuth><ReviewPage /></RequireAuth>} />
        <Route path="/account" element={<RequireAuth><AccountPage /></RequireAuth>} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}
