/** 管理员的用户管理：用户列表（带注册时用的邀请）、删除用户。子项 S3 实现。 */
import type { AppDeps } from '../context';
import type { UserRow } from '../auth/rows';
import type { AdminUserDTO } from '../../shared/web-api';
import { toUserDTO } from './dto';

/** 全部用户，按注册时间升序。TODO(S3)：带上 invite。 */
export function listUsers(deps: AppDeps): AdminUserDTO[] {
  return deps.db
    .all<UserRow>('SELECT * FROM users ORDER BY created_at ASC, rowid ASC')
    .map((row) => ({ ...toUserDTO(row), invite: null }));
}
