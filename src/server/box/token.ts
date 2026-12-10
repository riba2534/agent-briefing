/**
 * 盒子令牌：盒子的地址（GET /api/box/<令牌>/<块 id>）只认它，不读 cookie、不看会话。
 * 页面详情接口（机主已登录、能看这个页面）给出这一版的令牌；令牌绑定页面、版本和过期时间，
 * 用进程内随机密钥（AppDeps.boxKey）做 HMAC-SHA256。进程重启后旧令牌全部失效，前端遇到失败给「重新加载」重新取详情。
 *
 * 格式：<页面 id>.<版本号>.<过期时间，Unix 秒>.<签名，base64url>。页面 id 和版本号本来就出现在页面地址里，不是秘密。
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AppDeps } from '../context';

/** 令牌的有效期：12 小时。页面开着超过这么久，没加载过的盒子要点「重新加载」。 */
export const BOX_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

const TOKEN_RE = /^(pg_[0-9a-z]{1,64})\.([1-9]\d{0,8})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;

export interface BoxClaims {
  pageId: string;
  version: number;
}

function sign(key: Uint8Array, pageId: string, version: number, exp: number): string {
  return createHmac('sha256', key).update(`ab-box\0${pageId}\0${version}\0${exp}`).digest('base64url');
}

/** 给第 version 版发一个令牌，返回令牌和过期时间。 */
export function issueBoxToken(deps: Pick<AppDeps, 'boxKey' | 'now'>, pageId: string, version: number): { token: string; expiresAt: Date } {
  const exp = Math.floor((deps.now().getTime() + BOX_TOKEN_TTL_MS) / 1000);
  return { token: `${pageId}.${version}.${exp}.${sign(deps.boxKey, pageId, version, exp)}`, expiresAt: new Date(exp * 1000) };
}

/** 核对令牌：格式对、签名对、没过期时返回它绑定的页面和版本，否则返回 null。 */
export function verifyBoxToken(deps: Pick<AppDeps, 'boxKey' | 'now'>, token: string): BoxClaims | null {
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const pageId = m[1]!;
  const version = Number(m[2]);
  const exp = Number(m[3]);
  const given = Buffer.from(m[4]!, 'base64url');
  const expected = Buffer.from(sign(deps.boxKey, pageId, version, exp), 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (exp * 1000 <= deps.now().getTime()) return null;
  return { pageId, version };
}
