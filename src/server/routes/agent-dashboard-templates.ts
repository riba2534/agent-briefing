/** /api/v1/dashboards/{slug}/template(s)：自定义视图的模板。 */
import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';
import type { AgentGuards } from './agent-dashboards';

export function agentDashboardTemplateRoutes(_deps: AppDeps, _guards: AgentGuards): Hono<AppEnv> {
  return new Hono<AppEnv>();
}
