import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

export interface ApiResource<T> {
  /** 当前 path 的数据；切换 path 后、新数据回来之前为 null。reload 时保留旧数据。 */
  data: T | null;
  error: unknown;
  loading: boolean;
  reload: () => void;
}

/** GET 一个网页接口。path 为 null 时不请求。较早发出、较晚返回的响应会被丢弃。 */
export function useApiGet<T>(path: string | null): ApiResource<T> {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: unknown; loading: boolean }>({
    path: null,
    data: null,
    error: null,
    loading: path !== null,
  });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    setState((s) => ({ path, data: s.path === path ? s.data : null, error: null, loading: true }));
    api<T>('GET', path).then(
      (data) => {
        if (!cancelled) setState({ path, data, error: null, loading: false });
      },
      (error: unknown) => {
        if (!cancelled) setState((s) => ({ path, data: s.path === path ? s.data : null, error, loading: false }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const matches = state.path === path;
  return {
    data: matches ? state.data : null,
    error: matches ? state.error : null,
    loading: path !== null && (!matches || state.loading),
    reload,
  };
}

/** 浏览器标签页标题：「<名称> · Agent Briefing」。 */
export function usePageTitle(title: string | null | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} · Agent Briefing` : 'Agent Briefing';
  }, [title]);
}

/** 被限速后的倒计时：lock(秒数) 之后 waitSec 每秒减一，减到 0 解除。 */
export function useRetryLock(): { waitSec: number; lock: (sec: number) => void } {
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (lockedUntil <= now) return;
    const t = window.setTimeout(() => setNow(Date.now()), 1000);
    return () => window.clearTimeout(t);
  }, [lockedUntil, now]);
  const lock = useCallback((sec: number) => {
    const t = Date.now();
    setNow(t);
    setLockedUntil(t + sec * 1000);
  }, []);
  return { waitSec: Math.max(0, Math.ceil((lockedUntil - now) / 1000)), lock };
}
