/**
 * 页面和 Service Worker 共用的小工具：入口 HTML 里的构建号、回滚判断、缓存名与清理。
 * 这里不能依赖 DOM：Service Worker 里没有 document。
 */
import { BUILD_META_NAME, CACHE_PREFIX, SW_MARKER_HEADER, SW_MARKER_VALUE } from '../../shared/pwa';

/** 当前构建的应用外壳缓存名。 */
export function shellCacheName(build: string): string {
  return `${CACHE_PREFIX}${build}`;
}

/** 清理缓存用到的 Cache Storage 能力（页面的 caches 和 Service Worker 的 deps.caches 都满足）。 */
export interface CacheKeyStore {
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

/** 删掉应用外壳缓存（名字以 CACHE_PREFIX 开头的）；keep 指定的那一个留下。别的缓存一律不动。 */
export async function deleteShellCaches(store: CacheKeyStore, keep?: string): Promise<void> {
  const keys = await store.keys();
  await Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== keep).map((k) => store.delete(k)));
}

const BUILD_META_RE = new RegExp(`<meta\\s+name="${BUILD_META_NAME}"\\s+content="([^"]+)"`, 'i');

/** 从入口 HTML 里读构建号（只认构建插件 scripts/vite-pwa.mjs 写出的格式）；没有（PWA=off 的构建、上一版）返回 null。 */
export function readBuildMeta(html: string): string | null {
  return BUILD_META_RE.exec(html)?.[1] ?? null;
}

/** 响应是不是 HTML。 */
export function isHtmlResponse(res: Pick<Response, 'headers'>): boolean {
  return (res.headers.get('content-type') ?? '').toLowerCase().includes('text/html');
}

/**
 * 服务器是不是已经回滚到了没有 Service Worker 的版本：入口 HTML 正常返回（200、text/html），却没有 X-Briefing-Sw。
 * 5xx、重定向、网络错误都不算：那是服务器暂时不可用，不能因此注销。
 */
export function isRollbackResponse(res: Pick<Response, 'status' | 'headers'>): boolean {
  if (res.status !== 200 || !isHtmlResponse(res)) return false;
  return res.headers.get(SW_MARKER_HEADER) !== SW_MARKER_VALUE;
}
