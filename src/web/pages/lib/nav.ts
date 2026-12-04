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

function toSeconds(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null;
}

/**
 * 429 时还要等多少秒：优先用响应头 Retry-After，再看响应体顶层的 retryAfter / retry_after，
 * 最后从 hint 和 message 里找「n 秒」「n 分钟」。都没有返回 null。
 */
export function retryAfterSeconds(err: unknown): number | null {
  if (!(err instanceof ApiRequestError) || err.status !== 429) return null;
  if (err.retryAfterSec) return Math.ceil(err.retryAfterSec);
  const body = err.body;
  if (body) {
    for (const key of ['retryAfter', 'retry_after', 'retryAfterSec']) {
      const s = toSeconds(body[key]);
      if (s) return s;
    }
  }
  const texts = [body?.error?.hint, body?.error?.message, err.message];
  for (const t of texts) {
    if (typeof t !== 'string') continue;
    const sec = /(\d+)\s*秒/.exec(t);
    if (sec) return toSeconds(sec[1]);
    const min = /(\d+)\s*分钟/.exec(t);
    if (min) {
      const m = toSeconds(min[1]);
      if (m) return m * 60;
    }
  }
  return null;
}

/** 接口错误里 field 指向的字段名（没有就是 null）。 */
export function errorField(err: unknown): string | null {
  if (err instanceof ApiRequestError) return err.body?.error?.field ?? null;
  return null;
}

export function errorCode(err: unknown): string | null {
  return err instanceof ApiRequestError ? err.code : null;
}

export function errorStatus(err: unknown): number | null {
  return err instanceof ApiRequestError ? err.status : null;
}
