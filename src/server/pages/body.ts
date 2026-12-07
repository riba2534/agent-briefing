/**
 * 读取 Agent 发布页面的请求体：Markdown 原文或 JSON 信封，支持 gzip，限制 1 MiB。
 */
import { gunzipSync } from 'node:zlib';
import type { Context } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { ApiError, badRequest } from '../lib/errors';
import { sha256Hex } from '../lib/ids';
import { MAX_SOURCE_BYTES } from '../../shared/briefing/types';
import { oversizeImageNote } from '../../shared/briefing/images';
import { guideUrl } from '../context';

/** JSON 信封里 Markdown 要转义，传输上限放宽到两倍；正文本身仍按 1 MiB 检查。 */
const JSON_BODY_MAX = 2 * MAX_SOURCE_BYTES;
/**
 * 不压缩的 Markdown 超过 1 MiB 时最多读到这里，用来在错误里说明内联图片占了多少、最大的一张在哪一行。
 * 更大的请求不读，直接报错（不带图片统计）。
 */
const OVERSIZE_SCAN_MAX = 4 * MAX_SOURCE_BYTES;
const MARKDOWN_TYPES = new Set(['text/markdown', 'text/x-markdown', 'text/plain']);

export interface PublishInput {
  /** Markdown 原文（已去掉 BOM，换行统一成 \n）。 */
  source: string;
  /** JSON 信封里的 path / slug；没写为 undefined。 */
  pathOverride: string | undefined;
  slugOverride: string | undefined;
  /** 请求体的哈希，用于 Idempotency-Key 判断「是不是同一个请求」。 */
  requestHash: string;
}

const envelopeSchema = z.object({
  markdown: z.string({ error: 'markdown 必须是字符串' }),
  path: z.string().nullable().optional(),
  slug: z.string().nullable().optional(),
});

/** text：已经读到的原文，用来统计内联图片（有图片时错误指向最大的一张）。 */
function tooLarge(deps: AppDeps, bytes?: number, text?: string): ApiError {
  const size = bytes === undefined ? '' : `（${bytes} 字节）`;
  const images = text ? oversizeImageNote(text) : null;
  if (images) {
    return new ApiError(413, 'too_large', `内容超过 1 MiB 上限${size}；${images.text}`, {
      line: images.line,
      hint: images.hint,
      docs: guideUrl(deps, 'images'),
    });
  }
  return new ApiError(413, 'too_large', `内容超过 1 MiB 上限${size}`, {
    hint: '拆成多个页面，或把长日志、长输出换成链接，只保留关键片段；有内联图片时先压缩（WebP 或 JPEG，质量 80，宽 1600 像素以内）或换成链接',
    docs: guideUrl(deps, 'limits'),
  });
}

function unsupported(deps: AppDeps, message: string): ApiError {
  return new ApiError(415, 'unsupported_media_type', message, {
    hint:
      '上传 Markdown 文件：-H "Content-Type: text/markdown" --data-binary @plan.md；' +
      '或者发 JSON：-H "Content-Type: application/json"，请求体 {"markdown": "...", "path": "/目录", "slug": "..."}',
    docs: guideUrl(deps, 'publish'),
  });
}

/** 请求的 Content-Type（去掉参数、小写）；没带为空串。 */
export function requestContentType(c: Context<AppEnv>): string {
  return (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
}

/** 请求的 Content-Encoding（小写）；没带为空串。 */
export function requestEncoding(c: Context<AppEnv>): string {
  return (c.req.header('content-encoding') ?? '').trim().toLowerCase();
}

/** 按 UTF-8 严格解码；不是合法的 UTF-8 时为 null。 */
export function decodeUtf8(raw: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return null;
  }
}

/** 按流读取请求体，超过 cap 字节立即停止。 */
export async function readCapped(req: Request, cap: number, onTooLarge: () => ApiError): Promise<Buffer> {
  const declared = Number(req.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > cap) throw onTooLarge();
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw onTooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function readPublishInput(deps: AppDeps, c: Context<AppEnv>): Promise<PublishInput> {
  const contentType = requestContentType(c);
  let kind: 'markdown' | 'json';
  if (MARKDOWN_TYPES.has(contentType)) kind = 'markdown';
  else if (contentType === 'application/json') kind = 'json';
  else {
    throw unsupported(
      deps,
      contentType ? `不支持的 Content-Type：${contentType}` : '缺少 Content-Type（curl 不加 -H 时默认是表单格式）',
    );
  }

  const encoding = requestEncoding(c);
  if (encoding && encoding !== 'identity' && encoding !== 'gzip' && encoding !== 'x-gzip') {
    throw unsupported(deps, `不支持的 Content-Encoding：${encoding}（只支持 gzip）`);
  }
  const gzipped = encoding === 'gzip' || encoding === 'x-gzip';
  const cap = kind === 'json' ? JSON_BODY_MAX : MAX_SOURCE_BYTES;

  // 不压缩的 Markdown：超过上限时多读一些（最多 4 MiB），报错时能说清内联图片占了多少
  const scan = kind === 'markdown' && !gzipped;
  let raw = await readCapped(c.req.raw, gzipped ? cap + 64 * 1024 : scan ? OVERSIZE_SCAN_MAX : cap, () => tooLarge(deps));
  if (scan && raw.length > cap) throw tooLarge(deps, raw.length, new TextDecoder().decode(raw));
  if (gzipped) {
    try {
      raw = gunzipSync(raw, { maxOutputLength: cap + 1 });
    } catch (err) {
      if (err instanceof RangeError || (err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge(deps);
      throw badRequest('invalid_request', '请求体声明了 gzip，但解压失败', {
        hint: '确认请求体是 gzip 压缩后的原始字节，例如 gzip -c plan.md | curl --data-binary @- -H "Content-Encoding: gzip" ...',
        docs: guideUrl(deps, 'limits'),
      });
    }
    if (raw.length > cap) throw tooLarge(deps, raw.length);
  }

  const text = decodeUtf8(raw);
  if (text === null) {
    throw badRequest('invalid_request', '请求体不是合法的 UTF-8 文本', {
      hint: '把文件存成 UTF-8 编码后再上传',
      docs: guideUrl(deps, 'publish'),
    });
  }
  const requestHash = sha256Hex(`${kind}\n${text}`);

  let source: string;
  let pathOverride: string | undefined;
  let slugOverride: string | undefined;
  if (kind === 'json') {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw badRequest('invalid_json', '请求体不是合法的 JSON', {
        hint: 'JSON 写法：{"markdown": "---\\ntitle: ...\\n---\\n..."}；直接传 Markdown 文件更省事：-H "Content-Type: text/markdown" --data-binary @plan.md',
        docs: guideUrl(deps, 'publish'),
      });
    }
    const parsed = envelopeSchema.safeParse(data);
    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => ({
        code: 'invalid_request',
        message: issue.message,
        field: issue.path.map(String).join('.') || undefined,
        docs: guideUrl(deps, 'publish'),
      }));
      throw new ApiError(400, 'invalid_request', errors[0]?.message ?? 'JSON 请求体不合法', {
        field: errors[0]?.field,
        hint: 'JSON 请求体写成 {"markdown": "...", "path": "/目录", "slug": "..."}，markdown 必填',
        docs: guideUrl(deps, 'publish'),
        errors,
      });
    }
    source = parsed.data.markdown;
    pathOverride = parsed.data.path?.trim() ? parsed.data.path : undefined;
    slugOverride = parsed.data.slug?.trim() ? parsed.data.slug.trim() : undefined;
    const bytes = Buffer.byteLength(source, 'utf8');
    if (bytes > MAX_SOURCE_BYTES) throw tooLarge(deps, bytes, source);
  } else {
    source = text;
  }

  source = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!source.trim()) {
    throw badRequest('invalid_request', '请求体是空的', {
      hint: '用 --data-binary @plan.md 上传文件（不要用 -d，它会去掉换行）',
      docs: guideUrl(deps, 'publish'),
    });
  }
  return { source, pathOverride, slugOverride, requestHash };
}
