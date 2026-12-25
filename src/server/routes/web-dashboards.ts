/** /api/web/spaces/:spaceId/dashboards/…：工作台的数据、动态和已读。 */
import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';

export function webDashboardRoutes(_deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>();
}
