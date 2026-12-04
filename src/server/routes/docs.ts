import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';

/** /agent-guide.md、/llms.txt、/openapi.json（子项 B2）。 */
export function docsRoutes(deps: AppDeps): Hono<AppEnv> {
  void deps;
  const app = new Hono<AppEnv>();
  return app;
}
