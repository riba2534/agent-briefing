import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorMessage } from '../api';
import { useSession } from '../session';
import { useToast } from '../ui/toast';
import type { SpaceDTO } from '../../shared/web-api';
import { Dropdown } from './Dropdown';
import { IconCaretDown } from './icons';
import { LogoMark } from './Logo';
import '../styles/app.css';

export interface AppShellProps {
  /** 当前所在空间；顶栏显示空间切换。 */
  space?: { id: string; name: string } | null;
  /** 顶栏左侧额外的按钮（手机上打开目录抽屉）。 */
  leading?: ReactNode;
  children: ReactNode;
}

/** 顶栏的空间切换：打开时拉一次自己的空间列表。 */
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
      className="hide-m"
      buttonClassName="space-switch"
      label={`当前空间：${space.name}，切换空间`}
      onOpen={load}
      button={
        <>
          <span className="name">{space.name}</span>
          <IconCaretDown className="faint" />
        </>
      }
    >
      {(close) => (
        <>
          <div className="menu-head">切换空间</div>
          {error ? <div className="menu-note error-text">{error}</div> : null}
          {!items && !error ? <div className="menu-note faint">加载中…</div> : null}
          <div className="menu-scroll">
            {items?.map((s) => (
              <button
                key={s.id}
                type="button"
                role="menuitem"
                className={`menu-item${s.id === space.id ? ' on' : ''}`}
                onClick={() => {
                  close();
                  navigate(`/s/${encodeURIComponent(s.id)}`);
                }}
              >
                <span className="menu-label">{s.name}</span>
                {s.counts.pending > 0 ? <span className="menu-count hot">{s.counts.pending}</span> : null}
              </button>
            ))}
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

/** 头像菜单：用户设置、退出登录。 */
function UserMenu() {
  const { user } = useSession();
  const { busy, logout } = useLogout();
  if (!user) return null;
  return (
    <Dropdown
      align="right"
      buttonClassName="avatar"
      label={`用户菜单（${user.username}）`}
      title={user.username}
      button={user.username.slice(0, 1).toUpperCase()}
    >
      {(close) => (
        <>
          <div className="menu-head">
            已登录：<span className="menu-user">{user.username}</span>
            {user.isAdmin ? <span className="chip plain menu-chip">管理员</span> : null}
          </div>
          <Link to="/account" role="menuitem" className="menu-item" onClick={close}>
            用户设置
          </Link>
          <div className="menu-sep" />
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
            退出登录
          </button>
        </>
      )}
    </Dropdown>
  );
}

/**
 * 登录后页面的外壳：顶栏（logo、空间、用户菜单）+ 内容。
 * 接口（props）由 leader 定，内部实现和样式归 F1；F2 的批阅页也用它。
 */
export function AppShell({ space, leading, children }: AppShellProps) {
  return (
    <>
      <header className="topbar">
        {leading}
        <Link to="/" className="logo" aria-label="Agent Briefing，回到空间列表">
          <LogoMark />
          <span>Agent Briefing</span>
        </Link>
        {space ? <SpaceSwitch space={space} /> : null}
        <span className="grow" />
        <UserMenu />
      </header>
      <main>{children}</main>
    </>
  );
}
