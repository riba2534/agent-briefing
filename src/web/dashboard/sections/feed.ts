/**
 * 动态的翻页：最前一段来自工作台的数据（没有筛选时）或接口（有筛选时查全部历史），更早的用游标往下翻。
 * 数据每 20 秒可能变一次：新来的并进手上的，已经翻出来的不丢、不重。
 */
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { byAtDesc, ownerProject, projectKey, type DashboardModel } from '../../../shared/dashboard/model';
import type { DashboardEvent } from '../../../shared/dashboard/types';
import { EVENTS_PAGE_MAX, type DashboardEventsResponse, type DashboardPageRef } from '../../../shared/dashboard/web';
import { api, errorMessage } from '../../api';
import { useDashboard } from '../context';
import { dashboardApiPath } from '../data';
import { hasText } from './lib';

export interface EventFilter {
  project: string | null;
  kind: string | null;
  q: string;
}

/** 从最新往下连着的一段；cursor 是再往前翻的游标，到底了为 null。 */
export interface EventPage {
  events: DashboardEvent[];
  cursor: string | null;
  /** 这些动态提到的本空间页面：翻出来的旧动态不在整份工作台的 refs 里，跟着每一页一起攒。 */
  refs: Record<string, DashboardPageRef>;
}

const toPage = (r: DashboardEventsResponse): EventPage => ({ events: r.events, cursor: r.nextCursor, refs: r.refs });

const MORE_LIMIT = 50;

/** 动态接口的地址。 */
export function eventsPath(spaceId: string, slug: string, f: EventFilter, before: string | null = null): string {
  const p = new URLSearchParams();
  if (before) p.set('before', before);
  if (f.project) p.set('project', f.project);
  if (f.kind) p.set('kind', f.kind);
  if (f.q.trim()) p.set('q', f.q.trim());
  // 第一页取满：手上最多就有这么多条，取得少了会出现「点了看更早的却没多出来」
  p.set('limit', String(before ? MORE_LIMIT : EVENTS_PAGE_MAX));
  return dashboardApiPath(spaceId, slug, `/events?${p.toString()}`);
}

/** 和接口同样的条件，在手上的动态里先找一遍：接口回来之前就有东西看，接口取不到时也还能看。 */
export function matchEvent(e: DashboardEvent, f: EventFilter, model: Pick<DashboardModel, 'byId'>): boolean {
  if (f.project && projectKey(ownerProject(e, model.byId)) !== f.project) return false;
  if (f.kind && e.kind !== f.kind) return false;
  return hasText(f.q, [e.title, e.detail]);
}

/** 两份并起来，新的在前；同一个 id 用 fresh 里的（更正过的内容）。 */
export function mergeEvents(fresh: readonly DashboardEvent[], old: readonly DashboardEvent[]): DashboardEvent[] {
  const ids = new Set(fresh.map((e) => e.id));
  return [...fresh, ...old.filter((e) => !ids.has(e.id))].sort(byAtDesc);
}

/**
 * 最前一段更新了：和手上的接得上就并进去；接不上（中间漏了一截）就只留新的，从它往下重新翻。
 * 新的一段覆盖到的时间里，手上有、它却没有的，是更正之后不再符合条件（换了种类、项目）或者挪到了别的时间，去掉。
 */
export function refreshHead(kept: EventPage, head: EventPage): EventPage {
  // 位置没动的同一条才算接上：更正时间、从旧处挪上来的不算
  const places = new Set(kept.events.map((e) => `${e.at} ${e.id}`));
  if (!head.events.some((e) => places.has(`${e.at} ${e.id}`))) return head;
  const last = head.events.at(-1)!;
  const older = head.cursor === null ? [] : kept.events.filter((e) => byAtDesc(last, e) < 0);
  return { events: mergeEvents(head.events, older), cursor: head.cursor && kept.cursor, refs: { ...kept.refs, ...head.refs } };
}

export interface FeedState {
  /** 正在看的是哪个筛选；别的筛选的响应晚到了一律丢掉。 */
  key: string;
  page: EventPage | null;
  busy: 'head' | 'more' | null;
  error: { at: 'head' | 'more'; text: string } | null;
}

export type FeedAction =
  | { type: 'open'; key: string }
  | { type: 'start'; key: string; at: 'head' }
  | { type: 'start'; key: string; at: 'more'; base: EventPage }
  | { type: 'head'; key: string; page: EventPage }
  | { type: 'sync'; key: string; page: EventPage }
  | { type: 'more'; key: string; before: string; page: EventPage }
  | { type: 'fail'; key: string; at: 'head' | 'more'; text: string };

export const emptyFeed = (key: string): FeedState => ({ key, page: null, busy: null, error: null });

export function feedReducer(s: FeedState, a: FeedAction): FeedState {
  if (a.type === 'open') return a.key === s.key ? s : emptyFeed(a.key);
  if (a.key !== s.key) return s;
  switch (a.type) {
    case 'start':
      if (a.at === 'more') return { ...s, busy: 'more', error: null, page: a.base };
      // 已经有内容时再取最前一段是悄悄做的，不动加载和出错的提示
      return s.page ? s : { ...s, busy: 'head', error: null };
    case 'head':
      if (s.page) return { ...s, page: refreshHead(s.page, a.page) };
      return { ...s, busy: null, error: null, page: a.page };
    case 'sync':
      return s.page ? { ...s, page: refreshHead(s.page, a.page) } : s;
    case 'more':
      // 等的时候最前一段换过、游标对不上了：这一页接不上，不要
      if (s.page?.cursor !== a.before) return { ...s, busy: null };
      return { ...s, busy: null, page: { events: mergeEvents(a.page.events, s.page.events), cursor: a.page.cursor, refs: { ...s.page.refs, ...a.page.refs } } };
    case 'fail':
      // 悄悄取的没取到不打扰人，下一次数据变化会再取
      return a.at === 'head' && s.page ? s : { ...s, busy: null, error: { at: a.at, text: a.text } };
  }
}

export interface EventFeed {
  events: DashboardEvent[];
  refs: EventPage['refs'];
  /** 有筛选、接口还没回来（现在只有手上那部分）。 */
  searching: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  /** 全部历史都在这里了。 */
  complete: boolean;
  error: FeedState['error'];
  loadMore: () => void;
  retry: () => void;
}

export function useEventFeed(filter: EventFilter): EventFeed {
  const { spaceId, slug, state, model } = useDashboard();
  const { project, kind, q } = filter;
  const f = useMemo<EventFilter>(() => ({ project, kind, q: q.trim() }), [project, kind, q]);
  const plain = !f.project && !f.kind && !f.q;
  const key = JSON.stringify([spaceId, slug, f.project, f.kind, f.q]);
  const [stored, dispatch] = useReducer(feedReducer, key, emptyFeed);
  const feed = stored.key === key ? stored : emptyFeed(key);
  const [tick, setTick] = useState(0);

  const live = useMemo(() => state.data.events.filter((e) => matchEvent(e, f, model)).sort(byAtDesc), [state.data.events, f, model]);
  const head = useMemo<EventPage>(() => ({ events: live, cursor: state.eventsCursor, refs: state.refs }), [live, state.eventsCursor, state.refs]);
  const page = useMemo<EventPage>(() => {
    if (plain) return feed.page ? refreshHead(feed.page, head) : head;
    if (!feed.page) return { events: live, cursor: null, refs: state.refs };
    return { events: mergeEvents(live, feed.page.events), cursor: feed.page.cursor, refs: { ...feed.page.refs, ...state.refs } };
  }, [plain, feed.page, head, live, state.refs]);

  useEffect(() => dispatch({ type: 'open', key }), [key]);

  // 没有筛选：翻过页以后，每来一次新数据都并进手上的，免得窗口往前移时中间漏掉几条
  useEffect(() => {
    if (plain) dispatch({ type: 'sync', key, page: head });
  }, [plain, key, head]);

  // 有筛选：查全部历史；数据变了再取一次最前一段
  useEffect(() => {
    if (plain) return;
    let late = false;
    dispatch({ type: 'start', key, at: 'head' });
    api<DashboardEventsResponse>('GET', eventsPath(spaceId, slug, f)).then(
      (r) => {
        if (!late) dispatch({ type: 'head', key, page: toPage(r) });
      },
      (err: unknown) => {
        if (!late) dispatch({ type: 'fail', key, at: 'head', text: errorMessage(err) });
      },
    );
    return () => {
      late = true;
    };
  }, [plain, key, f, spaceId, slug, state.revision, tick]);

  const loadMore = useCallback(() => {
    const before = page.cursor;
    if (before === null) return;
    dispatch({ type: 'start', key, at: 'more', base: page });
    api<DashboardEventsResponse>('GET', eventsPath(spaceId, slug, f, before)).then(
      (r) => dispatch({ type: 'more', key, before, page: toPage(r) }),
      (err: unknown) => dispatch({ type: 'fail', key, at: 'more', text: errorMessage(err) }),
    );
  }, [page, key, f, spaceId, slug]);

  const error = feed.error;
  return {
    events: page.events,
    refs: page.refs,
    searching: !plain && feed.page === null && error === null,
    loadingMore: feed.busy === 'more',
    hasMore: page.cursor !== null,
    complete: page.cursor === null && (plain || feed.page !== null),
    error,
    loadMore,
    retry: error?.at === 'more' ? loadMore : () => setTick((t) => t + 1),
  };
}
