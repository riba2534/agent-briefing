import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';
import { requireAdmin } from '../auth/session';
import { listUsers } from '../accounts/admin-users';
import type { AdminUserListResponse } from '../../shared/web-api';

/**
 * 管理员的用户管理接口（子项 S3 实现）：
 * GET    /admin/users             用户列表（带注册时用的邀请）
 * DELETE /admin/users/:userId     删除用户（连同他的空间、页面、key、会话）
 * 请求和响应类型见 src/shared/web-api.ts。
 */
export function webUserRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.get('/admin/users', requireAdmin, (c) => c.json({ items: listUsers(deps) } satisfies AdminUserListResponse));
  return app;
}
