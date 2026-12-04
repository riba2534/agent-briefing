import { normalizeIp, RateLimiter } from '../lib/rate-limit';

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
