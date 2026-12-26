/**
 * 自定义视图的令牌：模板的地址（GET /api/box/<令牌>/view）只认它，不读 cookie、不看会话。写法和有效期同盒子令牌（token.ts），
 * 绑定工作台 id、模板的版本和过期时间，用同一把进程内随机密钥（AppDeps.boxKey）签名，签名的内容以 ab-dash 开头（盒子令牌是 ab-box）：
 * 两种令牌谁也不能当成对方用。模板里没有快照数据（数据由页面用消息发进去），令牌漏了也只拿得到模板的源码。
 *
 * 格式：<工作台 id>.<版本号>.<过期时间，Unix 秒>.<签名，base64url>
 */
import { createHmac } from 'node:crypto';
import type { AppDeps } from '../context';
import { safeEqual } from '../lib/ids';
import { boxTokenExpiry } from './token';

const TOKEN_RE = /^(db_[0-9a-z]{1,64})\.([1-9]\d{0,8})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;

export interface DashboardClaims {
  dashboardId: string;
  version: number;
}

function sign(key: Uint8Array, dashboardId: string, version: number, exp: number): string {
  return createHmac('sha256', key).update(`ab-dash\0${dashboardId}\0${version}\0${exp}`).digest('base64url');
}

/** 给第 version 版模板发一个令牌，至少 12 小时后过期。过期时间取整点：页面每 20 秒取一次数，一小时内拿到的是同一个地址，不算有变化。 */
export function issueDashboardToken(deps: Pick<AppDeps, 'boxKey' | 'now'>, dashboardId: string, version: number): string {
  const exp = Math.ceil(boxTokenExpiry(deps.now()) / 3600) * 3600;
  return `${dashboardId}.${version}.${exp}.${sign(deps.boxKey, dashboardId, version, exp)}`;
}

/** 核对地址里的令牌：格式对、签名对、没过期时返回它绑定的工作台和版本，否则返回 null。 */
export function verifyDashboardToken(deps: Pick<AppDeps, 'boxKey' | 'now'>, token: string): DashboardClaims | null {
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const dashboardId = m[1]!;
  const version = Number(m[2]);
  const exp = Number(m[3]);
  if (!safeEqual(m[4]!, sign(deps.boxKey, dashboardId, version, exp))) return null;
  if (exp * 1000 <= deps.now().getTime()) return null;
  return { dashboardId, version };
}
