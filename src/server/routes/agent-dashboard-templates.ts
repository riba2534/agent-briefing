/** /api/v1/dashboards/{slug}/template(s)：自定义视图的模板。 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { guideUrl } from '../context';
import {
  createTemplate,
  listTemplates,
  publishTemplate,
  requireTemplate,
  TEMPLATE_MAX_BYTES,
  templateInputSchema,
  templateTooLarge,
  templateVersionField,
  templateWarnings,
  type TemplateRow,
} from '../dashboards/templates';
import { requireDashboard } from '../dashboards/store';
import { ApiError, badRequest } from '../lib/errors';
import { bodyObject, boolParam } from '../lib/validate';
import { decodeUtf8, readCapped, requestContentType, requestEncoding } from '../pages/body';
import { assertKeyActive, parsePositiveInt } from '../pages/common';
import type { AgentGuards } from './agent-dashboards';

/** 请求体的上限：模板放进 JSON 要转义，最多一个字节变成 6 个（有的库把 < 写成 \u003c），外加备注和字段名；正文本身另按 512 KiB 检查。 */
const BODY_MAX_BYTES = 6 * TEMPLATE_MAX_BYTES + 16 * 1024;

const publishSchema = z.object({ version: templateVersionField('version'), expected_version: templateVersionField('expected_version') }, bodyObject);

/** 给 Agent 的一版模板（snake_case），不带源码。 */
function agentTemplate(published: number | null, t: TemplateRow) {
  return {
    version: t.version,
    note: t.note,
    bytes: t.bytes,
    created_at: t.created_at,
    created_by: { kind: t.user_id ? 'user' : 'key', name: t.author },
    published: t.version === published,
  };
}

/** 读取并校验 JSON 请求体，写错的字段一次列全。example 是给 Agent 看的正确写法。 */
async function readBody<S extends z.ZodType>(deps: AppDeps, c: Context<AppEnv>, schema: S, example: string): Promise<z.infer<S>> {
  const docs = guideUrl(deps, 'dashboard-template');
  const hint = `请求体写进文件再用 --data-binary @body.json 上传，例如 ${example}`;
  const contentType = requestContentType(c);
  const encoding = requestEncoding(c);
  if (contentType !== 'application/json' || (encoding && encoding !== 'identity')) {
    const message =
      contentType !== 'application/json'
        ? contentType
          ? `不支持的 Content-Type：${contentType}`
          : '缺少 Content-Type（curl 不加 -H 时默认是表单格式）'
        : `不支持的 Content-Encoding：${encoding}（这个接口不接受压缩）`;
    throw new ApiError(415, 'unsupported_media_type', message, { hint: `加 -H "Content-Type: application/json"，${hint}`, docs });
  }
  const text = decodeUtf8(await readCapped(c.req.raw, BODY_MAX_BYTES, () => templateTooLarge(deps)));
  let data: unknown;
  try {
    if (text === null) throw new Error('not utf-8');
    data = JSON.parse(text);
  } catch {
    throw badRequest('invalid_json', '请求体不是合法的 UTF-8 JSON', { hint, docs });
  }
  const parsed = schema.safeParse(data);
  if (parsed.success) return parsed.data;
  const errors = parsed.error.issues.map((i) => ({ code: 'invalid_request', message: i.message, field: i.path.map(String).join('.') || undefined, hint, docs }));
  throw new ApiError(400, 'invalid_request', errors[0]!.message, { field: errors[0]!.field, hint, docs, errors });
}

const TEMPLATE_EXAMPLE = '{"html": "<div id=\\"list\\"></div>", "css": "", "js": "dashboard.onData(function (data) { … })", "note": "按项目列"}';

export function agentDashboardTemplateRoutes(deps: AppDeps, { auth, writeLimit }: AgentGuards): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  /** 接下来怎么启用第 version 版。 */
  const publishHint = (slug: string, version: number, published: number | null) =>
    `PUT /api/v1/dashboards/${slug}/template，请求体 {"version": ${version}, "expected_version": ${published}}`;

  app.get('/:slug/templates', auth, (c) => {
    const slug = c.req.param('slug');
    const dashboard = requireDashboard(deps, c.get('apiKey').spaceId, slug);
    const published = dashboard.template_version;
    const templates = listTemplates(deps.db, dashboard.id);
    const latest = templates[0]?.version;
    const now = published === null ? '现在用的是默认视图。' : `现在用的是第 ${published} 版。`;
    return c.json({
      published,
      templates: templates.map((t) => agentTemplate(published, t)),
      next:
        latest === undefined
          ? `${now}还没有模板：用 POST /api/v1/dashboards/${slug}/templates 存一版。`
          : `${now}看某一版的源码用 GET /api/v1/dashboards/${slug}/templates/{version}；换一版用 ${publishHint(slug, latest, published)}，version 写 null 是换回默认视图。`,
    });
  });

  app.get('/:slug/templates/:version', auth, (c) => {
    const slug = c.req.param('slug');
    const { dashboard, template } = requireTemplate(deps, c.get('apiKey').spaceId, slug, parsePositiveInt(c.req.param('version')) ?? null);
    const { html, css, js } = template;
    return c.json({
      ...agentTemplate(dashboard.template_version, template),
      html,
      css,
      js,
      next: `存好的版本不能改：改完用 POST /api/v1/dashboards/${slug}/templates 存成新的一版。`,
    });
  });

  app.post('/:slug/templates', auth, writeLimit, async (c) => {
    const key = c.get('apiKey');
    const slug = c.req.param('slug');
    const dryRun = boolParam(deps, 'dry_run', c.req.query('dry_run'), false);
    const input = await readBody(deps, c, templateInputSchema, TEMPLATE_EXAMPLE);
    // 读请求体期间 key 可能被吊销；之后到写库都是同步的
    assertKeyActive(deps, key);
    const { dashboard, template, replayed } = createTemplate(deps, key.spaceId, slug, input, { key }, { dryRun });
    const published = dashboard.template_version;
    const use = template.version === published ? '现在用的就是它。' : `还没有启用，启用它用 ${publishHint(slug, template.version, published)}。`;
    return c.json(
      {
        ...(dryRun ? { dry_run: true } : {}),
        ...(replayed ? { replayed: true } : {}),
        template: dryRun ? null : agentTemplate(published, template),
        warnings: templateWarnings(deps.config, input),
        next: replayed
          ? `内容和第 ${template.version} 版完全相同，没有重复存。${use}`
          : dryRun
            ? `校验通过，没有写入。去掉 dry_run=true 再提交一次，会存成第 ${template.version} 版。`
            : `已存成第 ${template.version} 版。${use}`,
      },
      dryRun || replayed ? 200 : 201,
    );
  });

  app.put('/:slug/template', auth, writeLimit, async (c) => {
    const key = c.get('apiKey');
    const slug = c.req.param('slug');
    const dryRun = boolParam(deps, 'dry_run', c.req.query('dry_run'), false);
    const input = await readBody(deps, c, publishSchema, '{"version": 2, "expected_version": 1}');
    // 读请求体期间 key 可能被吊销；之后到写库都是同步的
    assertKeyActive(deps, key);
    const published = publishTemplate(deps, key.spaceId, slug, { version: input.version, expected: input.expected_version }, { dryRun });
    const now = published === null ? '默认视图' : `第 ${published} 版`;
    return c.json({
      ...(dryRun ? { dry_run: true } : {}),
      published,
      next: dryRun
        ? `检查通过，没有写入。去掉 dry_run=true 再提交一次，就会换成${now}。`
        : `工作台已换成${now}，用户打开页面就能看到。要换回去，再用这个接口，expected_version 写 ${published}。`,
    });
  });

  return app;
}
