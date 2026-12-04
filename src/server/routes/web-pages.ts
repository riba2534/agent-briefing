import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';

/** 页面列表、页面详情、批阅草稿与提交、批注、移动归档恢复的网页接口（子项 B2）。 */
export function webPageRoutes(deps: AppDeps): Hono<AppEnv> {
  void deps;
  const app = new Hono<AppEnv>();
  return app;
}
