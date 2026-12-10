/**
 * PWA 的共享常量：服务端（响应头）、Service Worker（路由与缓存）和前端（注册、更新、退出登录清理）共用一份。
 */

/** Service Worker 脚本的地址。作用域是整个站点（/）。地址不要改：浏览器按这个地址找已安装的 Service Worker。 */
export const SW_URL = '/sw.js';

/** Web App Manifest 的地址。 */
export const MANIFEST_URL = '/manifest.webmanifest';

/**
 * 服务端在入口 HTML 的响应上带这个头（值为 SW_MARKER_VALUE），表示当前部署的版本带 Service Worker。
 * Service Worker 处理页面导航时看到响应里没有它（服务器回滚到了没有 Service Worker 的版本），就注销自己并清掉缓存。
 * 前端在 registration.update() 失败时也用它判断服务器是否还提供 Service Worker。
 */
export const SW_MARKER_HEADER = 'X-Briefing-Sw';
export const SW_MARKER_VALUE = '1';

/** 入口 HTML 里写构建号的 meta（<meta name="ab-build" content="…">），页面和 Service Worker 用它判断是不是同一次构建。 */
export const BUILD_META_NAME = 'ab-build';

/** Service Worker 的 Cache Storage 名字都以它开头：`${CACHE_PREFIX}<构建号>`。清理时只动这个前缀的缓存。 */
export const CACHE_PREFIX = 'ab-shell-';

/** Service Worker 不接管（不调用 respondWith，直接走网络）的路径前缀：接口返回用户的私有数据，一律不缓存。 */
const SW_BYPASS_PREFIXES: readonly string[] = ['/api/'];

/** Service Worker 不接管的完整路径：健康检查、给 Agent 读的说明、Service Worker 脚本和 Manifest 本身。 */
const SW_BYPASS_PATHS: readonly string[] = ['/healthz', '/agent-guide.md', '/llms.txt', '/openapi.json', SW_URL, MANIFEST_URL];

/**
 * 路径是否必须直接走网络（不经过 Service Worker 的缓存）。原始路径和解码后的路径都看：浏览器不解码路径里的 %xx，
 * 服务端（Hono）会，/%61pi/box/… 在这里是 /%61pi/…，到了服务端却是 /api/box/…。解码失败的（不合法的 %xx）一律旁路。
 */
export function swBypasses(pathname: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  return [pathname, decoded].some((p) => SW_BYPASS_PATHS.includes(p) || SW_BYPASS_PREFIXES.some((prefix) => p.startsWith(prefix)));
}

/** 页面和 Service Worker 之间的消息。 */
export type SwRequest =
  /** 问 Service Worker 的构建号；回复 SwBuildReply（通过 MessageChannel 的 port）。 */
  | { type: 'ab:get-build' }
  /** 让等待中的 Service Worker 立即接管。 */
  | { type: 'ab:skip-waiting' };

export interface SwBuildReply {
  type: 'ab:build';
  build: string;
}

/**
 * 本机存储里和当前用户有关的键都以它开头（批阅草稿等），退出登录时整组删除。
 * 和用户无关、属于这台设备的偏好（例如「添加到主屏幕」的引导已关掉）用 DEVICE_STORAGE_PREFIX，退出登录时保留。
 */
export const USER_STORAGE_PREFIX = 'agent-briefing:';
/** 批阅草稿的键：`${DRAFT_KEY_PREFIX}<页面 id>:v<版本>`。退出登录时据此数还没同步的草稿。 */
export const DRAFT_KEY_PREFIX = `${USER_STORAGE_PREFIX}draft:`;
export const DEVICE_STORAGE_PREFIX = 'agent-briefing-device:';
