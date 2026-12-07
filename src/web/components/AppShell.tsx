import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorMessage } from '../api';
import { useSession } from '../session';
import { useToast } from '../ui/toast';
import { isNetworkError } from '../ui/network';
import { countUnsyncedDrafts } from '../pwa/user-data';
import type { SpaceDTO } from '../../shared/web-api';
import { pendingShort, pendingSummary } from '../pages/lib/space-view';
import { ConfirmDialog } from './dialogs';
import { Dropdown } from './Dropdown';
import { adminHref, pendingLabel } from './admin/nav';
import { IconCaretDown, IconCheck, IconLogout, IconSettings, IconUser } from './icons';
import { LogoMark } from './Logo';
import { InstallMenuItem } from '../pwa/install';
import '../styles/app.css';

export interface AppShellProps {
  /** 当前所在空间；顶栏显示空间切换。 */
  space?: { id: string; name: string } | null;
  /** 顶栏左侧额外的按钮（手机上打开目录抽屉）。 */
  leading?: ReactNode;
  children: ReactNode;
}

/**
 * 菜单里一个空间的待处理数：只有方案（或旧服务端）时照旧只写数字；有汇报时分开写「3 · 2 待阅」，
 * 完整说法（「3 份待批阅 · 2 份待阅」）放 title 和读屏文字里。没有待处理时不显示。
 */
export function SpacePendingCount({ counts }: { counts: SpaceDTO['counts'] }) {
  if (counts.pending <= 0) return null;
  if (!counts.pendingReports) {
    return (
      <span className="menu-count hot" title={`待批阅 ${counts.pending} 个`}>
        {counts.pending}
      </span>
    );
  }
  const full = pendingSummary(counts);
  return (
    <span className="menu-count hot" title={full}>
      <span aria-hidden="true">{pendingShort(counts)}</span>
      <span className="sr-only">{full}</span>
    </span>
  );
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
                  <SpacePendingCount counts={s.counts} />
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

/*
  退出登录。本机还有没同步到服务器的批阅草稿时（离线时写的），先弹确认：退出会清掉本机上属于这个用户的数据。
  顶栏头像菜单和账号页都有退出按钮，确认框和「正在退出」放在模块里共用，确认框由 AppShell 渲染。
*/
interface LogoutState {
  /** 要确认时是没同步的草稿份数，否则为 null */
  confirm: number | null;
  busy: boolean;
}
let logoutState: LogoutState = { confirm: null, busy: false };
const logoutListeners = new Set<() => void>();
function setLogoutState(patch: Partial<LogoutState>): void {
  logoutState = { ...logoutState, ...patch };
  for (const l of logoutListeners) l();
}
function subscribeLogout(l: () => void): () => void {
  logoutListeners.add(l);
  return () => logoutListeners.delete(l);
}
function useLogoutState(): LogoutState {
  return useSyncExternalStore(subscribeLogout, () => logoutState, () => logoutState);
}

/**
 * 退出前确认框里的话。只陈述事实：这些草稿里可能有服务器已经明确拒绝、再也不会同步的（例如旧版本的草稿），
 * 所以不给「联网后打开就会同步」这类做不到的建议。
 */
export function logoutDraftWarning(unsynced: number): string {
  return `这台设备上还有 ${unsynced} 份批阅草稿没同步到服务器，退出登录后会删掉，删掉后找不回来。`;
}

/** 退出请求没连上服务器时的提示：这时还没退出（服务器上的会话还在）。 */
export const LOGOUT_OFFLINE_TEXT = '没联网，退出不了，联网后再试';

/** 点了退出：有没同步的草稿就打开确认框并返回 true（这次先不退出），没有返回 false。 */
export function askBeforeLogout(unsynced: number): boolean {
  if (unsynced <= 0) return false;
  setLogoutState({ confirm: unsynced });
  return true;
}

/**
 * 真正退出：退出成功（或服务器说会话已失效）后关掉确认框、回到登录页。
 * 没连上服务器时什么都不动（不跳转、确认框留着），抛出一句给人看的错误。
 */
export async function runLogout(logout: () => Promise<void>, done: () => void): Promise<void> {
  setLogoutState({ busy: true });
  try {
    await logout();
  } catch (err) {
    throw new Error(isNetworkError(err) ? LOGOUT_OFFLINE_TEXT : errorMessage(err));
  } finally {
    setLogoutState({ busy: false });
  }
  setLogoutState({ confirm: null });
  done();
}

function useRunLogout(): () => Promise<void> {
  const { logout } = useSession();
  const navigate = useNavigate();
  return () => runLogout(logout, () => navigate('/login', { replace: true }));
}

/** 退出登录（头像菜单、账号页共用）：本机有没同步的批阅草稿时先确认；没联网退出不了时提示一句。 */
export function useLogout(): { busy: boolean; logout: () => Promise<void> } {
  const { busy } = useLogoutState();
  const run = useRunLogout();
  const toast = useToast();
  const logout = async () => {
    if (logoutState.busy || askBeforeLogout(countUnsyncedDrafts())) return;
    try {
      await run();
    } catch (err) {
      toast(errorMessage(err));
    }
  };
  return { busy, logout };
}

/** 退出前的确认框（AppShell 里渲染）。没联网退出不了时错误显示在框里，框不关。 */
function LogoutConfirm() {
  const { confirm } = useLogoutState();
  const run = useRunLogout();
  if (confirm === null) return null;
  return (
    <ConfirmDialog title="退出登录" confirmText="仍然退出" danger onConfirm={run} onClose={() => setLogoutState({ confirm: null })}>
      {logoutDraftWarning(confirm)}
    </ConfirmDialog>
  );
}

/** 头像菜单（圆形 fill 按钮）：用户设置、管理后台（管理员）、退出登录。有待处理申请时头像上有琥珀点。 */
function UserMenu() {
  const { user, adminPending: pending } = useSession();
  const { busy, logout } = useLogout();
  if (!user) return null;
  const initial = user.username.slice(0, 1).toUpperCase();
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
          <InstallMenuItem onDone={close} />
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
 * 手机上有空间时收起字标，只留 logo 记号和空间药丸。所有登录后的页面（含批阅页）都用它。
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
      <LogoutConfirm />
    </>
  );
}
