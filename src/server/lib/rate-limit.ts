/** 限速工具：固定窗口计数器、限速用的 IP 键、429 错误。 */
import { isIP } from 'node:net';
import { ApiError } from './errors';

/** 进程内的固定窗口计数限流。单进程部署够用，重启后清零。 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** 记一次并返回是否放行；不放行时给出还要等多少秒。 */
  hit(key: string): { ok: true } | { ok: false; retryAfterSec: number } {
    const t = this.now();
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + this.windowMs };
      this.hits.set(key, entry);
    }
    entry.count++;
    if (entry.count > this.limit) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)) };
    }
    if (this.hits.size > 10_000) this.sweep(t);
    return { ok: true };
  }

  /** 只查询不计数。 */
  check(key: string): { ok: true } | { ok: false; retryAfterSec: number } {
    const t = this.now();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t || entry.count < this.limit) return { ok: true };
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)) };
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  private sweep(t: number): void {
    for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }
}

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

/**
 * 比 normalizeIp 更粗的分组：IPv6 按 /48（一个家庭宽带常分到 /56 或 /48，能随意换出很多个 /64），
 * IPv4 和其他情况同 normalizeIp。用来给公开写入口再加一层汇总限速。
 */
export function ipBlock(ip: string): string {
  const key = normalizeIp(ip);
  if (!key.endsWith('::/64')) return key;
  return `${key.split(':').slice(0, 3).join(':')}::/48`;
}

/** 429 rate_limited，带 Retry-After 头。 */
export function rateLimited(message: string, retryAfterSec: number, hintTail: string): ApiError {
  const minutes = Math.max(1, Math.ceil(retryAfterSec / 60));
  return new ApiError(429, 'rate_limited', message, {
    headers: { 'Retry-After': String(retryAfterSec) },
    hint: `请 ${minutes} 分钟后再试；${hintTail}`,
  });
}
