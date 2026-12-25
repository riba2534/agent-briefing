/** /api/web/spaces/:spaceId/dashboards/:slug/template(s)：机主管理自定义视图。类型见 shared/dashboard/web.ts。 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { getOwnedSpace } from '../auth/access';
import { currentUser, requireUser } from '../auth/session';
import type { DashboardRow } from '../dashboards/store';
import {
  createTemplate,
  issueDashboardUrl,
  listTemplates,
  publishTemplate,
  requireDashboard,
  requireTemplate,
  templateInputSchema,
  templateVersionField,
  templateWarnings,
  type TemplateRow,
} from '../dashboards/templates';
import { bodyObject, readJson } from '../lib/validate';
import { parsePositiveInt } from '../pages/common';
import { boolParam } from './agent-api';
import type {
  CreateDashboardTemplateResponse,
  DashboardTemplateDetailResponse,
  DashboardTemplateDTO,
  DashboardTemplatesResponse,
  PublishDashboardTemplateResponse,
} from '../../shared/dashboard/web';

const publishSchema = z.object({ version: templateVersionField('version'), expected: templateVersionField('expected') }, bodyObject);

function templateDTO(dashboard: DashboardRow, t: TemplateRow): DashboardTemplateDTO {
  return {
    version: t.version,
    note: t.note,
    bytes: t.bytes,
    createdAt: t.created_at,
    createdBy: { kind: t.user_id ? 'user' : 'key', name: t.author },
    published: t.version === dashboard.template_version,
  };
}

export function webDashboardTemplateRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const base = '/spaces/:spaceId/dashboards/:slug';
  /** 请求里的空间（归属检查过）和 slug。 */
  const target = (c: Context<AppEnv>) => ({
    spaceId: getOwnedSpace(deps.db, currentUser(c), c.req.param('spaceId') ?? '').id,
    slug: c.req.param('slug') ?? '',
  });

  app.get(`${base}/templates`, requireUser, (c) => {
    const { spaceId, slug } = target(c);
    const dashboard = requireDashboard(deps, spaceId, slug);
    return c.json<DashboardTemplatesResponse>({
      published: dashboard.template_version,
      templates: listTemplates(deps.db, dashboard.id).map((t) => templateDTO(dashboard, t)),
    });
  });

  app.get(`${base}/templates/:version`, requireUser, (c) => {
    const { spaceId, slug } = target(c);
    const { dashboard, template } = requireTemplate(deps, spaceId, slug, parsePositiveInt(c.req.param('version')) ?? null);
    const { html, css, js, version } = template;
    return c.json<DashboardTemplateDetailResponse>({
      template: templateDTO(dashboard, template),
      source: { html, css, js },
      preview: { version, url: issueDashboardUrl(deps, dashboard.id, version) },
    });
  });

  app.post(`${base}/templates`, requireUser, async (c) => {
    const { spaceId, slug } = target(c);
    const dryRun = boolParam(deps, 'dry_run', c.req.query('dry_run'), false);
    const input = await readJson(c, templateInputSchema);
    const r = createTemplate(deps, spaceId, slug, input, { user: currentUser(c) }, { dryRun });
    return c.json<CreateDashboardTemplateResponse>(
      { template: dryRun ? null : templateDTO(r.dashboard, r.template), warnings: templateWarnings(deps.config, input) },
      dryRun || r.replayed ? 200 : 201,
    );
  });

  app.put(`${base}/template`, requireUser, async (c) => {
    const { spaceId, slug } = target(c);
    const input = await readJson(c, publishSchema);
    return c.json<PublishDashboardTemplateResponse>({ published: publishTemplate(deps, spaceId, slug, input, { dryRun: false }) });
  });

  return app;
}
