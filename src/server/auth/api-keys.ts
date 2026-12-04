import type { MiddlewareHandler } from 'hono';
import type { AppDeps, AppEnv } from '../context';
import { guideUrl } from '../context';
import { forbidden, unauthorized } from '../lib/errors';
import { newId, randomBase32, randomBase62, safeEqual, sha256Hex } from '../lib/ids';
import type { ApiKeyRow } from './rows';

/** abk_<8 位公开 id>_<43 位 base62 随机串（约 256 bit）> */
export const API_KEY_RE = /^abk_([0-9a-z]{8})_([0-9A-Za-z]{43})$/;
export const MAX_ACTIVE_KEYS_PER_SPACE = 20;
const TOUCH_INTERVAL_MS = 60 * 1000;

/** 生成新 key 并入库。返回行和完整 key（完整 key 只在这里出现一次，不落库）。 */
export function createApiKey(
  deps: AppDeps,
  input: { spaceId: string; name: string; createdBy: string },
): { row: ApiKeyRow; secret: string } {
  for (let attempt = 0; attempt < 5; attempt++) {
    const publicId = randomBase32(8);
    if (deps.db.get('SELECT 1 FROM api_keys WHERE public_id = ?', publicId)) continue;
    const secret = `abk_${publicId}_${randomBase62(43)}`;
    const row: ApiKeyRow = {
      id: newId('ak'),
      space_id: input.spaceId,
      name: input.name,
      public_id: publicId,
      secret_hash: sha256Hex(secret),
      created_by: input.createdBy,
      created_at: deps.now().toISOString(),
      last_used_at: null,
      revoked_at: null,
    };
    deps.db.run(
      `INSERT INTO api_keys (id, space_id, name, public_id, secret_hash, created_by, created_at, last_used_at, revoked_at)
       VALUES (:id, :space_id, :name, :public_id, :secret_hash, :created_by, :created_at, :last_used_at, :revoked_at)`,
      { ...row },
    );
    return { row, secret };
  }
  throw new Error('生成 API key 失败：公开 id 连续冲突');
}

/** key 的显示前缀，例如 abk_7hq2k9mx…（不含秘密部分）。 */
export function keyPrefix(row: Pick<ApiKeyRow, 'public_id'>): string {
  return `abk_${row.public_id}`;
}

/**
 * Agent API 鉴权：只认 Authorization: Bearer abk_...，不读 cookie。
 * 成功后设置 c.var.apiKey，并（最多每分钟一次）更新 last_used_at。
 */
export function requireApiKey(deps: AppDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.header('sec-fetch-site') === 'cross-site') {
      throw forbidden('cross_site_denied', 'Agent API 不接受跨站浏览器请求');
    }
    const auth = c.req.header('authorization') ?? '';
    const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (!m) {
      throw unauthorized('missing_key', '缺少 API key', {
        hint: '加请求头 Authorization: Bearer <你的 key>；key 在网站的「空间设置 · API key」里创建',
        docs: guideUrl(deps, 'auth'),
      });
    }
    const presented = m[1]!;
    const parsed = API_KEY_RE.exec(presented);
    // 空间所有者被停用时，他的 key 一并失效（和网页登录一致）
    const row = parsed
      ? deps.db.get<ApiKeyRow>(
          `SELECT k.* FROM api_keys k JOIN spaces s ON s.id = k.space_id JOIN users u ON u.id = s.owner_id
           WHERE k.public_id = ? AND u.disabled_at IS NULL`,
          parsed[1]!,
        )
      : undefined;
    if (!row || !safeEqual(sha256Hex(presented), row.secret_hash)) {
      throw unauthorized('invalid_key', 'API key 无效', {
        hint: '检查 key 是否完整复制（以 abk_ 开头）；找不到原 key 就在网站上新建一个',
        docs: guideUrl(deps, 'auth'),
      });
    }
    if (row.revoked_at) {
      throw unauthorized('key_revoked', '这个 API key 已被吊销', {
        hint: '请用户在网站的「空间设置 · API key」里新建一个 key 交给你',
        docs: guideUrl(deps, 'auth'),
      });
    }
    const now = deps.now();
    if (!row.last_used_at || now.getTime() - new Date(row.last_used_at).getTime() > TOUCH_INTERVAL_MS) {
      deps.db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now.toISOString(), row.id);
    }
    c.set('apiKey', { id: row.id, name: row.name, publicId: row.public_id, spaceId: row.space_id });
    return next();
  };
}
