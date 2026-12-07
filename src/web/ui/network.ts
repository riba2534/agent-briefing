/**
 * 网络状态：有没有网。浏览器报告离线（navigator.onLine 为 false），或者请求在网络层失败（fetch 抛 TypeError），
 * 都算离线；之后任何一个请求拿到 HTTP 响应、或浏览器报告恢复联网，就回到在线。
 * 离线期间每隔一段时间探一次 /healthz（不经过 Service Worker 缓存），服务器能连上就自动恢复。
 *
 * 页面用 useOnline() 显示离线状态，用 useReconnect() 在恢复联网时重新加载数据、重发没保存的草稿。
 * 服务器返回 5xx 不算离线：那是「服务器出错」，由各页面按错误处理。
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';

type Listener = () => void;

let online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
const listeners = new Set<Listener>();
const reconnectListeners = new Set<Listener>();
let probeTimer: ReturnType<typeof setTimeout> | undefined;
let probeDelay = 0;
let started = false;

/** 离线时探测服务器的间隔：从 4 秒起翻倍，最长 30 秒。 */
const PROBE_MIN_MS = 4000;
const PROBE_MAX_MS = 30000;

function emit(): void {
  for (const l of listeners) l();
}

function setOnline(next: boolean): void {
  if (next === online) return;
  online = next;
  emit();
  if (next) {
    probeDelay = 0;
    clearTimeout(probeTimer);
    for (const l of [...reconnectListeners]) l();
  } else {
    scheduleProbe();
  }
}

function scheduleProbe(): void {
  if (!started || online) return;
  clearTimeout(probeTimer);
  probeDelay = Math.min(PROBE_MAX_MS, probeDelay ? probeDelay * 2 : PROBE_MIN_MS);
  probeTimer = setTimeout(() => void probe(), probeDelay);
}

async function probe(): Promise<void> {
  if (online) return;
  // 浏览器明确说离线时不发请求，等 online 事件
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    scheduleProbe();
    return;
  }
  try {
    await fetch('/healthz', { cache: 'no-store', credentials: 'omit' });
    setOnline(true);
  } catch {
    scheduleProbe();
  }
}

/** 当前是否在线。 */
export function isOnline(): boolean {
  return online;
}

/** 订阅在线状态变化；返回取消订阅的函数。 */
export function subscribeNetwork(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 请求在网络层失败（fetch 抛错）时调用。api() 已经调用，页面不用再调。 */
export function reportNetworkFailure(): void {
  setOnline(false);
}

/** 请求拿到了 HTTP 响应（不论状态码）时调用。api() 已经调用。 */
export function reportNetworkSuccess(): void {
  setOnline(true);
}

/** 错误是不是网络层的失败（没连上服务器），而不是服务器返回的错误。 */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError;
}

/** 监听浏览器的 online / offline 事件。启动时调用一次（main.tsx）。 */
export function startNetworkMonitor(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => {
    // 浏览器说联网了不等于服务器可达：先探一次再算恢复
    probeDelay = 0;
    void probe();
  });
  window.addEventListener('offline', () => setOnline(false));
  if (!online) scheduleProbe();
}

/** React：当前是否在线。 */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeNetwork, isOnline, () => true);
}

/** 订阅「从离线恢复到在线」（每次恢复调用一次）；返回取消订阅的函数。 */
export function subscribeReconnect(listener: Listener): () => void {
  reconnectListeners.add(listener);
  return () => {
    reconnectListeners.delete(listener);
  };
}

/** React：从离线恢复到在线时调用 callback（每次恢复调用一次）。callback 取最新的一次渲染里的值。 */
export function useReconnect(callback: () => void): void {
  const ref = useRef(callback);
  useEffect(() => {
    ref.current = callback;
  });
  useEffect(() => subscribeReconnect(() => ref.current()), []);
}

/** 只给测试用：重置模块状态。 */
export function resetNetworkForTest(initialOnline = true): void {
  online = initialOnline;
  listeners.clear();
  reconnectListeners.clear();
  clearTimeout(probeTimer);
  probeDelay = 0;
  started = false;
}
