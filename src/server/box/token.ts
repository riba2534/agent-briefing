/**
 * 盒子令牌：盒子的地址（GET /api/box/<令牌>/<块 id>）只认它，不读 cookie、不看会话。
 * 页面详情接口（机主已登录、能看这个页面）给这一版的每个盒子各一个令牌；令牌绑定页面、版本、块 id 和过期时间，
 * 用进程内随机密钥（AppDeps.boxKey）做 HMAC-SHA256。一个令牌只能取一个盒子：盒子就算借浏览器管不住的通道
 * （WebRTC、DNS 预解析）把自己的地址送出去，对方也只拿得到这个盒子本来就有的内容。
 * 进程重启后旧令牌全部失效，前端遇到失败给「重新加载」重新取详情。
 *
 * 格式：<页面 id>.<版本号>.<过期时间，Unix 秒>.<签名，base64url>，块 id 在地址的下一段、算在签名里。
 * 页面 id、版本号、块 id 本来就出现在页面地址和正文里，不是秘密。
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AppDeps } from '../context';
import { BOX_PATH_PREFIX } from '../../shared/box';

/** 令牌的有效期：12 小时。页面开着超过这么久，没加载过的盒子要点「重新加载」。 */
export const BOX_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

const TOKEN_RE = /^(pg_[0-9a-z]{1,64})\.([1-9]\d{0,8})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;

/** 块 id：b1、b2…… */
const BLOCK_RE = /^b[1-9]\d{0,5}$/;

export interface BoxClaims {
  pageId: string;
  version: number;
  blockId: string;
}

function sign(key: Uint8Array, pageId: string, version: number, blockId: string, exp: number): string {
  return createHmac('sha256', key).update(`ab-box\0${pageId}\0${version}\0${blockId}\0${exp}`).digest('base64url');
}

/** 现在发的令牌什么时候过期（Unix 秒）。 */
export function boxTokenExpiry(now: Date): number {
  return Math.floor((now.getTime() + BOX_TOKEN_TTL_MS) / 1000);
}

/** 给第 version 版的 blockId 这个盒子发一个令牌，exp 时过期（默认按现在算）。 */
export function issueBoxToken(deps: Pick<AppDeps, 'boxKey' | 'now'>, pageId: string, version: number, blockId: string, exp = boxTokenExpiry(deps.now())): string {
  return `${pageId}.${version}.${exp}.${sign(deps.boxKey, pageId, version, blockId, exp)}`;
}

/** 核对地址里的令牌和块 id：格式对、签名对、没过期时返回它绑定的页面、版本和块，否则返回 null。 */
export function verifyBoxToken(deps: Pick<AppDeps, 'boxKey' | 'now'>, token: string, blockId: string): BoxClaims | null {
  const m = TOKEN_RE.exec(token);
  if (!m || !BLOCK_RE.test(blockId)) return null;
  const pageId = m[1]!;
  const version = Number(m[2]);
  const exp = Number(m[3]);
  const given = Buffer.from(m[4]!, 'base64url');
  const expected = Buffer.from(sign(deps.boxKey, pageId, version, blockId, exp), 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (exp * 1000 <= deps.now().getTime()) return null;
  return { pageId, version, blockId };
}

/** 日志里的路径：把 /api/box/ 后面的令牌换成「<令牌>」。 */
export function redactBoxToken(path: string): string {
  return path.startsWith(BOX_PATH_PREFIX) ? `${BOX_PATH_PREFIX}<令牌>${path.slice(BOX_PATH_PREFIX.length).replace(/^[^/]*/, '')}` : path;
}
