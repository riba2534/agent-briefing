/**
 * 工作台的取数：首次取整份，之后页面可见时每 20 秒带 since 取一次增量，合并进手上这一份。
 * 上半部分是纯函数，中间的 createFeed 只管「什么时候取、结果用不用」（时钟、定时器、请求都从外面传），最下面是 React 的 hook。
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { DASHBOARD_PARTS, OPTIONAL_SECTIONS, type DashboardData, type DashboardPart } from '../../shared/dashboard/types';
import type { DashboardRead, DashboardResponse, MarkDashboardReadResponse } from '../../shared/dashboard/web';
import { api, errorCode } from '../api';
import { LatestOnly } from '../live/refetch';
import { useForegroundRefresh } from '../ui/foreground';
import type { DashboardState } from './context';

/** 页面可见时隔这么久取一次。 */
export const POLL_MS = 20_000;
/** 一次请求这么久没回来就算超时。 */
export const TIMEOUT_MS = 15_000;
/** 失败后自动重试的间隔：从 5 秒起翻倍，最长 1 分钟。 */
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;

const EMPTY_DATA: DashboardData = {
  projects: [],
  tasks: [],
  events: [],
  decisions: [],
  commitments: [],
  agenda: [],
  actions: [],
  verifications: [],
  health: { state: 'unknown', issues: [], metrics: [], sources: [] },
};

/** 内容一样时留着原来那个对象，靠引用比较的地方（useMemo）就不用重算。 */
function keep<T>(prev: T, next: T): T {
  return prev === next || JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/**
 * 把一次响应合并进手上这一份：只换响应里带了、而且内容真的不同的节，其余保持同一个对象。
 * 合并之后有哪一节和服务器说的指纹对不上，说明增量不是接着手上这一份的（请求乱序、服务器恢复过备份），返回 null，要重新取整份。
 * whole：这一份就是因为对不上才取的整份。取的是整份、里面却没有某个后加的节，说明服务器不认识它（网站回滚到更早的版本，库里还留着它的指纹）：
 * 留空就好，再取一遍还是没有。它的指纹不记：换回认得它的版本以后就会对不上，再取一次整份。什么都没变时返回原来那个对象，页面不用重画。已读只增不减：标完已读之后才到、却还带着旧游标的响应不能把它退回去。
 */
export function mergeResponse(prev: DashboardState | null, res: DashboardResponse, whole = false): DashboardState | null {
  const isUnknown = (k: DashboardPart) => (prev === null || whole) && res.parts[k] === undefined && (OPTIONAL_SECTIONS as readonly DashboardPart[]).includes(k);
  if (DASHBOARD_PARTS.some((k) => res.parts[k] === undefined && res.hashes[k] !== prev?.hashes[k] && !isUnknown(k))) return null;
  const base = prev?.data ?? EMPTY_DATA;
  const parts = DASHBOARD_PARTS.flatMap((k) => {
    const next = isUnknown(k) ? EMPTY_DATA[k] : res.parts[k];
    return next === undefined || keep<unknown>(base[k], next) === base[k] ? [] : [[k, next]];
  });
  const data = parts.length === 0 ? base : { ...base, ...(Object.fromEntries(parts) as Partial<DashboardData>) };
  const { serverNow: _now, parts: _parts, ...rest } = res;
  rest.hashes = Object.fromEntries(Object.entries(res.hashes).filter(([k]) => !isUnknown(k as DashboardPart)));
  if (!prev) return { ...rest, data };
  // 服务器恢复过备份（revision 变小，或者因为对不上才取的整份）时，已读也照服务器的
  const oldRead = !whole && res.revision >= prev.revision && prev.read !== null && (res.read === null || res.read.revision < prev.read.revision);
  const next: DashboardState = {
    ...rest,
    data,
    hashes: keep(prev.hashes, rest.hashes),
    fallback: keep(prev.fallback, res.fallback),
    unread: oldRead ? prev.unread : keep(prev.unread, res.unread),
    read: oldRead ? prev.read : keep(prev.read, res.read),
    refs: keep(prev.refs, res.refs),
    pending: keep(prev.pending, res.pending),
    template: keep(prev.template, res.template),
  };
  return (Object.keys(next) as (keyof DashboardState)[]).every((k) => next[k] === prev[k]) ? prev : next;
}

/** 标完已读：手上这一份不比已读的新，就没有没看过的了；期间又来了新的，等下一次取数告诉我们还剩哪些。 */
export function applyRead(state: DashboardState, read: DashboardRead): DashboardState {
  return { ...state, read, unread: state.revision <= read.revision ? {} : state.unread };
}

export function dashboardApiPath(spaceId: string, slug: string, tail = ''): string {
  return `/api/web/spaces/${encodeURIComponent(spaceId)}/dashboards/${encodeURIComponent(slug)}${tail}`;
}

/** 手上有数据就带 since，只要变过的节。 */
export function sinceQuery(state: DashboardState | null): string {
  return state && state.revision > 0 ? `?since=${state.revision}` : '';
}

/** 下一次隔多久取：连着失败几次就退避几次；还没有工作台不算失败，照常等它出现。 */
export function nextDelay(failures: number): number {
  return failures === 0 ? POLL_MS : Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (failures - 1));
}

/** 服务器的「现在」：收到响应时服务器的时间，加上本机从那之后走过的时间。设备的钟不准也没关系。 */
export interface ServerClock {
  serverNow: number;
  receivedAt: number;
}

export function serverTime(clock: ServerClock, localNow: number): Date {
  return new Date(clock.serverNow + Math.max(0, localNow - clock.receivedAt));
}

export class TimeoutError extends Error {
  constructor() {
    super('服务器很久没有回应');
  }
}

export const isNoDashboard = (error: unknown): boolean => errorCode(error) === 'dashboard_not_found';

/** 最近一次取数的结果。失败时 state 还是上一次取到的。 */
export interface FeedView {
  state: DashboardState | null;
  clock: ServerClock | null;
  error: unknown;
}

export interface FeedEnv {
  load: (query: string) => Promise<DashboardResponse>;
  markRead: (revision: number) => Promise<MarkDashboardReadResponse>;
  now: () => number;
}

export interface Feed {
  view: () => FeedView;
  subscribe: (listener: () => void) => () => void;
  /** 开始和停止跟着组件挂载、卸载；visible 是页面现在看不看得见。 */
  start: (visible: boolean) => void;
  stop: () => void;
  setVisible: (visible: boolean) => void;
  /** 现在就取一次。正在取的话，等它回来再取一次（那一次可能是在变化之前发出的）。 */
  refresh: () => void;
  /** 标为看到页面上正显示的这一份。失败时抛出，已读不变。 */
  markRead: () => Promise<void>;
}

export function createFeed(env: FeedEnv): Feed {
  let view: FeedView = { state: null, clock: null, error: null };
  let running = false;
  let visible = true;
  let busy = false;
  let again = false;
  /** 下一次不带 since，取整份。 */
  let whole = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new LatestOnly();
  const listeners = new Set<() => void>();

  const set = (patch: Partial<FeedView>) => {
    view = { ...view, ...patch };
    for (const l of listeners) l();
  };

  const schedule = () => {
    clearTimeout(timer);
    if (running && visible && !busy) timer = setTimeout(load, nextDelay(failures));
  };

  function load(): void {
    clearTimeout(timer);
    if (!running) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    again = false;
    const token = guard.begin();
    let settled = false;
    const settle = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      busy = false;
      if (error !== null) {
        failures = isNoDashboard(error) ? 0 : failures + 1;
        set({ error });
      }
      if (again) load();
      else schedule();
    };
    // 超时后不再等它，照常安排重试；它要是后来还是回来了、这期间又没有更新的结果，照样用上，慢网络不至于一直显示失败
    const deadline = setTimeout(() => settle(new TimeoutError()), TIMEOUT_MS);
    // 发出去时取的是不是整份：回来时 whole 可能已经被别的响应改过
    const asked = whole;
    env.load(asked ? '' : sinceQuery(view.state)).then(
      (res) => {
        if (guard.accept(token)) {
          failures = 0;
          const state = mergeResponse(view.state, res, asked);
          whole = state === null;
          if (state === null) again = true;
          // 什么都没变：不惊动页面，时间照旧每分钟自己走（useServerNow）
          else if (state !== view.state || view.error !== null) set({ state, clock: { serverNow: Date.parse(res.serverNow), receivedAt: env.now() }, error: null });
        }
        settle(null);
      },
      (error: unknown) => settle(error),
    );
  }

  return {
    view: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(nowVisible) {
      running = true;
      visible = nowVisible;
      guard.attach();
      load();
    },
    stop() {
      running = false;
      clearTimeout(timer);
      guard.detach();
    },
    setVisible(next) {
      visible = next;
      schedule();
    },
    refresh: load,
    async markRead() {
      if (!view.state) return;
      const { read } = await env.markRead(view.state.revision);
      set({ state: applyRead(view.state, read) });
      load();
    },
  };
}

/** 一个工作台的数据，跟着页面可见、回到前台、恢复联网自动更新。 */
export function useDashboardFeed(spaceId: string, slug: string): FeedView & Pick<Feed, 'refresh' | 'markRead'> {
  const feed = useMemo(
    () =>
      createFeed({
        load: (query) => api('GET', dashboardApiPath(spaceId, slug, query)),
        markRead: (revision) => api('POST', dashboardApiPath(spaceId, slug, '/read'), { revision }),
        now: () => Date.now(),
      }),
    [spaceId, slug],
  );
  useEffect(() => {
    const onVisibility = () => feed.setVisible(document.visibilityState === 'visible');
    feed.start(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      feed.stop();
    };
  }, [feed]);
  useForegroundRefresh(feed.refresh);
  const view = useSyncExternalStore(feed.subscribe, feed.view, feed.view);
  return { ...view, refresh: feed.refresh, markRead: feed.markRead };
}

/** 按服务器的钟走的「现在」：每次取到数据时对一次，之后每分钟走一次，不用等下一次请求。 */
export function useServerNow(clock: ServerClock | null): Date | null {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return useMemo(() => (clock ? serverTime(clock, Date.now()) : null), [clock, tick]);
}
