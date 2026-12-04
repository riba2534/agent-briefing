import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';

/** Agent API /api/v1/*（子项 B2）：只认 Bearer key。 */
export function agentApiRoutes(deps: AppDeps): Hono<AppEnv> {
  void deps;
  const app = new Hono<AppEnv>();
  return app;
}
