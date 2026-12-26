import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import type { AppDeps, AppEnv } from './context';
import { AppEvents, guideUrl } from './context';
import type { Config } from './config';
import type { Db } from './db/db';
import { ApiError } from './lib/errors';
import { csrfProtection, sessionMiddleware } from './auth/session';
import { webAuthRoutes } from './routes/web-auth';
import { webInviteRoutes } from './routes/web-invites';
import { webInviteRequestRoutes } from './routes/web-invite-requests';
import { webUserRoutes } from './routes/web-users';
import { webSpaceRoutes } from './routes/web-spaces';
import { webPageRoutes } from './routes/web-pages';
import { webDashboardRoutes } from './routes/web-dashboards';
import { webDashboardTemplateRoutes } from './routes/web-dashboard-templates';
import { agentApiRoutes } from './routes/agent-api';
import { docsRoutes } from './routes/docs';
import { boxRoutes } from './routes/box';
import { boxContentSecurityPolicy } from './box/document';
import { hashedBoxLibs, loadBoxLibs } from './box/libs';
import { redactBoxToken } from './box/token';
import { settleLivePages } from './pages/live';
import { CACHE_PREFIX, MANIFEST_URL, SW_MARKER_HEADER, SW_MARKER_VALUE, SW_URL } from '../shared/pwa';
import { BOX_LIB_PREFIX, BOX_PATH_PREFIX } from '../shared/box';

/**
 * 网页的内容安全策略：不允许内联脚本和样式表、不加载外部资源、开启 Trusted Types。
 * Trusted Types 只允许建一个策略 ab-sw（src/web/pwa/register.ts 的 SW_TRUSTED_TYPES_POLICY）：
 * navigator.serviceWorker.register() 只收 TrustedScriptURL，这个策略只放行 /sw.js 一个地址。
 * frame-src 只放行盒子（```html-box 等，见 server/box/）：本站同源，设了 BOX_ORIGIN 时换成那一个源。
 * 浏览器按父页面的 frame-src 检查子框架的每次导航，盒子把自己跳到外站会被它挡住。
 */
export function contentSecurityPolicy(config: Pick<Config, 'boxOrigin'>): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    `frame-src ${config.boxOrigin ?? "'self'"}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types ab-sw",
  ].join('; ');
}

/** 没设 BOX_ORIGIN 时的网页 CSP。 */
export const CONTENT_SECURITY_POLICY = contentSecurityPolicy({ boxOrigin: null });

/**
 * dist 里没有 sw.js（PWA=off 的应急构建、以后不再带 Service Worker 的版本）时，/sw.js 发这个「自毁」脚本。
 * 装过 Service Worker 的设备检查更新时拿到它：安装即接管，删掉应用外壳缓存、注销自己，再让开着的页面重新导航，
 * 之后的请求都直接走网络。没有 fetch 处理函数，接管期间的请求也直接走网络。
 * 只重新导航受它控制的页面：第一次安装（这台设备本来没有 Service Worker）时不接管任何页面，不会反复刷新。
 */
export const RETIRE_SW_SCRIPT = `// Agent Briefing：这个版本不带 Service Worker，注销已安装的
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(${JSON.stringify(CACHE_PREFIX)})).map((k) => caches.delete(k)));
    await self.registration.unregister();
    const windows = await self.clients.matchAll({ type: 'window' });
    await Promise.all(windows.map((w) => w.navigate(w.url).catch(() => null)));
  })());
});
`;

/** 网页接口单个请求体的上限：要容得下最大的批阅草稿（每题填空和备注各 4000 字），同时挡住无界的请求体。 */
export const WEB_BODY_MAX_BYTES = 4 * 1024 * 1024;

export function createDeps(input: { db: Db; config: Config; now?: () => Date; boxKey?: Uint8Array }): AppDeps {
  return {
    db: input.db,
    config: input.config,
    now: input.now ?? (() => new Date()),
    events: new AppEvents(),
    boxKey: input.boxKey ?? randomBytes(32),
  };
}

/**
 * 主机名的规范写法：小写，去掉结尾的点（box.example.net. 和 box.example.net 是同一个主机），IPv6 带方括号、按 URL 的规则写成最短形式。
 * 不看端口：服务跑在明文 HTTP 上（反向代理终结 TLS），Host 里原样转发来的 :443 在 http:// 的 URL 里不会被当成默认端口去掉。
 */
export function normalizeHostname(hostname: string): string {
  // 逐个去掉结尾的点（不用 /\.+$/：中间有一长串点时它要来回扫）
  let end = hostname.length;
  while (end > 0 && hostname[end - 1] === '.') end--;
  return hostname.slice(0, end).toLowerCase();
}

/** 请求的主机名（规范写法），来自 Host 头；解析不了返回空串。 */
function requestHostname(c: Context<AppEnv>): string {
  try {
    return normalizeHostname(new URL(c.req.url).hostname);
  } catch {
    return '';
  }
}

function clientIp(c: Context<AppEnv>, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      const last = parts[parts.length - 1];
      if (last) return last;
    }
  }
  try {
    return getConnInfo(c as unknown as Context).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export function createApp(deps: AppDeps): Hono<AppEnv> {
  // 回滚到上一版程序期间被改回待处理的活页（事项、展示页），放回 collected（见 pages/live.ts）
  const settled = settleLivePages(deps.db);
  if (settled > 0) console.log(`启动时把 ${settled} 个事项、展示页从待处理放回了看板`);

  const app = new Hono<AppEnv>();
  const pageCsp = contentSecurityPolicy(deps.config);
  const boxCsp = boxContentSecurityPolicy(deps.config);

  app.use('*', async (c, next) => {
    c.set('clientIp', clientIp(c, deps.config.trustProxy));
    await next();
    const p = c.req.path;
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (p.startsWith(BOX_PATH_PREFIX)) {
      // 盒子：自己的 CSP（不透明源、不能联网、只许本站嵌入），不带 X-Frame-Options（它要被本站的页面嵌入）
      c.header('Cross-Origin-Resource-Policy', 'same-origin');
      c.header('Content-Security-Policy', boxCsp);
      // DNS 预解析不受 CSP 管，可以被用来往外带数据：盒子里关掉
      c.header('X-DNS-Prefetch-Control', 'off');
    } else {
      c.header('X-Frame-Options', 'DENY');
      // 盒子是不透明源，加载 /box-lib/ 的脚本算跨源请求，same-origin 会把它挡掉
      c.header('Cross-Origin-Resource-Policy', p.startsWith(BOX_LIB_PREFIX) ? 'cross-origin' : 'same-origin');
      c.header('Content-Security-Policy', pageCsp);
    }
    if (deps.config.cookieSecure) c.header('Strict-Transport-Security', 'max-age=31536000');
    if (p.startsWith('/api/')) c.header('Cache-Control', 'no-store');
  });

  // 设了 BOX_ORIGIN：盒子的源上只有盒子和内置库（GET、HEAD），别的一律 404，那里登录不了、也调不了接口；
  // 本站的源上不再给盒子，盒子只从盒子的源出。按 Host 的主机名分（反向代理要原样转发 Host）：
  // BOX_ORIGIN 的主机名不能和本站相同（config.ts），所以这个主机名上不论哪个端口（:443、:8443……）都只给盒子
  if (deps.config.boxOrigin) {
    const boxHostname = normalizeHostname(new URL(deps.config.boxOrigin).hostname);
    app.use('*', async (c, next) => {
      const p = c.req.path;
      const isBox = p.startsWith(BOX_PATH_PREFIX);
      if (requestHostname(c) === boxHostname) {
        const allowed = (c.req.method === 'GET' || c.req.method === 'HEAD') && (isBox || p.startsWith(BOX_LIB_PREFIX));
        if (!allowed) return c.text('Not Found', 404);
      } else if (isBox) {
        const item = { code: 'not_found', message: `没有这个接口：${c.req.method} ${p}` };
        return c.json({ error: item, errors: [item] }, 404);
      }
      await next();
    });
  }

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      for (const [k, v] of Object.entries(err.headers)) c.header(k, v);
      return c.json(err.toBody(), err.status as 400);
    }
    if (err instanceof HTTPException) {
      const status = err.status;
      const body = { error: { code: 'http_error', message: err.message || 'HTTP 错误' }, errors: [] as unknown[] };
      body.errors.push(body.error);
      return c.json(body, status);
    }
    // 盒子地址里的令牌不进日志
    console.error('[error]', c.req.method, redactBoxToken(c.req.path), err);
    const item = { code: 'internal_error', message: '服务器内部错误，请稍后重试' };
    return c.json({ error: item, errors: [item] }, 500);
  });

  app.get('/healthz', (c) => {
    deps.db.get('SELECT 1');
    return c.json({ ok: true, version: deps.config.commit });
  });

  // 给 Agent 读的说明：/agent-guide.md、/llms.txt、/openapi.json
  app.route('/', docsRoutes(deps));

  // Agent API：只认 Bearer key
  app.route('/api/v1', agentApiRoutes(deps));

  // 网页接口：只认会话 cookie + CSRF
  const web = new Hono<AppEnv>();
  // 网页接口的请求体都是小 JSON；限制大小，防止未登录的请求把整个请求体读进内存
  web.use(
    '*',
    bodyLimit({
      maxSize: WEB_BODY_MAX_BYTES,
      onError: () => {
        throw new ApiError(413, 'too_large', `请求体超过 ${WEB_BODY_MAX_BYTES / 1024 / 1024} MiB`);
      },
    }),
  );
  web.use('*', sessionMiddleware(deps));
  web.use('*', csrfProtection(deps));
  web.route('/', webAuthRoutes(deps));
  web.route('/', webInviteRoutes(deps));
  web.route('/', webInviteRequestRoutes(deps));
  web.route('/', webUserRoutes(deps));
  web.route('/', webSpaceRoutes(deps));
  web.route('/', webPageRoutes(deps));
  web.route('/', webDashboardRoutes(deps));
  web.route('/', webDashboardTemplateRoutes(deps));
  app.route('/api/web', web);

  // 盒子：只认令牌，不经过会话和 CSRF（iframe 的请求不带 CSRF 头）；要在下面 /api/* 的 JSON 404 之前
  const boxLibs = loadBoxLibs(deps.config.webDistDir);
  app.route(BOX_PATH_PREFIX.slice(0, -1), boxRoutes(deps, boxLibs));

  app.all('/api/*', (c) => {
    const item = {
      code: 'not_found',
      message: `没有这个接口：${c.req.method} ${c.req.path}`,
      hint: `Agent 请先读 ${guideUrl(deps)}`,
      docs: guideUrl(deps),
    };
    return c.json({ error: item, errors: [item] }, 404);
  });

  // 前端静态文件与 SPA 回退。Service Worker 脚本、Manifest 和入口 HTML 都是 no-cache（每次向服务器确认），
  // 部署之后浏览器才能马上发现新版本；带哈希的资源长期缓存；public 里其他不带哈希的文件缓存一天。
  const webDir = deps.config.webDistDir;
  const indexFile = path.join(webDir, 'index.html');
  const swFile = path.join(webDir, 'sw.js');
  const readText = (file: string): string | null => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  };

  // 前端没构建时也发自毁脚本：这台服务器上没有 Service Worker
  app.get(SW_URL, (c) =>
    c.body(readText(swFile) ?? RETIRE_SW_SCRIPT, 200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
    }),
  );

  if (fs.existsSync(indexFile)) {
    const root = path.relative(process.cwd(), webDir) || '.';
    app.get(MANIFEST_URL, (c) => {
      const manifest = readText(path.join(webDir, MANIFEST_URL.slice(1)));
      if (!manifest) return c.text('Not Found', 404);
      return c.body(manifest, 200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache' });
    });
    // 缓存头在交给 serveStatic 之前就设好：它的 onFound 在响应建好之后才调用，那时再设的头在标准的 Response 上不生效。
    // 找不到文件时 serveStatic 交给后面的处理，后面都会重新设 Cache-Control。
    const staticFiles = serveStatic({ root });
    app.get('/assets/*', (c, next) => {
      c.header('Cache-Control', 'public, max-age=31536000, immutable');
      return staticFiles(c, next);
    });
    // 带哈希的资源找不到时不能回退成入口 HTML：浏览器和 Service Worker 会把 HTML 当成脚本或样式
    app.get('/assets/*', (c) => {
      c.header('Cache-Control', 'no-store');
      return c.text('Not Found', 404);
    });
    // 盒子里用的内置库（见 box/libs.ts）：带内容哈希的文件缓存一年；给 Agent 的固定地址返回同样的内容，缓存一天。
    // 找不到时同样不回退成入口 HTML
    const hashedLibs = hashedBoxLibs(boxLibs);
    const libFiles = serveStatic({
      root,
      rewriteRequestPath: (p) => `${BOX_LIB_PREFIX}${boxLibs[p.slice(BOX_LIB_PREFIX.length)] ?? p.slice(BOX_LIB_PREFIX.length)}`,
    });
    app.get(`${BOX_LIB_PREFIX}*`, (c, next) => {
      const immutable = hashedLibs.has(c.req.path.slice(BOX_LIB_PREFIX.length));
      c.header('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=86400');
      return libFiles(c, next);
    });
    app.get(`${BOX_LIB_PREFIX}*`, (c) => {
      c.header('Cache-Control', 'no-store');
      return c.text('Not Found', 404);
    });
    // public 里的文件（favicon、图标、截图等）。只找像文件名的路径；/index.html 走下面的 SPA 回退（no-cache）
    app.get('*', (c, next) => {
      if (!/\/[^/]+\.[^/]+$/.test(c.req.path) || c.req.path === '/index.html') return next();
      c.header('Cache-Control', 'public, max-age=86400');
      return staticFiles(c, next);
    });
    app.get('*', (c) => {
      c.header('Cache-Control', 'no-cache');
      // 告诉 Service Worker 这个版本带 Service Worker；回滚到不带的版本后没有这个头，Service Worker 据此注销自己
      if (fs.existsSync(swFile)) c.header(SW_MARKER_HEADER, SW_MARKER_VALUE);
      return c.html(fs.readFileSync(indexFile, 'utf8'));
    });
  } else {
    app.get('*', (c) => c.text('前端尚未构建：先运行 npm run build:web', 503));
  }

  return app;
}
