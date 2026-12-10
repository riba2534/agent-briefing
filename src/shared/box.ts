/**
 * 盒子（```html-box、```mermaid、```echarts）的共享常量：服务端（路由、响应头、文档模板）、前端（iframe 组件）
 * 和构建（scripts/vite-box-lib.mjs 把库拷进 dist/web/box-lib/）共用一份。
 */

/** 盒子文档的地址前缀：GET /api/box/<令牌>/<块 id>。放在 /api/ 下，已装的 Service Worker 一律不接管（见 pwa.ts 的 swBypasses）。 */
export const BOX_PATH_PREFIX = '/api/box/';

/** 盒子里能用的内置库的地址前缀，例如 /box-lib/echarts.min.js。 */
export const BOX_LIB_PREFIX = '/box-lib/';

/**
 * 内置库：构建时从 node_modules 拷进 dist/web/box-lib/ 的文件（包名、包里的文件、给 Agent 的固定文件名）。
 * 拷过去的文件名带内容哈希，固定名到它的对应写在 BOX_LIB_MANIFEST 里（scripts/vite-box-lib.mjs、server/box/libs.ts）。
 */
export const BOX_LIBS: readonly { pkg: string; from: string; file: string }[] = [
  { pkg: 'echarts', from: 'dist/echarts.min.js', file: 'echarts.min.js' },
  { pkg: 'mermaid', from: 'dist/mermaid.min.js', file: 'mermaid.min.js' },
];

/** dist/web/box-lib/ 里的清单：{ "echarts.min.js": "echarts.<哈希>.min.js", … }。 */
export const BOX_LIB_MANIFEST = 'manifest.json';

/** 盒子报高度的消息：{ type: BOX_MESSAGE_TYPE, height: number | null }。height 为 null 表示「加载到了，还没量高度」。 */
export const BOX_MESSAGE_TYPE = 'ab-box';

export interface BoxMessage {
  type: typeof BOX_MESSAGE_TYPE;
  height: number | null;
}

/** 从 message 事件的 data 里读出盒子报的高度；不是盒子的消息返回 undefined，「加载到了」返回 null。 */
export function readBoxMessage(data: unknown): number | null | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const m = data as Partial<BoxMessage>;
  if (m.type !== BOX_MESSAGE_TYPE) return undefined;
  if (m.height === null) return null;
  return typeof m.height === 'number' && Number.isFinite(m.height) && m.height >= 0 ? m.height : undefined;
}

/** 盒子的地址：页面详情给的前缀（BoxAccessDTO.base）后面接块 id。 */
export function boxUrl(base: string, blockId: string): string {
  return `${base}/${encodeURIComponent(blockId)}`;
}
