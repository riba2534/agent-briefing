import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';

/** 空间、目录、API key 的网页接口（子项 B1）。 */
export function webSpaceRoutes(deps: AppDeps): Hono<AppEnv> {
  void deps;
  const app = new Hono<AppEnv>();
  return app;
}
