import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AuthResponse, InviteRequestSummaryResponse, SessionResponse, UserDTO } from '../shared/web-api';
import { api, setCsrfToken, setUnauthorizedHandler } from './api';
import { clearLocalUserData } from './pwa/user-data';
import { useReconnect } from './ui/network';

export interface SessionState {
  status: 'loading' | 'ready' | 'error';
  user: UserDTO | null;
  publicUrl: string;
  version: string;
  /** 申请邀请码的入口是否打开（登录页、注册页据此显示入口；管理后台、账号页显示开关状态）。 */
  inviteRequestsOpen: boolean;
  setInviteRequestsOpen: (open: boolean) => void;
  /** 管理员的待处理申请数（头像、头像菜单、账号页、后台的分段控件）；不是管理员为 0。 */
  adminPending: number;
  setAdminPending: (n: number) => void;
  /** 重新拉取 /api/web/session。 */
  refresh: () => Promise<void>;
  /** 登录、注册成功后调用。 */
  setAuth: (auth: AuthResponse) => void;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionState['status']>('loading');
  const [user, setUser] = useState<UserDTO | null>(null);
  const [publicUrl, setPublicUrl] = useState(window.location.origin);
  const [version, setVersion] = useState('');
  const [inviteRequestsOpen, setOpen] = useState(false);
  const [adminPending, setPending] = useState(0);
  /** 每次写入待处理数或入口开关都加一：拉摘要期间有了更新的写入（后台的列表、开关），丢弃拉回来的旧数据。 */
  const writes = useRef(0);
  const userId = useRef<string | null>(null);

  const setInviteRequestsOpen = useCallback((open: boolean) => {
    writes.current++;
    setOpen(open);
  }, []);
  const setAdminPending = useCallback((n: number) => {
    writes.current++;
    setPending(n);
  }, []);

  /** 换了账号（含登出）时待处理数清零；管理员登录、会话刷新后拉一次待处理数和入口开关。 */
  const applyUser = useCallback(
    (u: UserDTO | null) => {
      setUser(u);
      const id = u?.id ?? null;
      if (id !== userId.current || !u?.isAdmin) setAdminPending(0);
      userId.current = id;
      if (!u?.isAdmin) return;
      const started = ++writes.current;
      api<InviteRequestSummaryResponse>('GET', '/api/web/admin/invite-requests/summary').then(
        (s) => {
          if (writes.current !== started) return;
          setPending(s.pending);
          setOpen(s.open);
        },
        () => {
          /* 拉不到就不显示数字，不打扰 */
        },
      );
    },
    [setAdminPending],
  );

  const refresh = useCallback(async () => {
    try {
      const s = await api<SessionResponse>('GET', '/api/web/session');
      setCsrfToken(s.csrfToken);
      setPublicUrl(s.publicUrl);
      setVersion(s.version);
      setInviteRequestsOpen(s.inviteRequestsOpen);
      applyUser(s.user);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, [applyUser, setInviteRequestsOpen]);

  // 会话没拉下来（断网时打开应用）：联网后自动再拉一次，独立窗口里没有刷新按钮
  useReconnect(() => {
    if (status === 'error') void refresh();
  });

  useEffect(() => {
    void refresh();
    setUnauthorizedHandler(() => {
      setCsrfToken(null);
      applyUser(null);
    });
    return () => setUnauthorizedHandler(null);
  }, [refresh, applyUser]);

  const setAuth = useCallback(
    (auth: AuthResponse) => {
      setCsrfToken(auth.csrfToken);
      applyUser(auth.user);
      setStatus('ready');
    },
    [applyUser],
  );

  const logout = useCallback(async () => {
    try {
      await api('POST', '/api/web/logout');
    } finally {
      setCsrfToken(null);
      // 本机上属于这个用户的草稿和角标一起清掉（会话过期被动登出时不清：重新登录后草稿还要用）
      clearLocalUserData();
      applyUser(null);
    }
  }, [applyUser]);

  const value = useMemo(
    () => ({
      status,
      user,
      publicUrl,
      version,
      inviteRequestsOpen,
      setInviteRequestsOpen,
      adminPending,
      setAdminPending,
      refresh,
      setAuth,
      logout,
    }),
    [status, user, publicUrl, version, inviteRequestsOpen, setInviteRequestsOpen, adminPending, setAdminPending, refresh, setAuth, logout],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession 必须在 SessionProvider 里使用');
  return ctx;
}
