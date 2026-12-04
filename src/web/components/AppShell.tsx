import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useSession } from '../session';

export interface AppShellProps {
  /** 当前所在空间；顶栏显示空间切换。 */
  space?: { id: string; name: string } | null;
  /** 顶栏左侧额外的按钮（手机上打开目录抽屉）。 */
  leading?: ReactNode;
  children: ReactNode;
}

/**
 * 登录后页面的外壳：顶栏（logo、空间、用户菜单）+ 内容。
 * 接口（props）由 leader 定，内部实现和样式归 F1；F2 的批阅页也用它。
 */
export function AppShell({ space, leading, children }: AppShellProps) {
  const { user } = useSession();
  return (
    <>
      <header className="topbar">
        {leading}
        <Link to="/" className="logo">
          <i />
          Agent Briefing
        </Link>
        {space ? (
          <Link to={`/s/${space.id}`} className="space-switch">
            {space.name}
          </Link>
        ) : null}
        <span className="grow" />
        {user ? (
          <Link to="/account" className="avatar" title={user.username}>
            {user.username.slice(0, 1).toUpperCase()}
          </Link>
        ) : null}
      </header>
      <main>{children}</main>
    </>
  );
}
