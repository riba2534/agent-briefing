import { normalizeIp, rateLimited, RateLimiter } from '../lib/rate-limit';
import type { InviteGuessGuard } from './invite-codes';

/** 猜码：同一 IP 在这个窗口内拿出无效邀请码的次数上限。 */
export const INVITE_GUESS_WINDOW_MS = 15 * 60 * 1000;
export const INVITE_GUESS_MAX_FAILS = 10;
/** 注册：同一 IP 每小时最多发起的注册请求数（不论成败）。 */
export const REGISTER_WINDOW_MS = 60 * 60 * 1000;
export const REGISTER_MAX_PER_IP = 10;

/**
 * 邀请码与注册的限速，IP 一律先经过 normalizeIp。
 * - 猜码：GET /invites/:code 和 POST /register 拿出的码不是有效邀请（格式不对、不存在、已用完、已过期、已吊销）都记一次；
 *   到上限后这两个接口对该 IP 一律 429，即使这次的码是对的。查码通过 guard(ip) 交给 findActiveInvite（accounts/invite-codes.ts）。
 * - 注册次数：POST /register 一进来就记一次（enterRegister，同时检查猜码是否已到上限）。
 * 用户名被占用、密码不合格之类的错误不算猜码失败。
 */
export class RegisterLimiter {
  private readonly guesses: RateLimiter;
  private readonly registers: RateLimiter;

  constructor(now: () => number) {
    this.guesses = new RateLimiter(INVITE_GUESS_MAX_FAILS, INVITE_GUESS_WINDOW_MS, now);
    this.registers = new RateLimiter(REGISTER_MAX_PER_IP, REGISTER_WINDOW_MS, now);
  }

  /** POST /register 一进来就调用（在解析请求体之前）：记一次注册；超过每小时上限或猜码已到上限时抛 429。 */
  enterRegister(rawIp: string): void {
    const ip = normalizeIp(rawIp);
    const hit = this.registers.hit(ip);
    if (!hit.ok) {
      throw rateLimited('注册请求过于频繁，请稍后再试', hit.retryAfterSec, `同一网络每小时最多注册 ${REGISTER_MAX_PER_IP} 次`);
    }
    this.checkGuesses(ip);
  }

  /** 这个 IP 的猜码限速：check() 在拿错码的次数到上限时抛 429，fail() 记一次拿错码。 */
  guard(rawIp: string): InviteGuessGuard {
    const ip = normalizeIp(rawIp);
    return {
      check: () => this.checkGuesses(ip),
      fail: () => void this.guesses.hit(ip),
    };
  }

  private checkGuesses(ip: string): void {
    const check = this.guesses.check(ip);
    if (!check.ok) {
      throw rateLimited('邀请码错误次数过多，请稍后再试', check.retryAfterSec, '请核对邀请码，或向管理员索取新的邀请码');
    }
  }
}
