/**
 * GET /api/box/<令牌>/<块 id>：一个盒子（```html-box、```mermaid、```echarts）的 HTML 文档，给页面里的
 * <iframe sandbox="allow-scripts"> 加载。只认令牌（server/box/token.ts），不读 cookie、不看会话。
 * 响应头（盒子自己的 CSP，不带 X-Frame-Options）由 app.ts 的全局中间件按路径设；隔离的三层见 server/box/document.ts。
 */
import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';
import { VersionCache } from '../lib/version-cache';
import { getPage, getPageVersion } from '../pages/common';
import { boxDocument, siteOrigin } from '../box/document';
import type { BoxLibFiles } from '../box/libs';
import { verifyBoxToken } from '../box/token';
import { parseBriefing } from '../../shared/briefing';
import type { BoxSpec } from '../../shared/briefing/types';

/** 一版里的盒子：块 id → 设置和内容。版本只插入不修改，缓存不用失效；条数不多（每条最多约 1 MiB）。 */
const boxesCache = new VersionCache<Map<string, { spec: BoxSpec; content: string }>>(32);

function boxesOf(deps: AppDeps, pageId: string, version: number): Map<string, { spec: BoxSpec; content: string }> | null {
  const cached = boxesCache.get(deps.db, pageId, version);
  if (cached) return cached;
  const row = getPageVersion(deps.db, pageId, version);
  if (!row) return null;
  const boxes = new Map<string, { spec: BoxSpec; content: string }>();
  for (const b of parseBriefing(row.source_md).blocks) {
    if (b.box && b.node.type === 'code') boxes.set(b.id, { spec: b.box, content: b.node.value });
  }
  boxesCache.set(deps.db, pageId, version, boxes);
  return boxes;
}

/** libs：内置库的实际文件名（带内容哈希，见 server/box/libs.ts），模板里的 <script src> 用它。 */
export function boxRoutes(deps: AppDeps, libs: BoxLibFiles): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.get('/:token/:block', (c) => {
    // 只给 iframe：直接在地址栏、新标签页打开（Sec-Fetch-Dest: document）拿不到 HTML。不带这个头的旧浏览器靠 CSP 的 sandbox 兜底
    const dest = c.req.header('sec-fetch-dest');
    if (dest !== undefined && dest !== 'iframe') return c.text('这个地址只能在 Agent Briefing 的页面里显示', 403);
    const claims = verifyBoxToken(deps, c.req.param('token'));
    if (!claims) return c.text('链接已过期或不对：回到页面点「重新加载」', 403);
    // 页面已经不在了（空间被删）时不再给，哪怕缓存里还有
    const box = getPage(deps.db, claims.pageId) ? boxesOf(deps, claims.pageId, claims.version)?.get(c.req.param('block')) : undefined;
    if (!box) return c.text('没有这个盒子', 404);
    const html = boxDocument({ kind: box.spec.kind, libs, content: box.content, height: box.spec.height, parentOrigin: siteOrigin(deps.config) });
    return c.body(html, 200, { 'Content-Type': 'text/html; charset=utf-8' });
  });
  return r;
}
