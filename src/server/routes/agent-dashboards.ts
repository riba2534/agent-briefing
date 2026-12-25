/** /api/v1/dashboards：快照的发布和读回。 */
import { Hono, type MiddlewareHandler } from 'hono';
import type { AppDeps, AppEnv } from '../context';

export interface AgentGuards {
  auth: MiddlewareHandler<AppEnv>;
  /** 写操作限速，挂在 auth 之后。 */
  writeLimit: MiddlewareHandler<AppEnv>;
}

export function agentDashboardRoutes(_deps: AppDeps, _guards: AgentGuards): Hono<AppEnv> {
  return new Hono<AppEnv>();
}
