import type { Context } from 'hono';
import { z } from 'zod';
import { guideUrl, type AppDeps } from '../context';
import { ApiError, badRequest } from './errors';

/** z.object 的第二个参数：请求体不是 JSON 对象时的错误信息。 */
export const bodyObject = { error: '请求体必须是 JSON 对象' };

/** 字符串字段，限制最大长度（错误信息带字段名）。 */
export const textField = (field: string, max: number) =>
  z.string({ error: `${field} 必须是字符串` }).max(max, `${field} 最多 ${max} 个字符`);

/** 非空字符串字段。 */
export const requiredField = (field: string, max: number) => textField(field, max).min(1, `${field} 不能为空`);

/**
 * 读取并校验 JSON 请求体。解析失败返回 400 invalid_json；校验失败返回 400 invalid_request，
 * errors 里逐条列出字段（field 用点号路径，例如 answers.storage.selected）。
 */
export async function readJson<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  let body: unknown;
  try {
    const text = await c.req.text();
    body = text.length ? JSON.parse(text) : {};
  } catch {
    throw badRequest('invalid_json', '请求体不是合法的 JSON');
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    const errors = result.error.issues.map((issue) => ({
      code: 'invalid_request',
      message: issue.message,
      field: issue.path.map(String).join('.') || undefined,
    }));
    throw new ApiError(400, 'invalid_request', errors[0]?.message ?? '请求参数不合法', {
      field: errors[0]?.field,
      errors,
    });
  }
  return result.data;
}

/** 查询参数里的布尔值：true/1/yes 为真，false/0/no 或不传为假。 */
export function boolParam(deps: AppDeps, name: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  const v = value.toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  throw badRequest('invalid_request', `${name} 只能是 true 或 false`, {
    field: name,
    hint: `写成 ${name}=true 或 ${name}=false`,
    docs: guideUrl(deps, 'api'),
  });
}
