import { ApiRequestError } from '../../api';

// 控制字符和反斜杠：浏览器解析 URL 时会去掉制表符和换行、把 \ 当成 /，都可能把站内路径变成 //其他站点。
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\\\u0000-\u001f\u007f]/;

/**
 * 登录后要跳去的地址（?next=）：只接受站内路径——以 / 开头、不以 // 开头、不含反斜杠和控制字符；
 * 指回登录页的也不要，其他一律回到首页。
 */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  if (UNSAFE_CHARS.test(raw)) return '/';
  if (/^\/login(?:[/?#]|$)/.test(raw)) return '/';
  return raw;
}

/**
 * 429 时还要等多少秒：优先用响应头 Retry-After，没有时从 hint 和 message 里找「n 秒」「n 分钟」。
 * 都没有返回 null。
 */
export function retryAfterSeconds(err: unknown): number | null {
  if (!(err instanceof ApiRequestError) || err.status !== 429) return null;
  if (err.retryAfterSec) return Math.ceil(err.retryAfterSec);
  for (const t of [err.body?.error?.hint, err.body?.error?.message, err.message]) {
    if (typeof t !== 'string') continue;
    const sec = /(\d+)\s*秒/.exec(t);
    if (sec) return Number(sec[1]) || null;
    const min = Number(/(\d+)\s*分钟/.exec(t)?.[1]);
    if (min) return min * 60;
  }
  return null;
}

/** 限速时还要等多久：不到一分钟按秒，否则按分钟（向上取整）。 */
export function waitText(sec: number): string {
  const s = Math.max(1, Math.ceil(sec));
  return s < 60 ? `${s} 秒` : `${Math.ceil(s / 60)} 分钟`;
}
