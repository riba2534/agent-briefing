/**
 * 沙箱里的 HTML 文档，给页面里的 <iframe sandbox="allow-scripts"> 加载。只认令牌，不读 cookie、不看会话。
 * - GET /api/box/<令牌>/<块 id>：一个盒子（```html-box、```mermaid、```echarts），令牌见 server/box/token.ts；
 * - GET /api/box/<令牌>/view：工作台的一版自定义视图，令牌见 server/box/dashboard-token.ts。
 * 响应头（盒子自己的 CSP，不带 X-Frame-Options）由 app.ts 的全局中间件按路径设；隔离的三层见 server/box/document.ts。
 */
import { Hono, type MiddlewareHandler } from 'hono';
import type { AppDeps, AppEnv } from '../context';
import { VersionCache } from '../lib/version-cache';
import { getPageVersion } from '../pages/common';
import { templateForBox } from '../dashboards/templates';
import { dashboardDocument } from '../box/dashboard-document';
import { verifyDashboardToken } from '../box/dashboard-token';
import { boxDocument } from '../box/document';
import type { BoxLibFiles } from '../box/libs';
import { verifyBoxToken } from '../box/token';
import { parseBriefing } from '../../shared/briefing';
import type { BoxSpec } from '../../shared/briefing/types';
import { BOX_PATH_PREFIX } from '../../shared/box';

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

/**
 * 请求的原始路径是不是字面上的 /api/box/<令牌>/<块 id>：Hono 先解码再匹配路由，/%61pi/box/… 也会走到这里。
 * 浏览器和 Service Worker 不解码路径，按 /%61pi/… 算，不认为它在 /api/ 下（旧的 Service Worker 会接管它，
 * 拿到一份没有 X-Briefing-Sw 的 HTML 就注销自己）。所以只认字面形式：不带百分号编码、没有多余的斜杠。
 */
export function isLiteralBoxPath(rawUrl: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    return false;
  }
  return pathname.startsWith(BOX_PATH_PREFIX) && !pathname.includes('%') && !pathname.includes('//');
}

/** 页面在、所在空间的主人没被停用（停用的账号看不到页面，它的盒子也不给）。空间被删时页面一起没了。 */
function pageVisible(deps: AppDeps, pageId: string): boolean {
  return !!deps.db.get(
    `SELECT p.id FROM pages p JOIN spaces s ON s.id = p.space_id JOIN users u ON u.id = s.owner_id
     WHERE p.id = ? AND u.disabled_at IS NULL`,
    pageId,
  );
}

/** libs：内置库的实际文件名（带内容哈希，见 server/box/libs.ts），模板里的 <script src> 用它。 */
export function boxRoutes(deps: AppDeps, libs: BoxLibFiles): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  /** 两种文档共用：地址要是字面写法，而且只给 iframe。 */
  const frameOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
    // 不是字面上的 /api/box/…：和别的不存在的接口一样返回 JSON 的 404，不给 HTML
    if (!isLiteralBoxPath(c.req.raw.url)) {
      const item = { code: 'not_found', message: `没有这个接口：${c.req.method} ${c.req.path}` };
      return c.json({ error: item, errors: [item] }, 404);
    }
    // 只给 iframe：直接在地址栏、新标签页打开（Sec-Fetch-Dest: document）拿不到 HTML。不带这个头的旧浏览器靠 CSP 的 sandbox 兜底
    const dest = c.req.header('sec-fetch-dest');
    if (dest !== undefined && dest !== 'iframe') return c.text('这个地址只能在 Agent Briefing 的页面里显示', 403);
    return next();
  };
  const EXPIRED = '链接已过期或不对：回到页面点「重新加载」';
  const HTML = { 'Content-Type': 'text/html; charset=utf-8' };

  // 块 id 都是 b 加数字，不会和 view 撞上；两种令牌的前缀和签名都不同，拿错了地址只会 403
  r.get('/:token/view', frameOnly, (c) => {
    const claims = verifyDashboardToken(deps, c.req.param('token'));
    if (!claims) return c.text(EXPIRED, 403);
    const template = templateForBox(deps.db, claims.dashboardId, claims.version);
    if (!template) return c.text('没有这一版自定义视图', 404);
    return c.body(dashboardDocument(template), 200, HTML);
  });

  r.get('/:token/:block', frameOnly, (c) => {
    // 令牌绑定了块 id：一个盒子的令牌取不到同一版的别的盒子
    const claims = verifyBoxToken(deps, c.req.param('token'), c.req.param('block'));
    if (!claims) return c.text(EXPIRED, 403);
    // 页面已经不在了（空间被删）、主人被停用时不再给，哪怕缓存里还有
    const box = pageVisible(deps, claims.pageId) ? boxesOf(deps, claims.pageId, claims.version)?.get(claims.blockId) : undefined;
    if (!box) return c.text('没有这个盒子', 404);
    const html = boxDocument({ kind: box.spec.kind, libs, content: box.content, height: box.spec.height });
    return c.body(html, 200, HTML);
  });
  return r;
}
