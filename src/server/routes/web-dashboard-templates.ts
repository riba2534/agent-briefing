/** /api/web/spaces/:spaceId/dashboards/:slug/template(s)：机主管理自定义视图。 */
import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';

export function webDashboardTemplateRoutes(_deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>();
}
