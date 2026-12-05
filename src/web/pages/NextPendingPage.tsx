import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { api, errorMessage } from '../api';
import type { PageListItemDTO, PageListResponse, SpaceDTO } from '../../shared/web-api';
import { AppShell } from '../components/AppShell';
import { usePageTitle } from '../components/hooks';
import { EmptyState, Loading } from '../components/StateViews';
import { IconAlert } from '../components/icons';
import { FROM_QUEUE } from '../review/PageQueue';
import { useReconnect } from '../ui/network';
import { StatusMark } from '../ui/StatusChip';
import { pageHref, pageListPath } from './lib/space-view';

/**
 * 几个空间各自的「待批阅」列表里，最近更新的一份。每个列表本身按更新时间倒序、同一时间再按 id 倒序
 * （和批阅视图的「上一份、下一份」同一个顺序），所以只比较各列表的第一项。
 */
export function latestPending(lists: readonly PageListResponse[]): PageListItemDTO | null {
  let best: PageListItemDTO | null = null;
  for (const list of lists) {
    const first = list.items[0];
    if (!first) continue;
    // 时间都是服务端生成的同一格式的 ISO 字符串，可以直接按字符串比较
    if (!best || first.updatedAt > best.updatedAt || (first.updatedAt === best.updatedAt && first.id > best.id)) best = first;
  }
  return best;
}

/** 找下一份待批阅：先拉空间列表，再拉有待批阅的空间各自的待批阅列表。都批完了返回 null。 */
export async function findNextPending(get: <T>(path: string) => Promise<T>): Promise<PageListItemDTO | null> {
  const spaces = await get<{ items: SpaceDTO[] }>('/api/web/spaces');
  const hot = spaces.items.filter((s) => s.counts.pending > 0);
  const lists = await Promise.all(hot.map((s) => get<PageListResponse>(pageListPath(s.id, { kind: 'all' }, 'pending'))));
  return latestPending(lists);
}

type Outcome = { kind: 'page'; id: string } | { kind: 'none' } | { kind: 'error'; error: unknown };

/** 都批完了、或者没找成：一句话 + 回到空间列表（出错时另有重试）。 */
export function NextPendingView({ outcome, onRetry }: { outcome: Exclude<Outcome, { kind: 'page' }>; onRetry: () => void }) {
  const home = (
    <Link to="/" className={outcome.kind === 'none' ? 'btn primary' : 'btn'}>
      回到空间列表
    </Link>
  );
  if (outcome.kind === 'none') {
    return (
      <EmptyState className="is-page" icon={<StatusMark kind="done" />} title="待批阅都批完了" actions={home}>
        所有空间里都没有等你批阅的页面。Agent 发来新的页面后，从这里能直接打开。
      </EmptyState>
    );
  }
  return (
    <EmptyState
      className="is-page is-error"
      icon={<IconAlert />}
      title="没能找到下一份待批阅"
      actions={
        <>
          <button type="button" className="btn primary" onClick={onRetry}>
            重试
          </button>
          {home}
        </>
      }
    >
      <span role="alert">{errorMessage(outcome.error)}</span>
    </EmptyState>
  );
}

/**
 * /next：打开下一份待批阅（Manifest 快捷方式「下一份待批阅」的目标，子项 install 实现）。
 * 有待批阅时直接打开最近更新的一份；都批完了显示一句话和回到空间列表的入口。
 */
export default function NextPendingPage() {
  usePageTitle('下一份待批阅');
  const [tick, setTick] = useState(0);
  const [result, setResult] = useState<{ tick: number; outcome: Outcome } | null>(null);
  useEffect(() => {
    let alive = true;
    findNextPending((path) => api('GET', path)).then(
      (page) => {
        if (alive) setResult({ tick, outcome: page ? { kind: 'page', id: page.id } : { kind: 'none' } });
      },
      (error: unknown) => {
        if (alive) setResult({ tick, outcome: { kind: 'error', error } });
      },
    );
    return () => {
      alive = false;
    };
  }, [tick]);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  // 离线时没找成：联网后自己再找一次
  useReconnect(() => {
    if (result?.outcome.kind === 'error') retry();
  });

  const outcome = result?.tick === tick ? result.outcome : null;
  // 打开那一份，并告诉批阅视图是「从队列来的」（焦点放到标题上，和「下一份」一样）；替换掉 /next，返回时不再跳一次
  if (outcome?.kind === 'page') return <Navigate to={pageHref(outcome.id)} replace state={FROM_QUEUE} />;
  return (
    <AppShell>
      {outcome ? (
        <div className="page-pad">
          <NextPendingView outcome={outcome} onRetry={retry} />
        </div>
      ) : (
        <Loading text="正在找下一份待批阅…" block />
      )}
    </AppShell>
  );
}
