/** /api/v1/dashboards：快照的发布和读回。 */
import { Hono, type MiddlewareHandler } from 'hono';
import type { AppDeps, AppEnv } from '../context';
import { dashboardsForAgent, parseSnapshotInput, publishSnapshot, readSnapshot, readSnapshotBody } from '../dashboards/snapshot';
import { assertDashboardSlug } from '../dashboards/store';
import { boolParam } from '../lib/validate';
import { assertKeyActive } from '../pages/common';

export interface AgentGuards {
  auth: MiddlewareHandler<AppEnv>;
  /** 写操作限速，挂在 auth 之后。 */
  writeLimit: MiddlewareHandler<AppEnv>;
}

export function agentDashboardRoutes(deps: AppDeps, { auth, writeLimit }: AgentGuards): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/', auth, (c) => c.json(dashboardsForAgent(deps, c.get('apiKey').spaceId)));

  app.get('/:slug/snapshot', auth, (c) => c.json(readSnapshot(deps, c.get('apiKey').spaceId, c.req.param('slug'))));

  app.put('/:slug/snapshot', auth, writeLimit, async (c) => {
    const key = c.get('apiKey');
    const slug = c.req.param('slug');
    const dryRun = boolParam(deps, 'dry_run', c.req.query('dry_run'), false);
    assertDashboardSlug(deps, slug);
    const body = await readSnapshotBody(deps, c);
    // 读请求体期间 key 可能被吊销；之后到写库都是同步的
    assertKeyActive(deps, key);
    return c.json(publishSnapshot(deps, key, slug, parseSnapshotInput(deps, body), { dryRun }));
  });

  return app;
}
