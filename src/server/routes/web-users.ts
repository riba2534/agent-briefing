import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { currentUser, requireAdmin } from '../auth/session';
import { bodyObject, readJson } from '../lib/validate';
import { deleteUser, getUser, listUsers } from '../accounts/admin-users';
import type { AdminUserListResponse, OkResponse } from '../../shared/web-api';

const deleteUserSchema = z.object({ confirmUsername: z.string({ error: '请输入用户名确认删除' }).max(1000) }, bodyObject);

/**
 * 管理员的用户管理接口：
 * GET    /admin/users             用户列表（带注册时用的邀请）
 * DELETE /admin/users/:userId     删除用户（连同他的空间、页面、key、会话）
 * 请求和响应类型见 src/shared/web-api.ts。
 */
export function webUserRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/admin/users', requireAdmin, (c) => c.json({ items: listUsers(deps) } satisfies AdminUserListResponse));

  app.delete('/admin/users/:userId', requireAdmin, async (c) => {
    const target = getUser(deps, c.req.param('userId') ?? '');
    const body = await readJson(c, deleteUserSchema);
    deleteUser(deps, currentUser(c), target, body.confirmUsername);
    return c.json({ ok: true } satisfies OkResponse);
  });

  return app;
}
