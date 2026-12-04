/**
 * 不带 slug 的 POST /api/v1/pages 用 Idempotency-Key 防重复创建：24 小时内同 key + 同请求体原样重放，
 * 同 key + 不同请求体返回 409。只保存成功的响应；校验失败的请求改好后可以用同一个 key 重试。
 */
import type { AppDeps } from '../context';
import { badRequest, conflict } from '../lib/errors';
import { guideUrl } from '../context';

export const IDEMPOTENCY_TTL_MS = 24 * 3600 * 1000;

interface IdemRow {
  key_id: string;
  idem_key: string;
  request_hash: string;
  status_code: number;
  response: string;
  created_at: string;
}

/** 校验请求头；没带返回 null。 */
export function readIdempotencyKey(deps: AppDeps, header: string | undefined): string | null {
  if (header === undefined) return null;
  const value = header.trim();
  if (value.length < 1 || value.length > 200) {
    throw badRequest('invalid_request', 'Idempotency-Key 长度要在 1–200 个字符之间', {
      field: 'Idempotency-Key',
      hint: '每次新建页面生成一个随机值，例如 uuidgen 的输出；重试同一个请求时沿用同一个值',
      docs: guideUrl(deps, 'idempotency'),
    });
  }
  return value;
}

/** 查找 24 小时内的记录：同请求体返回保存的响应，不同请求体抛 409，没有返回 null。 */
export function findIdempotent(
  deps: AppDeps,
  keyId: string,
  idemKey: string,
  requestHash: string,
): { status: number; body: unknown } | null {
  const row = deps.db.get<IdemRow>('SELECT * FROM idempotency_keys WHERE key_id = ? AND idem_key = ?', keyId, idemKey);
  if (!row) return null;
  if (deps.now().getTime() - new Date(row.created_at).getTime() >= IDEMPOTENCY_TTL_MS) return null;
  if (row.request_hash !== requestHash) {
    throw conflict('idempotency_conflict', '这个 Idempotency-Key 已经用于另一个不同内容的请求', {
      field: 'Idempotency-Key',
      hint: '新的内容换一个新的 Idempotency-Key；要更新已经建好的页面，用 PUT /api/v1/pages/<id> 发布新版本',
      docs: guideUrl(deps, 'idempotency'),
    });
  }
  return { status: row.status_code, body: JSON.parse(row.response) as unknown };
}

/** 保存成功的响应（覆盖过期的旧记录），顺便清理过期记录。在事务里调用。 */
export function saveIdempotent(
  deps: AppDeps,
  keyId: string,
  idemKey: string,
  requestHash: string,
  status: number,
  body: unknown,
): void {
  const now = deps.now();
  deps.db.run('DELETE FROM idempotency_keys WHERE created_at < ?', new Date(now.getTime() - IDEMPOTENCY_TTL_MS).toISOString());
  deps.db.run(
    `INSERT OR REPLACE INTO idempotency_keys (key_id, idem_key, request_hash, status_code, response, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    keyId,
    idemKey,
    requestHash,
    status,
    JSON.stringify(body),
    now.toISOString(),
  );
}
