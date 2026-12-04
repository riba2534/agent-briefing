/** 管理员的用户管理：用户列表（带注册时用的邀请）、删除用户。 */
import type { AppDeps } from '../context';
import type { UserRow } from '../auth/rows';
import { badRequest, notFound } from '../lib/errors';
import type { AdminUserDTO } from '../../shared/web-api';
import { formatInviteCode } from '../../shared/invite-code';
import { toUserDTO } from './dto';

type UserWithInvite = UserRow & { iv_id: string | null; iv_code: string | null; iv_note: string | null };

/** 全部用户，按注册时间升序；一条查询带上注册时用的邀请。 */
export function listUsers(deps: AppDeps): AdminUserDTO[] {
  return deps.db
    .all<UserWithInvite>(
      `SELECT u.*, i.id AS iv_id, i.code AS iv_code, i.note AS iv_note
       FROM users u LEFT JOIN invites i ON i.id = u.invite_id
       ORDER BY u.created_at ASC, u.rowid ASC`,
    )
    .map((row) => ({
      ...toUserDTO(row),
      invite: row.iv_id
        ? { id: row.iv_id, code: row.iv_code ? formatInviteCode(row.iv_code) : null, note: row.iv_note ?? '' }
        : null,
    }));
}

/** 按 id 取用户，不存在时 404 user_not_found。 */
export function getUser(deps: AppDeps, userId: string): UserRow {
  const row = deps.db.get<UserRow>('SELECT * FROM users WHERE id = ?', userId);
  if (!row) throw notFound('user_not_found', '用户不存在');
  return row;
}

/**
 * 删除用户：不能删自己和管理员，confirmUsername（trim 后）必须等于用户名。
 * 会话、空间（连同目录、页面、版本、批阅、批注、key、幂等记录）由外键级联删除；
 * 删除空间本身没有别的附带动作，正在 wait 的 Agent 请求返回前会重新校验 key（见 pages/common.ts 的 assertKeyActive）。
 * 他用过的邀请保留，used_by 由外键置空。
 */
export function deleteUser(deps: AppDeps, actor: UserRow, target: UserRow, confirmUsername: string): void {
  if (target.id === actor.id) throw badRequest('cannot_delete_self', '不能删除自己的账号');
  if (target.is_admin) throw badRequest('cannot_delete_admin', '不能删除管理员');
  if (confirmUsername.trim() !== target.username) {
    throw badRequest('confirm_mismatch', '输入的用户名和要删除的用户不一致', {
      field: 'confirmUsername',
      hint: `请输入用户名「${target.username}」确认删除`,
    });
  }
  deps.db.tx(() => {
    deps.db.run('DELETE FROM users WHERE id = ?', target.id);
  });
}
