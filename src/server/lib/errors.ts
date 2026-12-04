import type { ApiErrorBody, ApiErrorItem } from '../../shared/api-error';

/**
 * 业务代码里抛出 ApiError，由 app.ts 的 onError 统一转成 §3.4 的错误格式：
 * {"error": {code, message, line?, field?, hint?, docs?}, "errors": [...]}
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly item: ApiErrorItem;
  readonly errors: ApiErrorItem[];
  readonly headers: Record<string, string>;
  /** 额外放进响应体顶层的字段，例如 next。 */
  readonly extra: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    opts: Omit<ApiErrorItem, 'code' | 'message'> & {
      errors?: ApiErrorItem[];
      headers?: Record<string, string>;
      extra?: Record<string, unknown>;
    } = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    const { errors, headers, extra, ...rest } = opts;
    this.item = { code, message, ...rest };
    this.errors = errors ?? [this.item];
    this.headers = headers ?? {};
    this.extra = extra ?? {};
  }

  toBody(): ApiErrorBody {
    return { error: this.item, errors: this.errors, ...this.extra };
  }
}

export const notFound = (code: string, message: string, opts: ConstructorParameters<typeof ApiError>[3] = {}) =>
  new ApiError(404, code, message, opts);
export const badRequest = (code: string, message: string, opts: ConstructorParameters<typeof ApiError>[3] = {}) =>
  new ApiError(400, code, message, opts);
export const conflict = (code: string, message: string, opts: ConstructorParameters<typeof ApiError>[3] = {}) =>
  new ApiError(409, code, message, opts);
export const forbidden = (code: string, message: string, opts: ConstructorParameters<typeof ApiError>[3] = {}) =>
  new ApiError(403, code, message, opts);
export const unauthorized = (code: string, message: string, opts: ConstructorParameters<typeof ApiError>[3] = {}) =>
  new ApiError(401, code, message, opts);
