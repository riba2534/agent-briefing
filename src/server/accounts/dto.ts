/** 数据库行 → 网页接口 DTO（src/shared/web-api.ts）。 */
import { keyPrefix } from '../auth/api-keys';
import type { ApiKeyRow, InviteRow, UserRow } from '../auth/rows';
import type { ApiKeyDTO, InviteDTO, UserDTO } from '../../shared/web-api';
import { formatInviteCode } from '../../shared/invite-code';
import { expiresAtDTO, inviteStatus } from './invite-codes';

export function toUserDTO(row: UserRow): UserDTO {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    isAdmin: row.is_admin === 1,
    createdAt: row.created_at,
  };
}

/** 邀请码 → DTO。users、request 由调用方查好传入（见 accounts/users.ts 的 queryInvites）。 */
export function toInviteDTO(
  row: InviteRow & { created_by_username: string | null },
  now: Date,
  publicUrl: string,
  extra: Pick<InviteDTO, 'users' | 'request'> = { users: [], request: null },
): InviteDTO {
  const code = row.code ? formatInviteCode(row.code) : null;
  return {
    id: row.id,
    kind: row.code ? 'code' : 'link',
    code,
    registerUrl: code ? `${publicUrl}/register?code=${code}` : null,
    note: row.note,
    createdAt: row.created_at,
    createdByUsername: row.created_by_username,
    expiresAt: expiresAtDTO(row.expires_at),
    maxUses: row.max_uses,
    useCount: row.use_count,
    revokedAt: row.revoked_at,
    status: inviteStatus(row, now),
    ...extra,
  };
}

export function toApiKeyDTO(row: ApiKeyRow): ApiKeyDTO {
  return {
    id: row.id,
    name: row.name,
    prefix: keyPrefix(row),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}
