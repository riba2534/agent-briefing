/**
 * 邀请码的核心函数（leader 写的契约，签名不要改）：生成、新建、状态；以及注册时扣次数。
 * 列表、吊销、删除要拼 DTO，放在 accounts/users.ts（避免和 dto.ts 互相引用）。
 */
import type { AppDeps } from '../context';
import type { InviteRow } from '../auth/rows';
import { randomBytes } from 'node:crypto';
import { newId, randomToken, sha256Hex } from '../lib/ids';
import { INVITE_CODE_ALPHABET, INVITE_CODE_LENGTH } from '../../shared/invite-code';
import type { InviteStatusDTO } from '../../shared/web-api';

/** 「长期有效」在 expires_at 里的写法（这一列是 NOT NULL）。DTO 里转成 null。 */
export const NEVER_EXPIRES = '9999-12-31T23:59:59.999Z';

const DAY_MS = 24 * 3600 * 1000;

/** 生成一个规范化形式的邀请码（拒绝采样，没有取模偏差）。 */
export function generateInviteCode(): string {
  const alphabet = INVITE_CODE_ALPHABET;
  const max = 256 - (256 % alphabet.length);
  let out = '';
  while (out.length < INVITE_CODE_LENGTH) {
    for (const b of randomBytes(INVITE_CODE_LENGTH * 2)) {
      if (b < max) out += alphabet[b % alphabet.length];
      if (out.length === INVITE_CODE_LENGTH) break;
    }
  }
  return out;
}

/** 有效期天数 → expires_at；null 表示长期。 */
export function expiresAtFor(now: Date, expiresInDays: number | null): string {
  return expiresInDays === null ? NEVER_EXPIRES : new Date(now.getTime() + expiresInDays * DAY_MS).toISOString();
}

/** expires_at → DTO 里的 expiresAt（长期为 null）。 */
export function expiresAtDTO(expiresAt: string): string | null {
  return expiresAt === NEVER_EXPIRES ? null : expiresAt;
}

/** 状态：已吊销 > 已用完 > 已过期 > 有效。旧邀请链接用过后 used_at 非空，按已用完算。 */
export function inviteStatus(
  row: Pick<InviteRow, 'used_at' | 'revoked_at' | 'expires_at' | 'max_uses' | 'use_count'>,
  now: Date,
): InviteStatusDTO {
  if (row.revoked_at) return 'revoked';
  if (row.used_at || row.use_count >= row.max_uses) return 'exhausted';
  if (row.expires_at <= now.toISOString()) return 'expired';
  return 'active';
}

export interface CreateInviteCodeInput {
  note: string;
  maxUses: number;
  /** null 表示长期。 */
  expiresInDays: number | null;
}

/**
 * 新建邀请码。调用方负责先校验 note / maxUses / expiresInDays（shared/invite-code.ts 的 check*）。
 * token_hash 这一列是 NOT NULL UNIQUE：填一个随机令牌的哈希，邀请码本身只按 code 查，
 * 上一版程序（只认 /invite/<token>）回滚后也用不了新邀请码。
 * 邀请码撞上已有的（概率可以忽略）时重新生成。可以在外层事务里调用。
 */
export function createInviteCode(deps: AppDeps, createdById: string, input: CreateInviteCodeInput): InviteRow {
  const now = deps.now();
  for (let attempt = 0; ; attempt++) {
    const code = generateInviteCode();
    if (attempt < 5 && deps.db.get('SELECT 1 FROM invites WHERE code = ?', code)) continue;
    const row: InviteRow = {
      id: newId('iv'),
      token_hash: sha256Hex(`code:${randomToken()}`),
      created_by: createdById,
      note: input.note,
      created_at: now.toISOString(),
      expires_at: expiresAtFor(now, input.expiresInDays),
      used_at: null,
      used_by: null,
      revoked_at: null,
      code,
      max_uses: input.maxUses,
      use_count: 0,
    };
    deps.db.run(
      `INSERT INTO invites (id, token_hash, created_by, note, created_at, expires_at, used_at, used_by, revoked_at, code, max_uses, use_count)
       VALUES (:id, :token_hash, :created_by, :note, :created_at, :expires_at, :used_at, :used_by, :revoked_at, :code, :max_uses, :use_count)`,
      { ...row },
    );
    return row;
  }
}

/* ---------------- 子项 S1：注册时扣次数 ---------------- */

/**
 * 注册时扣一次邀请次数，必须在建用户的同一个事务里调用。带条件的 UPDATE 保证并发注册不会超用；
 * 最后一次用掉时同时写 used_at / used_by（上一版程序只认 used_at）。返回是否扣成功，失败时调用方整体回滚。
 * SET 里的 use_count 取的是更新前的值。
 */
export function consumeInvite(deps: AppDeps, inviteId: string, userId: string): boolean {
  const now = deps.now().toISOString();
  const r = deps.db.run(
    `UPDATE invites SET
       use_count = use_count + 1,
       used_at = CASE WHEN use_count + 1 >= max_uses THEN ? ELSE NULL END,
       used_by = CASE WHEN use_count + 1 >= max_uses THEN ? ELSE NULL END
     WHERE id = ? AND revoked_at IS NULL AND used_at IS NULL AND use_count < max_uses AND expires_at > ?`,
    now,
    userId,
    inviteId,
    now,
  );
  return r.changes === 1;
}
