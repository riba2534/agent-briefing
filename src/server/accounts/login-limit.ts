import { isIP } from 'node:net';
import { ApiError } from '../lib/errors';
import { RateLimiter } from '../lib/rate-limit';

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** 同一「用户名小写 + IP」窗口内最多失败次数。 */
export const LOGIN_MAX_FAILS_PER_USER_IP = 5;
/** 同一 IP 窗口内最多失败次数。 */
export const LOGIN_MAX_FAILS_PER_IP = 20;
/** 同一 IP 同时在校验密码的请求数上限，防止并发请求绕过按 IP 的失败计数。 */
export const LOGIN_MAX_INFLIGHT_PER_IP = 4;
/** 改密码：同一用户窗口内旧密码最多错几次。 */
export const PASSWORD_CHANGE_MAX_FAILS = 5;

type Gate = { ok: false; retryAfterSec: number } | { ok: true; finish: (success: boolean) => void };

/** 把 IPv6 地址展开成 8 段数字；不是 IPv6 时返回 null。支持 :: 压缩和末尾内嵌 IPv4。 */
function ipv6Groups(ip: string): number[] | null {
  const addr = ip.split('%')[0]!;
  if (isIP(addr) !== 6) return null;
  const parse = (part: string): number[] =>
    part === ''
      ? []
      : part.split(':').flatMap((g) => {
          if (!g.includes('.')) return [parseInt(g, 16)];
          const [a, b, c, d] = g.split('.').map(Number) as [number, number, number, number];
          return [(a << 8) | b, (c << 8) | d];
        });
  const [head, tail] = addr.split('::') as [string, string | undefined];
  const h = parse(head);
  if (tail === undefined) return h;
  const t = parse(tail);
  return [...h, ...new Array<number>(8 - h.length - t.length).fill(0), ...t];
}

/**
 * 限速用的 IP 键：IPv4 用完整地址；IPv4 映射的 IPv6（::ffff:1.2.3.4）还原成 IPv4；
 * 其余 IPv6 按 /64 前缀归一（同一用户通常能在自己的 /64 里随意换地址）。无法识别的原样返回。
 */
export function normalizeIp(ip: string): string {
  if (isIP(ip) === 4) return ip;
  const g = ipv6Groups(ip);
  if (!g) return ip;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return [g[6]! >> 8, g[6]! & 0xff, g[7]! >> 8, g[7]! & 0xff].join('.');
  }
  return `${g
    .slice(0, 4)
    .map((x) => x.toString(16))
    .join(':')}::/64`;
}

/** 429 rate_limited，带 Retry-After 头。 */
export function rateLimited(message: string, retryAfterSec: number, hintTail: string): ApiError {
  const minutes = Math.max(1, Math.ceil(retryAfterSec / 60));
  return new ApiError(429, 'rate_limited', message, {
    headers: { 'Retry-After': String(retryAfterSec) },
    hint: `请 ${minutes} 分钟后再试；${hintTail}`,
  });
}

/**
 * 登录限速。IP 一律先经过 normalizeIp。
 * - 用户名 + IP：请求进来先记一次（并发请求也会被计入），登录成功后清零，等价于「连续失败 5 次」。
 * - IP：只统计失败；为了不被并发请求绕过，同一 IP 同时校验密码的请求数也有上限。
 * 必须在校验密码之前调用 begin()，校验结束后调用返回的 finish()。
 */
export class LoginLimiter {
  private readonly byUserIp: RateLimiter;
  private readonly byIp: RateLimiter;
  private readonly inflight = new Map<string, number>();

  constructor(now: () => number) {
    this.byUserIp = new RateLimiter(LOGIN_MAX_FAILS_PER_USER_IP, LOGIN_WINDOW_MS, now);
    this.byIp = new RateLimiter(LOGIN_MAX_FAILS_PER_IP, LOGIN_WINDOW_MS, now);
  }

  /**
   * 不放行时返回 { ok: false, retryAfterSec }；放行时返回 finish(success)，
   * 校验完密码后必须调用一次（成功清掉用户名 + IP 的计数，失败记入 IP 计数）。
   */
  begin(usernameLower: string, rawIp: string): Gate {
    const ip = normalizeIp(rawIp);
    const ipCheck = this.byIp.check(ip);
    if (!ipCheck.ok) return ipCheck;
    const running = this.inflight.get(ip) ?? 0;
    if (running >= LOGIN_MAX_INFLIGHT_PER_IP) return { ok: false, retryAfterSec: 1 };
    const userKey = `${ip}\n${usernameLower}`;
    const userHit = this.byUserIp.hit(userKey);
    if (!userHit.ok) return userHit;

    this.inflight.set(ip, running + 1);
    let done = false;
    const finish = (success: boolean) => {
      if (done) return;
      done = true;
      const left = (this.inflight.get(ip) ?? 1) - 1;
      if (left > 0) this.inflight.set(ip, left);
      else this.inflight.delete(ip);
      if (success) this.byUserIp.reset(userKey);
      else this.byIp.hit(ip);
    };
    return { ok: true, finish };
  }
}

/**
 * 改密码时旧密码的校验限速：按用户计，15 分钟内错 5 次后拒绝，改成功后清零。
 * 和登录一样先记一次再校验，并发请求也绕不过去。
 */
export class PasswordChangeLimiter {
  private readonly byUser: RateLimiter;

  constructor(now: () => number) {
    this.byUser = new RateLimiter(PASSWORD_CHANGE_MAX_FAILS, LOGIN_WINDOW_MS, now);
  }

  begin(userId: string): Gate {
    const hit = this.byUser.hit(userId);
    if (!hit.ok) return hit;
    return {
      ok: true,
      finish: (success) => {
        if (success) this.byUser.reset(userId);
      },
    };
  }
}
