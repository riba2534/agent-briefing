import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { api, errorMessage } from '../api';
import type { PageListItemDTO, PageListResponse, SpaceDTO } from '../../shared/web-api';
import { AppShell } from '../components/AppShell';
import { usePageTitle } from '../components/hooks';
import { EmptyState, Loading } from '../components/StateViews';
import { IconAlert } from '../components/icons';
import { queueAnchorOf, sortsAfter } from '../review/navigation';
import { FROM_QUEUE } from '../review/PageQueue';
import { useForegroundRefresh } from '../ui/foreground';
import { StatusMark } from '../ui/StatusChip';
import { pageHref, pageListPath } from './lib/space-view';

/**
 * 几个空间各自的待处理列表（待批阅的方案和待阅的汇报）里，最早来的一份（队首）。每个列表本身按来的时间从早到晚、同一时间再按 id 排
 * （和批阅视图的「上一份、下一份」同一个顺序），所以只比较各列表的第一项。
 */
export function earliestPending(lists: readonly PageListResponse[]): PageListItemDTO | null {
  let best: PageListItemDTO | null = null;
  for (const list of lists) {
    const first = list.items[0];
    if (!first) continue;
    if (!best || sortsAfter(queueAnchorOf(best), queueAnchorOf(first))) best = first;
  }
  return best;
}

/** 找下一份待处理：先拉空间列表，再拉有待处理的空间各自的待处理列表。都处理完了返回 null。 */
export async function findNextPending(get: <T>(path: string) => Promise<T>): Promise<PageListItemDTO | null> {
  const spaces = await get<{ items: SpaceDTO[] }>('/api/web/spaces');
  const hot = spaces.items.filter((s) => s.counts.pending > 0);
  const lists = await Promise.all(hot.map((s) => get<PageListResponse>(pageListPath(s.id, { kind: 'all' }, 'pending'))));
  return earliestPending(lists);
}

type Outcome = { kind: 'page'; id: string } | { kind: 'none' } | { kind: 'error'; error: unknown };

/** 都处理完了、或者没找成：一句话 + 回到空间列表（出错时另有重试）。方案和汇报都在这个队列里，文字两类都通顺。 */
export function NextPendingView({ outcome, onRetry }: { outcome: Exclude<Outcome, { kind: 'page' }>; onRetry: () => void }) {
  const home = (
    <Link to="/" className={outcome.kind === 'none' ? 'btn primary' : 'btn'}>
      回到空间列表
    </Link>
  );
  if (outcome.kind === 'none') {
    return (
      <EmptyState className="is-page" icon={<StatusMark kind="done" />} title="都处理完了" actions={home}>
        所有空间里都没有待批阅的方案或待阅的汇报。
      </EmptyState>
    );
  }
  return (
    <EmptyState
      className="is-page is-error"
      icon={<IconAlert />}
      title="没能找到下一份待处理"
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
 * /next：打开下一份待处理（Manifest 快捷方式「下一份待处理」的目标），方案和汇报一起按来的时间排。
 * 有待处理时直接打开最早来的一份（队首）；都处理完了显示一句话和回到空间列表的入口。
 */
export default function NextPendingPage() {
  usePageTitle('下一份待处理');
  const [tick, setTick] = useState(0);
  /** 回到前台时悄悄再找一次：tick 不变，新结果回来之前照旧显示「都处理完了」或出错，不闪「正在找」。 */
  const [quiet, setQuiet] = useState(0);
  const [result, setResult] = useState<{ tick: number; outcome: Outcome } | null>(null);
  useEffect(() => {
    let alive = true;
    findNextPending((path) => api('GET', path)).then(
      (page) => {
        if (alive) setResult({ tick, outcome: page ? { kind: 'page', id: page.id } : { kind: 'none' } });
      },
      (error: unknown) => {
        // 悄悄再找（quiet）没找成时保留原来的结果（例如「都处理完了」），不换成出错页
        if (alive) setResult((prev) => (prev?.tick === tick && prev.outcome.kind === 'none' ? prev : { tick, outcome: { kind: 'error', error } }));
      },
    );
    return () => {
      alive = false;
    };
  }, [tick, quiet]);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  // 停在「都处理完了」或没找成时，回到前台、恢复联网（离线时没找成）就再找一次；找到了直接打开
  useForegroundRefresh(() => {
    if (result && result.tick === tick && result.outcome.kind !== 'page') setQuiet((q) => q + 1);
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
        <Loading text="正在找下一份待处理…" block />
      )}
    </AppShell>
  );
}
