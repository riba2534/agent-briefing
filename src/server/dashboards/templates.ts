/**
 * 工作台的自定义视图（模板）：每版是 html、css、js 三段字符串，只插入不修改，工作台上记着现在用第几版（template_version，null 用默认视图）。
 * 发布、回退、停用都只改这一列，和快照的 revision、updated_at 互不影响。
 *
 * 模板内容按不可信对待：这里只存取，从不执行、也不拼进本站的页面；只在沙箱文档里运行（server/box/dashboard-document.ts）。
 */
import { z } from 'zod';
import type { ApiKeyContext, AppDeps } from '../context';
import { guideUrl } from '../context';
import type { UserRow } from '../auth/rows';
import { boxOriginOf } from '../box/document';
import { issueDashboardToken } from '../box/dashboard-token';
import type { Db } from '../db/db';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors';
import { sha256Hex } from '../lib/ids';
import { bodyObject } from '../lib/validate';
import { BOX_LIB_PREFIX, BOX_PATH_PREFIX } from '../../shared/box';
import { charCount } from '../../shared/briefing/issues';
import type { CreateDashboardTemplateResponse, DashboardTemplateSource } from '../../shared/dashboard/web';
import { assertDashboardSlug, dashboardNotFound, ensureDashboard, findDashboard, type DashboardRow } from './store';

/** html、css、js 合计最多多少字节（UTF-8）。 */
export const TEMPLATE_MAX_BYTES = 512 * 1024;
export const TEMPLATE_NOTE_MAX_CHARS = 200;
/** 每个工作台最多留多少版：超过时删掉最早的、没在用的那版。 */
export const TEMPLATE_VERSIONS_MAX = 100;

/** 列表里的一版，不带源码。 */
export interface TemplateRow {
  version: number;
  note: string;
  bytes: number;
  key_id: string | null;
  user_id: string | null;
  author: string;
  created_at: string;
}

const COLUMNS = 'version, note, bytes, key_id, user_id, author, created_at';

/* ---------------- 校验 ---------------- */

const source = (field: string) => z.string({ error: `${field} 必须是字符串，用不着就写空串 ""` });

/** 存新版的请求体，Agent API 和网页接口共用。 */
export const templateInputSchema = z.object(
  {
    html: source('html'),
    css: source('css'),
    js: source('js'),
    note: z
      .string({ error: 'note 必须是字符串' })
      .trim()
      .refine((s) => charCount(s) <= TEMPLATE_NOTE_MAX_CHARS, `note 最多 ${TEMPLATE_NOTE_MAX_CHARS} 个字`)
      .default(''),
  },
  bodyObject,
);
export type TemplateInput = z.infer<typeof templateInputSchema>;

/** 版本号，或者表示默认视图的 null。 */
export const templateVersionField = (field: string) =>
  z.int({ error: `${field} 必须写：第几版（正整数），或者 null（默认视图）` }).positive(`${field} 必须是正整数或 null`).nullable();

export function templateTooLarge(deps: AppDeps, bytes?: number): ApiError {
  return new ApiError(413, 'too_large', `模板超过 ${TEMPLATE_MAX_BYTES / 1024} KiB 上限（html、css、js 合计${bytes === undefined ? '' : `，现在 ${bytes} 字节`}）`, {
    hint: '内联图片先压缩或去掉；图表用 /box-lib/echarts.min.js，不要把整个库贴进来',
    docs: guideUrl(deps, 'dashboard-template'),
  });
}

function sourceBytes(deps: AppDeps, t: DashboardTemplateSource): number {
  const bytes = Buffer.byteLength(t.html) + Buffer.byteLength(t.css) + Buffer.byteLength(t.js);
  if (bytes > TEMPLATE_MAX_BYTES) throw templateTooLarge(deps, bytes);
  if (!t.html.trim() && !t.css.trim() && !t.js.trim()) {
    throw badRequest('empty_template', 'html、css、js 都是空的', {
      hint: '至少写一段；想用回默认视图时不用存空模板，把发布的版本换成 null',
      docs: guideUrl(deps, 'dashboard-template'),
    });
  }
  return bytes;
}

export type TemplateWarning = CreateDashboardTemplateResponse['warnings'][number];

/** 会去外面取东西的标签和它写地址的属性。 */
const REMOTE_TAGS = { script: 'src', link: 'href', img: 'src' } as const;

/** 沙箱里用不了的接口：不能联网，也没有存储。 */
const BLOCKED_APIS = /\b(?:fetch(?=\s*\()|XMLHttpRequest\b|WebSocket\b|EventSource\b|localStorage\b|sessionStorage\b|document\.cookie\b)/g;

/** html 里哪几种标签写了沙箱加载不了的地址。逐个标签往后扫，一个标签只看到它的「>」为止，耗时和长度成正比。 */
function remoteTags(config: AppDeps['config'], html: string): string[] {
  const libs = [BOX_LIB_PREFIX, `${boxOriginOf(config)}${BOX_LIB_PREFIX}`];
  const found = new Set<string>();
  const open = /<(script|link|img)(?=[\s/])/gi;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const end = html.indexOf('>', open.lastIndex);
    const attrs = html.slice(open.lastIndex, end < 0 ? undefined : end);
    open.lastIndex = end < 0 ? html.length : end;
    const tag = m[1]!.toLowerCase() as keyof typeof REMOTE_TAGS;
    const attr = REMOTE_TAGS[tag];
    const url = new RegExp(`[\\s"'/]${attr}\\s*=\\s*["']?([^\\s"'>]+)`, 'i').exec(attrs)?.[1];
    if (!url) continue;
    const allowed = tag === 'script' ? libs.some((p) => url.startsWith(p)) : tag === 'img' && /^(?:data|blob):/i.test(url);
    if (!allowed) found.add(`<${tag} ${attr}=…>`);
  }
  return [...found];
}

/** css 里有没有 @import 或者指向外部的 url()。 */
function remoteCss(css: string): string[] {
  const found = new Set<string>();
  if (/@import\b/i.test(css)) found.add('@import');
  for (const m of css.matchAll(/\burl\(\s*["']?/gi)) {
    const at = m.index + m[0].length;
    if (!/^(?:data:|blob:|#|["')]|$)/i.test(css.slice(at, at + 5))) found.add('外部地址的 url()');
  }
  return [...found];
}

/** 沙箱里不起作用的写法：只提醒，不拦。css、js 也可能写在 html 的 <style>、<script> 里，一并看。 */
export function templateWarnings(config: AppDeps['config'], t: DashboardTemplateSource): TemplateWarning[] {
  const out: TemplateWarning[] = [];
  const add = (code: string, field: string, found: string[], why: string) => {
    if (found.length) out.push({ code, message: `${field} 里有 ${found.join('、')}：${why}`, field });
  };
  add('external_resource', 'html', remoteTags(config, t.html), '沙箱不加载外部文件。样式和脚本直接写在模板里，图片用 data: 地址，图表库用 /box-lib/echarts.min.js');
  for (const field of ['css', 'html'] as const) {
    add('external_css', field, remoteCss(t[field]), '沙箱不加载外部样式、字体和图片，直接写在模板里或者用 data: 地址');
  }
  for (const field of ['js', 'html'] as const) {
    add('blocked_api', field, [...new Set(t[field].match(BLOCKED_APIS))], '沙箱里不能联网，也没有存储和 cookie。数据用 dashboard.onData(fn) 拿');
  }
  return out;
}

/* ---------------- 读 ---------------- */

export function listTemplates(db: Db, dashboardId: string): TemplateRow[] {
  return db.all<TemplateRow>(`SELECT ${COLUMNS} FROM dashboard_templates WHERE dashboard_id = ? ORDER BY version DESC`, dashboardId);
}

export function templateNotFound(deps: AppDeps, slug: string, version: number | null): ApiError {
  return notFound('template_not_found', version === null ? '版本号必须是正整数' : `工作台 ${slug} 没有第 ${version} 版模板`, {
    field: 'version',
    hint: `用 GET /api/v1/dashboards/${slug}/templates 看有哪几版；每个工作台只留最近的 ${TEMPLATE_VERSIONS_MAX} 版`,
    docs: guideUrl(deps, 'dashboard-template'),
  });
}

/** 工作台和它的一版模板（带源码）；version 是 null 表示地址里写的不是正整数。没有时 404。 */
export function requireTemplate(deps: AppDeps, spaceId: string, slug: string, version: number | null) {
  const dashboard = requireDashboard(deps, spaceId, slug);
  const template =
    version === null
      ? undefined
      : deps.db.get<TemplateRow & DashboardTemplateSource>(
          `SELECT ${COLUMNS}, html, css, js FROM dashboard_templates WHERE dashboard_id = ? AND version = ?`,
          dashboard.id,
          version,
        );
  if (!template) throw templateNotFound(deps, slug, version);
  return { dashboard, template };
}

export function requireDashboard(deps: AppDeps, spaceId: string, slug: string): DashboardRow {
  const dashboard = findDashboard(deps.db, spaceId, slug);
  if (!dashboard) throw dashboardNotFound(deps, slug);
  return dashboard;
}

/** 给沙箱文档用：这一版还在、空间的主人没被停用时返回三段源码。 */
export function templateForBox(db: Db, dashboardId: string, version: number): DashboardTemplateSource | undefined {
  return db.get<DashboardTemplateSource>(
    `SELECT t.html, t.css, t.js FROM dashboard_templates t JOIN dashboards d ON d.id = t.dashboard_id
     JOIN spaces s ON s.id = d.space_id JOIN users u ON u.id = s.owner_id
     WHERE t.dashboard_id = ? AND t.version = ? AND u.disabled_at IS NULL`,
    dashboardId,
    version,
  );
}

/** 一版模板在沙箱里的地址，令牌 12 小时后过期。没设 BOX_ORIGIN 时是站内路径，设了用那个源的完整地址。 */
export function issueDashboardUrl(deps: AppDeps, dashboardId: string, version: number): string {
  return `${deps.config.boxOrigin ?? ''}${BOX_PATH_PREFIX}${issueDashboardToken(deps, dashboardId, version)}/view`;
}

/* ---------------- 写 ---------------- */

/** 在写事务里执行 fn；dryRun 时照样走一遍再整个退掉：检查和真写完全一样，又什么都不留下。 */
function write<T>(db: Db, dryRun: boolean, fn: () => T): T {
  if (!dryRun) return db.tx(fn);
  const undo: { result?: T } = {};
  try {
    db.tx(() => {
      undo.result = fn();
      throw undo;
    });
  } catch (err) {
    if (err !== undo) throw err;
  }
  return undo.result as T;
}

export type TemplateAuthor = { key: ApiKeyContext } | { user: UserRow };

/**
 * 存一版新的，不发布；工作台还没有时一起建。内容（不算 note）和最新一版相同时不重复存，返回那一版，replayed 为 true。
 */
export function createTemplate(
  deps: AppDeps,
  spaceId: string,
  slug: string,
  input: TemplateInput,
  author: TemplateAuthor,
  opts: { dryRun: boolean },
): { dashboard: DashboardRow; template: TemplateRow; replayed: boolean } {
  const { db } = deps;
  assertDashboardSlug(deps, slug);
  const { html, css, js, note } = input;
  const bytes = sourceBytes(deps, input);
  const hash = sha256Hex(JSON.stringify([html, css, js]));
  return write(db, opts.dryRun, () => {
    const dashboard = ensureDashboard(deps, spaceId, slug);
    const latest = db.get<TemplateRow & { content_hash: string }>(
      `SELECT ${COLUMNS}, content_hash FROM dashboard_templates WHERE dashboard_id = ? ORDER BY version DESC LIMIT 1`,
      dashboard.id,
    );
    if (latest?.content_hash === hash) return { dashboard, template: latest, replayed: true };
    const template: TemplateRow = {
      version: (latest?.version ?? 0) + 1,
      note,
      bytes,
      key_id: 'key' in author ? author.key.id : null,
      user_id: 'user' in author ? author.user.id : null,
      author: 'key' in author ? author.key.name : author.user.username,
      created_at: deps.now().toISOString(),
    };
    db.run(
      `INSERT INTO dashboard_templates (dashboard_id, version, note, bytes, content_hash, key_id, user_id, author, created_at, html, css, js)
       VALUES (:dashboard_id, :version, :note, :bytes, :content_hash, :key_id, :user_id, :author, :created_at, :html, :css, :js)`,
      { ...template, dashboard_id: dashboard.id, content_hash: hash, html, css, js },
    );
    prune(db, dashboard);
    return { dashboard, template, replayed: false };
  });
}

/** 超过上限时删掉最早的、没在用的那版。每次只多存一版，所以删一版就够；最新一版不会被删，版本号不会重复用。 */
function prune(db: Db, dashboard: DashboardRow): void {
  const { n } = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM dashboard_templates WHERE dashboard_id = ?', dashboard.id)!;
  if (n <= TEMPLATE_VERSIONS_MAX) return;
  db.run(
    `DELETE FROM dashboard_templates WHERE dashboard_id = ? AND version =
       (SELECT MIN(version) FROM dashboard_templates WHERE dashboard_id = ? AND version IS NOT ?)`,
    dashboard.id,
    dashboard.id,
    dashboard.template_version,
  );
}

/**
 * 换成第 version 版（null 用默认视图）：发布、回退、停用都是它。expected 是调用方以为现在用着的那一版，
 * 对不上说明别处刚换过，409 并带上 current，不覆盖。
 */
export function publishTemplate(
  deps: AppDeps,
  spaceId: string,
  slug: string,
  input: { version: number | null; expected: number | null },
  opts: { dryRun: boolean },
): number | null {
  const { db } = deps;
  const { version, expected } = input;
  return write(db, opts.dryRun, () => {
    const dashboard = requireDashboard(deps, spaceId, slug);
    if (version !== null && !db.get('SELECT 1 FROM dashboard_templates WHERE dashboard_id = ? AND version = ?', dashboard.id, version)) {
      throw templateNotFound(deps, slug, version);
    }
    const current = dashboard.template_version;
    if (current !== expected) {
      const name = (v: number | null) => (v === null ? '默认视图' : `第 ${v} 版`);
      throw conflict('template_conflict', `现在用的是${name(current)}，不是${name(expected)}：别处刚换过`, {
        hint: '先看清现在用的是哪一版，确定还要换，再按 current.version 重新提交',
        docs: guideUrl(deps, 'dashboard-template'),
        extra: { current: { version: current } },
      });
    }
    db.run('UPDATE dashboards SET template_version = ? WHERE id = ?', version, dashboard.id);
    return version;
  });
}
