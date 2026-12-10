/**
 * Service Worker 的缓存与路由逻辑。sw.ts 只做事件接线，浏览器能力都从 deps 传进来，测试里换成假的。
 *
 * 目标是启动快、断网时有明确的状态，不是离线可用：
 * - 页面导航网络优先、不设超时：版本正确比快重要，部署之后下一次打开拿到的就是服务器上的当前版本。
 *   只有网络失败或服务器暂时不可用（502/503/504）时才用缓存的外壳，外壳里的页面自己显示离线状态。
 * - 带哈希的静态资源缓存优先：启动时只差入口 HTML 一个往返。
 * - 接口等用户的私有数据一律不经过这里（swBypasses），不进缓存。
 * - 回滚检测：导航拿到 200 的 HTML 却没有 X-Briefing-Sw，说明服务器换回了没有 Service Worker 的版本。
 *   浏览器对返回 HTML 的 sw.js 只会更新失败、不会注销，所以只能由这里发现：照常返回这个页面，同时清缓存、注销自己。
 */
import { swBypasses, type SwBuildReply, type SwRequest } from '../../shared/pwa';
import { deleteShellCaches, isHtmlResponse, isRollbackResponse, readBuildMeta, shellCacheName } from './shell';

/** 用到的 Cache Storage 能力（浏览器的 caches 直接满足）。 */
export interface ShellCacheStorage {
  open(name: string): Promise<{ put(request: RequestInfo | URL, response: Response): Promise<void> }>;
  /** 只读查找，不会像 open 那样顺手建出一个空缓存。 */
  match(request: RequestInfo | URL, options: { cacheName: string }): Promise<Response | undefined>;
  has(name: string): Promise<boolean>;
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

export interface WorkerDeps {
  build: string;
  /** 预缓存清单：站内绝对路径，含入口 /。 */
  precache: readonly string[];
  /** Service Worker 所在的源（self.location.origin）。 */
  origin: string;
  caches: ShellCacheStorage;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  skipWaiting(): Promise<void>;
  claim(): Promise<void>;
  /** 开启 Navigation Preload；浏览器不支持时不传。 */
  enableNavigationPreload?: () => Promise<void>;
  unregister(): Promise<boolean>;
}

/** 服务器暂时不可用（部署、重启时反向代理会返回这些）：用缓存的外壳，页面显示离线状态。 */
const UNAVAILABLE = new Set([502, 503, 504]);

export function createShellWorker(deps: WorkerDeps) {
  const cacheName = shellCacheName(deps.build);
  const entryUrl = new URL('/', deps.origin).href;
  // 入口 / 只给导航用；页面自己 fetch('/')（探测服务器版本）必须走网络
  const cacheFirstPaths = new Set(deps.precache.filter((p) => p !== '/'));
  // 发现回滚之后不再从缓存里取东西。只在内存里：Service Worker 被回收再启动后就没了，写缓存前另外看缓存还在不在
  let retired = false;

  async function cachedShell(): Promise<Response | undefined> {
    if (retired) return undefined;
    return deps.caches.match(entryUrl, { cacheName });
  }

  async function retire(): Promise<void> {
    if (retired) return;
    retired = true;
    await deleteShellCaches(deps.caches);
    await deps.unregister();
  }

  async function navigate(
    request: Request,
    preload: Promise<Response | undefined> | undefined,
    waitUntil: (p: Promise<unknown>) => void,
  ): Promise<Response> {
    let res: Response;
    try {
      res = (await preload) ?? (await deps.fetch(request));
    } catch {
      return (await cachedShell()) ?? Response.error();
    }
    if (UNAVAILABLE.has(res.status)) return (await cachedShell()) ?? res;
    if (isRollbackResponse(res)) waitUntil(retire().catch(() => undefined));
    return res;
  }

  async function cacheFirst(request: Request, url: URL, waitUntil: (p: Promise<unknown>) => void): Promise<Response> {
    const hit = retired ? undefined : await deps.caches.match(request, { cacheName });
    if (hit) return hit;
    const res = await deps.fetch(request);
    // 只缓存带哈希的资源的完整响应；HTML（旧服务端对找不到的文件回退成 index.html）不能当脚本缓存
    if (!retired && url.pathname.startsWith('/assets/') && res.status === 200 && !isHtmlResponse(res)) {
      const copy = res.clone();
      // 缓存已经不在了（回滚后被清掉，Service Worker 被回收再启动后 retired 又是 false）就不写，
      // 不然会把回滚版本的资源写进重新建出来的缓存
      const save = async () => {
        if (await deps.caches.has(cacheName)) await (await deps.caches.open(cacheName)).put(request, copy);
      };
      waitUntil(save().catch(() => undefined));
    }
    return res;
  }

  return {
    /**
     * 安装：先绕过 HTTP 缓存取入口 HTML，核对构建号和自己一致（不一致说明服务器已经是别的版本，装上就会拿旧外壳顶替新版本），
     * 再取预缓存清单里的其他文件；任何一个失败（或返回的是 HTML）都让安装失败，浏览器下次检查更新时重来。
     */
    async install(): Promise<void> {
      const entry = await deps.fetch(entryUrl, { cache: 'reload' });
      if (!entry.ok) throw new Error(`入口 HTML 返回 ${entry.status}`);
      const served = readBuildMeta(await entry.clone().text());
      if (served !== deps.build) throw new Error(`服务器上的构建是 ${served ?? '（没有构建号）'}，不是 ${deps.build}`);
      const rest = await Promise.all(
        [...cacheFirstPaths].map(async (p) => {
          const url = new URL(p, deps.origin).href;
          const res = await deps.fetch(url);
          if (!res.ok) throw new Error(`预缓存 ${p} 返回 ${res.status}`);
          // 核对入口之后服务器可能又换了版本：旧服务端对找不到的文件返回 200 的入口 HTML，不能当成脚本、样式缓存
          if (isHtmlResponse(res)) throw new Error(`预缓存 ${p} 返回的是 HTML`);
          return [url, res] as const;
        }),
      );
      const cache = await deps.caches.open(cacheName);
      await cache.put(entryUrl, entry);
      await Promise.all(rest.map(([url, res]) => cache.put(url, res)));
    },

    /** 激活：删掉其他构建的缓存，开启 Navigation Preload（导航请求和启动 Service Worker 并行），接管已打开的页面。 */
    async activate(): Promise<void> {
      await deleteShellCaches(deps.caches, cacheName);
      if (deps.enableNavigationPreload) await deps.enableNavigationPreload().catch(() => undefined);
      await deps.claim();
    },

    /**
     * 返回要交给 respondWith 的响应；返回 null 表示不接管，浏览器直接走网络（旁路的导航用掉预加载的响应，见下）。
     * waitUntil 用来让写缓存、注销这些收尾工作在响应返回后继续做完。
     */
    route(
      request: Request,
      preload: Promise<Response | undefined> | undefined,
      waitUntil: (p: Promise<unknown>) => void,
    ): Promise<Response> | null {
      if (request.method !== 'GET') return null;
      const url = new URL(request.url);
      // 只有顶层页面的导航才接管（用缓存的外壳、做回滚检测）。iframe 里的导航（盒子）一律不接管：
      // 盒子里的脚本能把自己跳到任意同源地址，不能让它拿一份没有 X-Briefing-Sw 的 HTML 骗 Service Worker 注销自己
      const topLevel = request.mode === 'navigate' && request.destination === 'document';
      if (url.origin !== deps.origin || swBypasses(url.pathname) || (request.mode === 'navigate' && !topLevel)) {
        // 不接管的导航（例如在应用里打开 /agent-guide.md）：开了 Navigation Preload 时浏览器已经发出了请求，
        // 用掉它的响应（不读写缓存），不然浏览器会丢掉它再发一次。其他旁路请求照旧不接管
        if (request.mode === 'navigate' && preload) return preload.then((r) => r ?? deps.fetch(request));
        return null;
      }
      let handled: Promise<Response>;
      if (topLevel) handled = navigate(request, preload, waitUntil);
      else if (url.pathname.startsWith('/assets/') || cacheFirstPaths.has(url.pathname)) handled = cacheFirst(request, url, waitUntil);
      else return null;
      // 缓存出了任何意外（存储被清、配额、浏览器实现差异）都退回直接请求网络，不能让页面打不开
      return handled.catch(() => deps.fetch(request));
    },

    /** 页面发来的消息：问构建号（通过 MessageChannel 的端口回复），或者让等待中的自己立即接管。 */
    async message(data: unknown, port?: { postMessage(message: SwBuildReply): void }): Promise<void> {
      const type = (data as Partial<SwRequest> | null)?.type;
      if (type === 'ab:get-build') port?.postMessage({ type: 'ab:build', build: deps.build });
      else if (type === 'ab:skip-waiting') await deps.skipWaiting();
    },
  };
}
