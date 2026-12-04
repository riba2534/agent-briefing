import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorMessage } from '../api';
import { useSession } from '../session';
import { useToast } from '../ui/toast';
import type { SpaceDTO } from '../../shared/web-api';
import { Dropdown } from './Dropdown';
import { adminHref, pendingLabel } from '../pages/lib/admin';
import { useAdminSummary } from './admin/summary';
import { IconCaretDown, IconCheck, IconLogout, IconSettings, IconUser } from './icons';
import { LogoMark } from './Logo';
import '../styles/app.css';
import '../styles/admin.css';

export interface AppShellProps {
  /** 当前所在空间；顶栏显示空间切换。 */
  space?: { id: string; name: string } | null;
  /** 顶栏左侧额外的按钮（手机上打开目录抽屉）。 */
  leading?: ReactNode;
  children: ReactNode;
}

/** 顶栏的空间切换（fill 药丸）：打开时拉一次自己的空间列表。 */
function SpaceSwitch({ space }: { space: { id: string; name: string } }) {
  const navigate = useNavigate();
  const [items, setItems] = useState<SpaceDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    setError(null);
    api<{ items: SpaceDTO[] }>('GET', '/api/web/spaces').then(
      (r) => setItems(r.items),
      (err: unknown) => setError(errorMessage(err)),
    );
  };
  return (
    <Dropdown
      className="space-switch-wrap"
      buttonClassName="btn fill sm space-switch"
      menuClassName="space-menu"
      label={`当前空间：${space.name}，切换空间`}
      onOpen={load}
      ready={items !== null || error !== null}
      button={
        <>
          <span className="name">{space.name}</span>
          <IconCaretDown className="caret" />
        </>
      }
    >
      {(close) => (
        <>
          <div className="menu-head">切换空间</div>
          {error ? <div className="menu-note error-text">{error}</div> : null}
          {!items && !error ? <div className="menu-note faint">加载中…</div> : null}
          <div className="menu-scroll">
            {items?.map((s) => {
              const on = s.id === space.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="menuitem"
                  aria-current={on ? 'true' : undefined}
                  className={`menu-item${on ? ' on' : ''}`}
                  onClick={() => {
                    close();
                    navigate(`/s/${encodeURIComponent(s.id)}`);
                  }}
                >
                  <span className="menu-check">{on ? <IconCheck /> : null}</span>
                  <span className="menu-label">{s.name}</span>
                  {s.counts.pending > 0 ? (
                    <span className="menu-count hot" title={`待批阅 ${s.counts.pending} 个`}>
                      {s.counts.pending}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <div className="menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              close();
              navigate('/');
            }}
          >
            <span className="menu-check" />
            全部空间
          </button>
        </>
      )}
    </Dropdown>
  );
}

/** 退出登录：请求失败时提示一句，无论成败都回到登录页。 */
export function useLogout(): { busy: boolean; logout: () => Promise<void> } {
  const { logout } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await logout();
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      setBusy(false);
      navigate('/login', { replace: true });
    }
  };
  return { busy, logout: run };
}

/** 头像菜单（圆形 fill 按钮）：用户设置、管理后台（管理员）、退出登录。有待处理申请时头像上有琥珀点。 */
function UserMenu() {
  const { user } = useSession();
  const { busy, logout } = useLogout();
  const summary = useAdminSummary();
  if (!user) return null;
  const initial = user.username.slice(0, 1).toUpperCase();
  const pending = user.isAdmin ? (summary?.pending ?? 0) : 0;
  return (
    <Dropdown
      align="right"
      buttonClassName={pending > 0 ? 'avatar has-badge' : 'avatar'}
      label={pending > 0 ? `用户菜单（${user.username}），${pendingLabel(pending)}` : `用户菜单（${user.username}）`}
      title={pending > 0 ? `${user.username} · ${pendingLabel(pending)}` : user.username}
      button={
        pending > 0 ? (
          <>
            {initial}
            <span className="avatar-badge" aria-hidden="true" />
          </>
        ) : (
          initial
        )
      }
    >
      {(close) => (
        <>
          <div className="menu-user">
            <span className="menu-user-avatar" aria-hidden="true">
              {initial}
            </span>
            <span className="menu-user-text">
              <span className="menu-user-name">{user.username}</span>
              <span className="menu-user-role">{user.isAdmin ? '管理员' : '已登录'}</span>
            </span>
          </div>
          <div className="menu-sep" />
          <Link to="/account" role="menuitem" className="menu-item" onClick={close}>
            <IconUser />
            用户设置
          </Link>
          {user.isAdmin ? (
            <Link to={adminHref('requests')} role="menuitem" className="menu-item" onClick={close}>
              <IconSettings />
              <span className="menu-label">管理后台</span>
              {pending > 0 ? (
                <span className="menu-count hot">
                  {pending}
                  <span className="sr-only"> 条待处理申请</span>
                </span>
              ) : null}
            </Link>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            disabled={busy}
            onClick={() => {
              close();
              void logout();
            }}
          >
            <IconLogout />
            退出登录
          </button>
        </>
      )}
    </Dropdown>
  );
}

/**
 * 登录后页面的外壳：粘顶的半透明顶栏（logo、空间切换药丸、头像菜单）+ 内容。
 * 手机上有空间时收起字标，只留 logo 记号和空间药丸。
 * 接口（props）由 leader 定；所有登录后的页面（含批阅页）都用它。
 */
export function AppShell({ space, leading, children }: AppShellProps) {
  return (
    <>
      <header className={`topbar${space ? ' has-space' : ''}`}>
        {leading}
        <Link to="/" className="logo" aria-label="Agent Briefing，回到空间列表">
          <LogoMark />
          <span className="wordmark">Agent Briefing</span>
        </Link>
        {space ? <SpaceSwitch space={space} /> : null}
        <span className="grow" />
        <UserMenu />
      </header>
      <main>{children}</main>
    </>
  );
}
