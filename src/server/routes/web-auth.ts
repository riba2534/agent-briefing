import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';

/** 账号相关的网页接口（子项 B1）：会话、登录、退出、邀请注册、改密码、管理员的邀请和用户列表。 */
export function webAuthRoutes(deps: AppDeps): Hono<AppEnv> {
  void deps;
  const app = new Hono<AppEnv>();
  return app;
}
