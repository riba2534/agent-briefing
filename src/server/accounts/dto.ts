/** 数据库行 → 网页接口 DTO（src/shared/web-api.ts）。 */
import { keyPrefix } from '../auth/api-keys';
import type { ApiKeyRow, InviteRow, UserRow } from '../auth/rows';
import type { ApiKeyDTO, InviteDTO, UserDTO } from '../../shared/web-api';

export function toUserDTO(row: UserRow): UserDTO {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    isAdmin: row.is_admin === 1,
    createdAt: row.created_at,
  };
}

/** 邀请状态：已用优先，其次已撤销、已过期，其余为有效。 */
export function inviteStatus(row: Pick<InviteRow, 'used_at' | 'revoked_at' | 'expires_at'>, now: Date): InviteDTO['status'] {
  if (row.used_at) return 'used';
  if (row.revoked_at) return 'revoked';
  if (new Date(row.expires_at).getTime() <= now.getTime()) return 'expired';
  return 'active';
}

export function toInviteDTO(row: InviteRow & { used_by_username: string | null }, now: Date): InviteDTO {
  return {
    id: row.id,
    note: row.note,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    usedByUsername: row.used_by_username,
    revokedAt: row.revoked_at,
    status: inviteStatus(row, now),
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
