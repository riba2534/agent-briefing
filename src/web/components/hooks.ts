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
