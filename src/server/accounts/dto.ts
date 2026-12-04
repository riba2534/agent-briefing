/** 数据库行 → 网页接口 DTO（src/shared/web-api.ts）：用户、API key。邀请码的 DTO 在 accounts/invite-codes.ts。 */
import { keyPrefix } from '../auth/api-keys';
import type { ApiKeyRow, UserRow } from '../auth/rows';
import type { ApiKeyDTO, UserDTO } from '../../shared/web-api';

export function toUserDTO(row: UserRow): UserDTO {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    isAdmin: row.is_admin === 1,
    createdAt: row.created_at,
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
