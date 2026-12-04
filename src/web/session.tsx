import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AuthResponse, SessionResponse, UserDTO } from '../shared/web-api';
import { api, setCsrfToken, setUnauthorizedHandler } from './api';

export interface SessionState {
  status: 'loading' | 'ready' | 'error';
  user: UserDTO | null;
  publicUrl: string;
  version: string;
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

  const refresh = useCallback(async () => {
    try {
      const s = await api<SessionResponse>('GET', '/api/web/session');
      setCsrfToken(s.csrfToken);
      setUser(s.user);
      setPublicUrl(s.publicUrl);
      setVersion(s.version);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void refresh();
    setUnauthorizedHandler(() => {
      setCsrfToken(null);
      setUser(null);
    });
    return () => setUnauthorizedHandler(null);
  }, [refresh]);

  const setAuth = useCallback((auth: AuthResponse) => {
    setCsrfToken(auth.csrfToken);
    setUser(auth.user);
    setStatus('ready');
  }, []);

  const logout = useCallback(async () => {
    try {
      await api('POST', '/api/web/logout');
    } finally {
      setCsrfToken(null);
      setUser(null);
    }
  }, []);

  const value = useMemo(
    () => ({ status, user, publicUrl, version, refresh, setAuth, logout }),
    [status, user, publicUrl, version, refresh, setAuth, logout],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession 必须在 SessionProvider 里使用');
  return ctx;
}
