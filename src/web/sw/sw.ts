/**
 * Service Worker 入口：只做事件接线，逻辑在 worker.ts。
 * 构建插件（scripts/vite-pwa.mjs）用 esbuild 把它打成 dist/web/sw.js，并注入构建号和预缓存清单。
 *
 * 不自动 skipWaiting：开着的旧页面还要从旧缓存里取懒加载的代码。新版本装好后由页面决定什么时候接管（pwa/register.ts）。
 */
import { createShellWorker } from './worker';

declare const __AB_BUILD__: string;
declare const __AB_PRECACHE__: readonly string[];

// 项目的 tsconfig 用 DOM 类型库（不能和 webworker 类型库同时开），这里只声明用到的 Service Worker 接口
interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  readonly request: Request;
  /** 不支持 Navigation Preload 的浏览器上没有这个属性。 */
  readonly preloadResponse?: Promise<Response | undefined>;
  respondWith(response: Promise<Response>): void;
}
interface ExtendableMessageEvent extends ExtendableEvent {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
}
interface ServiceWorkerScope {
  readonly location: { readonly origin: string };
  readonly registration: ServiceWorkerRegistration;
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
  addEventListener(type: 'message', listener: (event: ExtendableMessageEvent) => void): void;
}
declare const self: ServiceWorkerScope;

const preload = self.registration.navigationPreload;
const worker = createShellWorker({
  build: __AB_BUILD__,
  precache: __AB_PRECACHE__,
  origin: self.location.origin,
  caches,
  // 浏览器的 fetch 不能脱离全局对象调用
  fetch: (input, init) => fetch(input, init),
  skipWaiting: () => self.skipWaiting(),
  claim: () => self.clients.claim(),
  enableNavigationPreload: preload ? () => preload.enable() : undefined,
  unregister: () => self.registration.unregister(),
});

self.addEventListener('install', (event) => event.waitUntil(worker.install()));
self.addEventListener('activate', (event) => event.waitUntil(worker.activate()));
self.addEventListener('fetch', (event) => {
  const response = worker.route(event.request, event.preloadResponse, (p) => event.waitUntil(p));
  if (response) event.respondWith(response);
});
self.addEventListener('message', (event) => event.waitUntil(worker.message(event.data, event.ports[0])));
