/**
 * 网页接口的请求封装：自动带 CSRF 头、JSON 序列化、统一的错误对象。
 * 页面组件只通过 api() 调用 /api/web/*，不直接 fetch。
 */
import type { ApiErrorBody } from '../shared/api-error';
import { isNetworkError, reportNetworkFailure, reportNetworkSuccess } from './ui/network';

let csrfToken: string | null = null;

/** SessionProvider 在拿到会话后调用。 */
export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: ApiErrorBody | null;
  /** 429 时响应头 Retry-After 的秒数；没有为 null。 */
  readonly retryAfterSec: number | null;
  constructor(status: number, body: ApiErrorBody | null, fallback: string, retryAfterSec: number | null = null) {
    super(body?.error?.message ?? fallback);
    this.status = status;
    this.code = body?.error?.code ?? 'http_error';
    this.body = body;
    this.retryAfterSec = retryAfterSec;
  }
}

/** 未登录（401）时的回调，由 SessionProvider 注册，用来清会话并跳到登录页。 */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

export interface ApiOptions {
  /** 页面关闭时仍要发出的请求（例如离开页面前保存草稿）用 keepalive。请求体要小于 64 KiB。 */
  keepalive?: boolean;
}

export async function api<T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  options: ApiOptions = {},
): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    if (csrfToken) headers['x-csrf-token'] = csrfToken;
  }
  let res: Response;
  let text: string;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      keepalive: options.keepalive,
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    // 响应体读完才算连上了：读到一半断网（text() 抛 TypeError）和没连上一样记为离线，
    // 否则「在线 + 网络错误」会让 LoadError 立刻自动重试
    text = await res.text();
  } catch (err) {
    // 网络层失败（离线、连不上服务器）：记为离线，恢复后各页面自动重试
    reportNetworkFailure();
    throw err;
  }
  reportNetworkSuccess();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const retry = Number(res.headers.get('retry-after'));
    const err = new ApiRequestError(
      res.status,
      json as ApiErrorBody | null,
      `请求失败（HTTP ${res.status}）`,
      Number.isFinite(retry) && retry > 0 ? retry : null,
    );
    if (res.status === 401 && err.code === 'not_logged_in' && onUnauthorized) onUnauthorized();
    throw err;
  }
  return json as T;
}

/** 网络层失败（没连上服务器）是怎么回事：浏览器明确报告离线时说没联网，否则说连不上服务器。 */
export function networkProblemText(browserOnline: boolean | undefined = typeof navigator === 'undefined' ? undefined : navigator.onLine): string {
  return browserOnline === false ? '设备没有联网' : '连不上服务器，可能是网络断了';
}

/** 把任意错误转成给人看的一句话。 */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (isNetworkError(err)) return `${networkProblemText()}，联网后再试一次`;
  if (err instanceof Error) return err.message;
  return '出错了，请重试';
}

export function errorStatus(err: unknown): number | null {
  return err instanceof ApiRequestError ? err.status : null;
}

export function errorCode(err: unknown): string | null {
  return err instanceof ApiRequestError ? err.code : null;
}

/** 接口错误里 field 指向的字段名（没有就是 null）。 */
export function errorField(err: unknown): string | null {
  return err instanceof ApiRequestError ? (err.body?.error?.field ?? null) : null;
}
