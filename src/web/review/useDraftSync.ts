import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewDTO, SaveDraftRequest } from '../../shared/web-api';
import { api, ApiRequestError } from '../api';

/** 修改后多久把草稿发到服务端。 */
export const DRAFT_DEBOUNCE_MS = 800;

export type DraftSaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

interface Pending {
  body: SaveDraftRequest;
  /** 对应本机缓存的 savedAt，保存成功后据此把本机缓存标为已同步。 */
  savedAt: string;
}

export interface DraftSyncOptions {
  pageId: string;
  /** 发出前整理请求体（例如去掉结构暂不合法的题，避免整份草稿被拒）。 */
  prepare: (body: SaveDraftRequest) => SaveDraftRequest;
  onSaved: (review: ReviewDTO, savedAt: string) => void;
  /** 服务端拒绝（4xx）时调用；网络错误和 5xx 会自动重试，不调用。 */
  onRejected: (err: ApiRequestError) => void;
}

export interface DraftSync {
  status: DraftSaveStatus;
  /** 记下最新内容，防抖后发出。 */
  schedule: (body: SaveDraftRequest, savedAt: string) => void;
  /** 立刻发出还没保存的内容（离开页面、切到后台、提交前），并等在途的请求结束。 */
  flush: () => Promise<void>;
  /** 丢弃还没发出的内容（提交成功后）。 */
  cancel: () => void;
}

/**
 * 草稿的防抖保存：每次修改先由调用方写 localStorage，再调用 schedule()；
 * 同一时间只有一个请求在途，在途期间的新修改等它结束后再发。
 * 页面切到后台、关闭、组件卸载时尽量把未保存的改动发出去。
 */
export function useDraftSync(options: DraftSyncOptions): DraftSync {
  const opts = useRef(options);
  useEffect(() => {
    opts.current = options;
  });
  const [status, setStatus] = useState<DraftSaveStatus>('idle');
  const s = useRef({ timer: 0, retryTimer: 0, retryDelay: 0, pending: null as Pending | null, inflight: null as Promise<void> | null, stopped: false, gen: 0 });

  const send = useCallback(async (): Promise<void> => {
    const st = s.current;
    window.clearTimeout(st.timer);
    window.clearTimeout(st.retryTimer);
    while (st.inflight) await st.inflight;
    const job = st.pending;
    if (!job || st.stopped) return;
    st.pending = null;
    setStatus('saving');
    const o = opts.current;
    const run = (async () => {
      try {
        const res = await api<{ review: ReviewDTO }>('PUT', `/api/web/pages/${encodeURIComponent(o.pageId)}/review/draft`, o.prepare(job.body));
        st.retryDelay = 0;
        if (!st.stopped) o.onSaved(res.review, job.savedAt);
        setStatus(st.pending ? 'pending' : 'saved');
      } catch (err) {
        if (st.stopped) return;
        if (err instanceof ApiRequestError && err.status >= 400 && err.status < 500 && err.status !== 429) {
          // 服务端明确拒绝：不重试，等下一次修改再发。内容仍在本机缓存里。
          setStatus('error');
          o.onRejected(err);
          return;
        }
        // 网络错误、5xx、限速：保留内容，退避重试。
        if (!st.pending) st.pending = job;
        st.retryDelay = Math.min(30_000, st.retryDelay ? st.retryDelay * 2 : 5_000);
        setStatus('error');
        st.retryTimer = window.setTimeout(() => void send(), st.retryDelay);
      }
    })();
    st.inflight = run;
    try {
      await run;
    } finally {
      if (st.inflight === run) st.inflight = null;
    }
  }, []);

  const schedule = useCallback(
    (body: SaveDraftRequest, savedAt: string) => {
      const st = s.current;
      if (st.stopped) return;
      st.pending = { body, savedAt };
      setStatus('pending');
      window.clearTimeout(st.timer);
      st.timer = window.setTimeout(() => void send(), DRAFT_DEBOUNCE_MS);
    },
    [send],
  );

  const flush = useCallback(async () => {
    const st = s.current;
    if (st.pending) await send();
    else while (st.inflight) await st.inflight;
  }, [send]);

  const cancel = useCallback(() => {
    const st = s.current;
    window.clearTimeout(st.timer);
    window.clearTimeout(st.retryTimer);
    st.pending = null;
    setStatus('idle');
  }, []);

  useEffect(() => {
    const st = s.current;
    // StrictMode 下会先卸载再挂载一次：用代次区分，旧的卸载回调不影响新的挂载。
    const gen = ++st.gen;
    st.stopped = false;
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flush();
    };
    const onPageHide = () => void flush();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      // 组件卸载（切换版本、离开页面）：把没发出的改动发出去，之后不再回调。
      void flush().finally(() => {
        if (st.gen === gen) st.stopped = true;
      });
      window.clearTimeout(st.retryTimer);
    };
  }, [flush]);

  return useMemo(() => ({ status, schedule, flush, cancel }), [status, schedule, flush, cancel]);
}
