/** /api/web/spaces/:spaceId/dashboards/…：工作台的数据、动态和已读。 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { getOwnedSpace } from '../auth/access';
import { currentUser, requireUser } from '../auth/session';
import { pageOfEvents, parseEventsQuery } from '../dashboards/events';
import { markRead } from '../dashboards/reads';
import { dashboardNotFound, findDashboard, type DashboardRow } from '../dashboards/store';
import { dashboardForWeb, pageRefs } from '../dashboards/view';
import { badRequest } from '../lib/errors';
import { bodyObject, readJson } from '../lib/validate';
import type { DashboardEventsResponse, DashboardResponse, MarkDashboardReadResponse } from '../../shared/dashboard/web';

const readSchema = z.object({ revision: z.number({ error: 'revision 必须是整数' }).int('revision 必须是整数').min(0, 'revision 不能是负数') }, bodyObject);

export function webDashboardRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const base = '/spaces/:spaceId/dashboards/:slug';

  const ownedDashboard = (c: Context<AppEnv>): DashboardRow => {
    const space = getOwnedSpace(deps.db, currentUser(c), c.req.param('spaceId') ?? '');
    const slug = c.req.param('slug') ?? '';
    const row = findDashboard(deps.db, space.id, slug);
    if (!row) throw dashboardNotFound(deps, slug);
    return row;
  };

  app.get(base, requireUser, (c) => {
    const dashboard = ownedDashboard(c);
    const since = c.req.query('since');
    if (since && !/^\d{1,15}$/.test(since)) throw badRequest('invalid_request', 'since 必须是 0 或正整数', { field: 'since', hint: '传手上那份的 revision；不传时返回全部' });
    return c.json<DashboardResponse>(dashboardForWeb(deps, dashboard, currentUser(c).id, since ? Number(since) : undefined));
  });

  app.get(`${base}/events`, requireUser, (c) => {
    const dashboard = ownedDashboard(c);
    const page = pageOfEvents(deps.db, dashboard.id, parseEventsQuery(deps, c.req.query()));
    return c.json<DashboardEventsResponse>({ ...page, refs: pageRefs(deps.db, dashboard.space_id, page) });
  });

  // 本人点「都看过了」：只记看到哪里，取数据（刷新、自动更新）不会标已读
  app.post(`${base}/read`, requireUser, async (c) => {
    const dashboard = ownedDashboard(c);
    const { revision } = await readJson(c, readSchema);
    return c.json<MarkDashboardReadResponse>({ read: markRead(deps, dashboard, currentUser(c).id, revision) });
  });

  return app;
}
