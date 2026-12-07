/**
 * 回到前台、恢复联网时重新取当前这一屏的数据。机主把网站装在主屏幕上一开就是一天，不这样的话列表、数字和正在看的批阅页
 * 都停在打开时的样子。不做定时轮询，只在这几个时刻取：
 * - 页面从后台回到前台（visibilitychange 变成 visible）。在后台待多久都算：机主常常切到聊天里让 Agent 改一下，
 *   几秒后切回来，这时正该看到新版本；
 * - 从往返缓存（bfcache）里恢复（pageshow 且 persisted）；
 * - 从离线恢复到在线（network.ts）。还在后台时恢复联网不取，等回到前台那一下再取。
 *
 * 回到前台的几个事件常常一起来（pageshow 和 visibilitychange），MERGE_MS 内只取一次。恢复联网不受这个限制：
 * 离线时的那一次多半没取成（例如回到前台时网络还没连上），联网后要再取一次。
 * 取数由调用方决定怎么做：列表用 useApiGet 的 reload（保留旧数据，不显示加载中），批阅页见 ReviewView 的 refreshDetail。
 */
import { useEffect, useRef } from 'react';
import { subscribeReconnect } from './network';

/** 这么久之内的多次触发合并成一次。 */
export const MERGE_MS = 2000;

export type ForegroundReason = 'visible' | 'pageshow' | 'reconnect';

/** 监听用到的环境（测试时换成假的）。 */
export interface ForegroundEnv {
  doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  now: () => number;
  /** 订阅「从离线恢复到在线」，返回取消订阅的函数。 */
  onReconnect: (listener: () => void) => () => void;
}

/** 开始监听，到了该取的时刻调用 refresh；返回停止监听的函数。 */
export function watchForeground(env: ForegroundEnv, refresh: (reason: ForegroundReason) => void): () => void {
  let last = -Infinity;
  const fire = (reason: ForegroundReason) => {
    if (env.doc.visibilityState === 'hidden') return;
    const now = env.now();
    if (reason !== 'reconnect' && now - last < MERGE_MS) return;
    last = now;
    refresh(reason);
  };
  const onVisibility = () => {
    if (env.doc.visibilityState === 'visible') fire('visible');
  };
  const onPageShow = (e: Event) => {
    if ((e as PageTransitionEvent).persisted) fire('pageshow');
  };
  env.doc.addEventListener('visibilitychange', onVisibility);
  env.win.addEventListener('pageshow', onPageShow);
  const offReconnect = env.onReconnect(() => fire('reconnect'));
  return () => {
    env.doc.removeEventListener('visibilitychange', onVisibility);
    env.win.removeEventListener('pageshow', onPageShow);
    offReconnect();
  };
}

/** 页面回到前台（visibilitychange 变成 visible）时调用 listener；返回停止监听的函数。 */
export function onBecameVisible(listener: () => void): () => void {
  const handler = () => {
    if (document.visibilityState === 'visible') listener();
  };
  document.addEventListener('visibilitychange', handler);
  return () => document.removeEventListener('visibilitychange', handler);
}

/**
 * React：回到前台、恢复联网时调用 refresh（取最新的一次渲染里的函数）。每一屏调用一次，把这一屏要重新取的数据都放进去。
 * refresh 要做到「数据没变时页面没有可见变化」：不清空旧数据、不显示整页加载、不重新挂载组件。
 */
export function useForegroundRefresh(refresh: () => void): void {
  const ref = useRef(refresh);
  useEffect(() => {
    ref.current = refresh;
  });
  useEffect(
    () => watchForeground({ doc: document, win: window, now: () => Date.now(), onReconnect: subscribeReconnect }, () => ref.current()),
    [],
  );
}
