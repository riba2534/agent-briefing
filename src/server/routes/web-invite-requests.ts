import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';

/**
 * 邀请申请的网页接口（子项 S2 实现）：
 * POST   /invite-requests                         公开，提交申请
 * GET    /invite-requests/status/:token           公开，申请人查看进度
 * GET    /admin/invite-requests                   管理员：申请列表
 * GET    /admin/invite-requests/summary           管理员：待处理数、入口开关
 * PUT    /admin/invite-requests/settings          管理员：打开或关闭申请入口
 * POST   /admin/invite-requests/:requestId/approve
 * POST   /admin/invite-requests/:requestId/reject
 * DELETE /admin/invite-requests/:requestId
 * 请求和响应类型见 src/shared/web-api.ts。
 */
export function webInviteRequestRoutes(_deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  return app;
}
