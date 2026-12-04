import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppDeps, AppEnv } from '../context';
import { randomToken, safeEqual, sha256Hex } from '../lib/ids';
import { ApiError, forbidden, unauthorized } from '../lib/errors';
import type { SessionRow, UserRow } from './rows';

export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function sessionCookieName(deps: AppDeps): string {
  // __Host- 前缀要求 Secure + Path=/ + 无 Domain，浏览器会拒绝被子域覆盖
  return deps.config.cookieSecure ? '__Host-ab_session' : 'ab_session';
}

/** 新建会话并写 cookie，返回会话行（含 csrf_token）。 */
export function createSession(deps: AppDeps, c: Context<AppEnv>, user: UserRow): SessionRow {
  const token = randomToken();
  const now = deps.now();
  const row: SessionRow = {
    id: sha256Hex(token),
    user_id: user.id,
    csrf_token: randomToken(),
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    last_seen_at: now.toISOString(),
    user_agent: (c.req.header('user-agent') ?? '').slice(0, 300) || null,
    ip: c.get('clientIp') ?? null,
  };
  deps.db.run(
    `INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at, last_seen_at, user_agent, ip)
     VALUES (:id, :user_id, :csrf_token, :created_at, :expires_at, :last_seen_at, :user_agent, :ip)`,
    { ...row },
  );
  setSessionCookie(deps, c, token);
  return row;
}

function setSessionCookie(deps: AppDeps, c: Context<AppEnv>, token: string): void {
  setCookie(c, sessionCookieName(deps), token, {
    httpOnly: true,
    secure: deps.config.cookieSecure,
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

/** 删除当前会话并清 cookie。 */
export function destroySession(deps: AppDeps, c: Context<AppEnv>): void {
  const session = c.get('session');
  if (session) deps.db.run('DELETE FROM sessions WHERE id = ?', session.id);
  deleteCookie(c, sessionCookieName(deps), { path: '/', secure: deps.config.cookieSecure });
}

/** 删除某用户的全部会话，可保留一个（改密码时保留当前会话）。 */
export function destroyUserSessions(deps: AppDeps, userId: string, exceptSessionId?: string): void {
  if (exceptSessionId) {
    deps.db.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', userId, exceptSessionId);
  } else {
    deps.db.run('DELETE FROM sessions WHERE user_id = ?', userId);
  }
}

/**
 * 网页接口的会话中间件：读 cookie，找到有效会话和未停用的用户，设置 c.var.user / c.var.session。
 * 找不到时两者为 null，不报错；需要登录的路由再用 requireUser。
 */
export function sessionMiddleware(deps: AppDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set('user', null);
    c.set('session', null);
    const token = getCookie(c, sessionCookieName(deps));
    if (token && token.length <= 200) {
      const id = sha256Hex(token);
      const session = deps.db.get<SessionRow>('SELECT * FROM sessions WHERE id = ?', id);
      const now = deps.now();
      if (session && new Date(session.expires_at).getTime() > now.getTime()) {
        const user = deps.db.get<UserRow>('SELECT * FROM users WHERE id = ? AND disabled_at IS NULL', session.user_id);
        if (user) {
          c.set('user', user);
          c.set('session', session);
          if (now.getTime() - new Date(session.last_seen_at).getTime() > TOUCH_INTERVAL_MS) {
            deps.db.run(
              'UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?',
              now.toISOString(),
              new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
              id,
            );
            // 服务端续期后，浏览器里的 cookie 也要跟着续期
            setSessionCookie(deps, c, token);
          }
        }
      } else if (session) {
        deps.db.run('DELETE FROM sessions WHERE id = ?', id);
      }
    }
    await next();
  };
}

/**
 * 网页接口的 CSRF 防护，挂在 sessionMiddleware 之后：
 * - 写操作（非 GET/HEAD/OPTIONS）必须是 application/json，否则 415；
 * - 带 Origin 头时，它的 host 必须等于请求的 Host 或 PUBLIC_URL 的 host，否则 403；
 * - 已登录时必须带 X-CSRF-Token 且等于会话里的 csrf_token，否则 403 csrf_failed。
 * 未登录的写操作（登录、注册）只做前两项检查。
 */
export function csrfProtection(deps: AppDeps): MiddlewareHandler<AppEnv> {
  const publicHost = new URL(deps.config.publicUrl).host;
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    const ct = (c.req.header('content-type') ?? '').toLowerCase();
    if (!ct.startsWith('application/json')) {
      throw new ApiError(415, 'unsupported_media_type', '网页接口只接受 application/json');
    }
    const origin = c.req.header('origin');
    if (origin) {
      let originHost = '';
      try {
        originHost = new URL(origin).host;
      } catch {
        /* 非法 Origin 按不匹配处理 */
      }
      const host = c.req.header('host') ?? '';
      if (originHost !== host && originHost !== publicHost) {
        throw forbidden('csrf_failed', '请求来源不被允许');
      }
    }
    if (c.req.header('sec-fetch-site') === 'cross-site') {
      throw forbidden('csrf_failed', '请求来源不被允许');
    }
    const session = c.get('session');
    if (session) {
      const sent = c.req.header('x-csrf-token') ?? '';
      if (!safeEqual(sent, session.csrf_token)) {
        throw forbidden('csrf_failed', 'CSRF 校验失败，请刷新页面后重试');
      }
    }
    return next();
  };
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('user')) throw unauthorized('not_logged_in', '请先登录');
  return next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user) throw unauthorized('not_logged_in', '请先登录');
  if (!user.is_admin) throw forbidden('admin_only', '只有管理员可以执行这个操作');
  return next();
};

/** 取当前登录用户；路由已挂 requireUser 时使用。 */
export function currentUser(c: Context<AppEnv>): UserRow {
  const user = c.get('user');
  if (!user) throw unauthorized('not_logged_in', '请先登录');
  return user;
}
