import { useEffect, useMemo, useState } from 'react';
import type { ReviewDTO, SaveDraftRequest } from '../../shared/web-api';
import { api } from '../api';
import { useReconnect } from '../ui/network';
import { DraftSyncer, type DraftSaveStatus } from './draft-sync';

export interface DraftSyncOptions {
  pageId: string;
  /** 发出前整理请求体（例如去掉结构暂不合法的题，避免整份草稿被拒）。 */
  prepare: (body: SaveDraftRequest) => SaveDraftRequest;
  onSaved: (review: ReviewDTO, savedAt: string) => void;
  /** 服务端拒绝（4xx）时调用；网络错误和 5xx 会自动重试，不调用。 */
  onRejected: (err: unknown) => void;
}

export interface DraftSync {
  status: DraftSaveStatus;
  /** 记下最新内容，防抖后发出。 */
  schedule: (body: SaveDraftRequest, savedAt: string) => void;
  /** 立刻发出还没保存的内容（提交前），并等在途的请求结束。 */
  flush: () => Promise<void>;
  /** 丢弃还没发出的内容（提交成功后）。 */
  cancel: () => void;
}

/**
 * 草稿防抖保存的 React 封装（逻辑在 draft-sync.ts）。
 * 页面切到后台、关闭时用 keepalive 把未保存的改动发出去；组件卸载（切换版本、站内跳转）时正常发出。
 */
export function useDraftSync(options: DraftSyncOptions): DraftSync {
  const [status, setStatus] = useState<DraftSaveStatus>('idle');
  const deps = {
    save: (body: SaveDraftRequest, { keepalive }: { keepalive: boolean }) =>
      api<{ review: ReviewDTO }>('PUT', `/api/web/pages/${encodeURIComponent(options.pageId)}/review/draft`, options.prepare(body), {
        keepalive,
      }).then((r) => r.review),
    onSaved: options.onSaved,
    onRejected: options.onRejected,
    onStatus: setStatus,
  };
  const [syncer] = useState(() => new DraftSyncer(deps));
  useEffect(() => {
    syncer.setDeps(deps);
  });
  // 断网期间没存上的改动：一联网就重发，不等退避计时
  useReconnect(() => syncer.retryNow());

  useEffect(() => {
    const generation = syncer.start();
    const onHide = () => {
      if (document.visibilityState === 'hidden') syncer.flushOnLeave();
    };
    const onPageHide = () => syncer.flushOnLeave();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      void syncer.flush().finally(() => syncer.stop(generation));
    };
  }, [syncer]);

  const fns = useMemo(
    () => ({
      schedule: (body: SaveDraftRequest, savedAt: string) => syncer.schedule(body, savedAt),
      flush: () => syncer.flush(),
      cancel: () => syncer.cancel(),
    }),
    [syncer],
  );
  return useMemo(() => ({ status, ...fns }), [status, fns]);
}
