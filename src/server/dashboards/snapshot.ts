/**
 * 快照的发布和读回（/api/v1/dashboards/{slug}/snapshot）。
 * 快照原样保存、原样读回；content_hash 是键名排序的紧凑 JSON 的 SHA-256，内容相同的重发不产生新的 revision。
 */
import { gunzipSync } from 'node:zlib';
import type { Context } from 'hono';
import type { ApiKeyContext, AppDeps, AppEnv } from '../context';
import { guideUrl } from '../context';
import type { Db } from '../db/db';
import { ApiError, badRequest, conflict } from '../lib/errors';
import { sha256Hex } from '../lib/ids';
import { decodeUtf8, readCapped, requestContentType, requestEncoding } from '../pages/body';
import type { ApiErrorItem } from '../../shared/api-error';
import { DEFAULT_DASHBOARD_SLUG, type DashboardData } from '../../shared/dashboard/types';
import { canonicalJson, parseTime, validateSnapshot, type SnapshotWarning } from '../../shared/dashboard/validate';
import { trackChange, trackCheck } from './parts';
import { dashboardNotFound, ensureDashboard, findDashboard, listDashboards, readSnapshotData, type DashboardRow } from './store';

/** 请求体（解压后）的上限。 */
export const SNAPSHOT_MAX_BYTES = 1024 * 1024;
/** checked_at 最多比服务器的钟快这么多：两边的钟总有一点差。 */
const CHECKED_AT_AHEAD_MS = 5 * 60 * 1000;

const EXAMPLE = '{"expected_revision": 0, "checked_at": "2026-01-15T10:00:00+08:00", "data": {"schema_version": 1, "projects": [], ...}}';

export interface SnapshotInput {
  expectedRevision: number;
  /** UTC 的 ISO 时间。 */
  checkedAt: string;
  /** data 原文，原样保存。 */
  raw: unknown;
  /** 规范化后的 data。 */
  data: DashboardData;
  hash: string;
  warnings: SnapshotWarning[];
}

/** 读 JSON 请求体，支持 gzip。 */
export async function readSnapshotBody(deps: AppDeps, c: Context<AppEnv>): Promise<unknown> {
  const docs = guideUrl(deps, 'dashboard-snapshot');
  const unsupported = (message: string) =>
    new ApiError(415, 'unsupported_media_type', message, { hint: `发 JSON：-H "Content-Type: application/json" --data-binary @snapshot.json，内容例如 ${EXAMPLE}`, docs });
  const tooLarge = () =>
    new ApiError(413, 'too_large', '快照超过 1 MiB 上限', { hint: '只放现在的情况和最近的动态：发过的动态会一直留着，不用每次都带；长日志换成链接', docs });
  const type = requestContentType(c);
  if (type !== 'application/json') throw unsupported(type ? `不支持的 Content-Type：${type}` : '缺少 Content-Type');
  const encoding = requestEncoding(c);
  const gzipped = encoding === 'gzip' || encoding === 'x-gzip';
  if (encoding && encoding !== 'identity' && !gzipped) throw unsupported(`不支持的 Content-Encoding：${encoding}（只支持 gzip）`);

  let raw = await readCapped(c.req.raw, SNAPSHOT_MAX_BYTES, tooLarge);
  if (gzipped) {
    try {
      raw = gunzipSync(raw, { maxOutputLength: SNAPSHOT_MAX_BYTES });
    } catch (err) {
      if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
      throw badRequest('invalid_request', '请求体声明了 gzip，但解压失败', { hint: '确认请求体是 gzip 压缩后的原始字节', docs });
    }
  }
  const text = decodeUtf8(raw);
  if (text === null) throw badRequest('invalid_request', '请求体不是合法的 UTF-8 文本', { docs });
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw badRequest('invalid_json', '请求体不是合法的 JSON', { hint: `写成 ${EXAMPLE}`, docs });
  }
}

/** 校验请求体；有问题时 400，一次列出全部。 */
export function parseSnapshotInput(deps: AppDeps, body: unknown): SnapshotInput {
  const o = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const errors: ApiErrorItem[] = [];
  const expectedRevision = o.expected_revision as number;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    errors.push({ code: 'invalid_snapshot', field: 'expected_revision', message: 'expected_revision 必填，是 0 或正整数', hint: '写你上次读到的 revision；还没有快照时写 0' });
  }
  const checkedAt = parseTime(o.checked_at);
  if (checkedAt === null) {
    errors.push({ code: 'invalid_snapshot', field: 'checked_at', message: 'checked_at 必填，是带时区的时间', hint: '写成 2026-01-15T10:00:00+08:00 或 2026-01-15T02:00:00Z' });
  } else if (Date.parse(checkedAt) > deps.now().getTime() + CHECKED_AT_AHEAD_MS) {
    errors.push({
      code: 'checked_at_in_future',
      field: 'checked_at',
      message: 'checked_at 比服务器现在的时间晚 5 分钟以上',
      hint: `写这次核对来源的时间，不要写计划的时间；服务器现在是 ${deps.now().toISOString()}，差得多时检查时区和本机的钟`,
    });
  }
  const result = validateSnapshot(o.data);
  if (!result.ok) errors.push(...result.issues);
  if (errors.length > 0 || checkedAt === null || !result.ok) {
    const docs = guideUrl(deps, 'dashboard-snapshot');
    const { code, message, ...rest } = errors[0]!;
    throw new ApiError(400, code, message, { ...rest, docs, errors: errors.map((e) => ({ ...e, docs })) });
  }
  return { expectedRevision, checkedAt, raw: o.data, data: result.data, hash: sha256Hex(canonicalJson(o.data)), warnings: result.warnings };
}

/** 发布一份快照：判断和写入在同一个写事务里，两个请求同时来时只有一个能成。dryRun 时走完同一段再全部撤销。 */
export function publishSnapshot(deps: AppDeps, key: ApiKeyContext, slug: string, input: SnapshotInput, opts: { dryRun: boolean }) {
  const { db } = deps;
  const run = () => {
    const found = findDashboard(db, key.spaceId, slug);
    const docs = guideUrl(deps, 'dashboard-snapshot');
    const extra = { current: stamp(found) };
    if (found?.checked_at && input.checkedAt < found.checked_at) {
      throw conflict('checked_at_regressed', `checked_at 比已有的（${found.checked_at}）早：这份是旧的，没有写入`, {
        field: 'checked_at',
        hint: `别的 Agent 已经发过更新的。先用 GET /api/v1/dashboards/${slug}/snapshot 读最新的，重新核对来源后再发`,
        docs,
        extra,
      });
    }
    const revision = found?.revision ?? 0;
    const isChanged = found?.content_hash !== input.hash;
    if (isChanged && input.expectedRevision !== revision) {
      throw conflict('revision_conflict', `expected_revision 是 ${input.expectedRevision}，现在的 revision 是 ${revision}，没有写入`, {
        field: 'expected_revision',
        hint: revision === 0 ? '还没有快照，expected_revision 写 0' : `先用 GET /api/v1/dashboards/${slug}/snapshot 读最新的，按来源的新旧重新算一份再发，不要用旧的盖掉新的`,
        docs,
        extra,
      });
    }
    // 判断都过了才建：失败的请求不会留下空的工作台
    const { id } = ensureDashboard(deps, key.spaceId, slug);
    if (isChanged) {
      db.run(
        'UPDATE dashboards SET revision = ?, content_hash = ?, checked_at = ?, updated_at = ?, key_id = ?, key_name = ?, data = ? WHERE id = ?',
        revision + 1,
        input.hash,
        input.checkedAt,
        deps.now().toISOString(),
        key.id,
        key.name,
        JSON.stringify(input.raw),
        id,
      );
      trackChange(db, id, input.data, revision + 1, input.checkedAt);
    } else {
      db.run('UPDATE dashboards SET checked_at = ? WHERE id = ?', input.checkedAt, id);
      trackCheck(db, id, input.data, input.checkedAt);
    }
    return { row: findDashboard(db, key.spaceId, slug)!, changed: isChanged };
  };
  const { row, changed } = opts.dryRun ? rehearse(db, run) : db.tx(run);
  return {
    ...(opts.dryRun ? { dry_run: true } : {}),
    ...snapshotBody(deps, row, input.raw),
    changed,
    warnings: input.warnings,
    next: publishNext(row, changed, opts.dryRun),
  };
}

/** 在事务里跑完 fn，然后回滚：dry_run 和真发走同一段代码，结果不会不一样，库里什么都不留。 */
function rehearse<T>(db: Db, fn: () => T): T {
  const undo = new Error('dry_run');
  let result!: T;
  try {
    db.tx(() => {
      result = fn();
      throw undo;
    });
  } catch (err) {
    if (err !== undo) throw err;
  }
  return result;
}

function publishNext(row: DashboardRow, changed: boolean, dryRun: boolean): string {
  const { revision } = row;
  if (dryRun) {
    return changed
      ? `校验通过，没有写入。去掉 dry_run=true 再提交一次即可发布，revision 会是 ${revision}。`
      : '校验通过，没有写入。内容和现在的一样，正式提交只会更新检查时间。';
  }
  const head = changed ? (revision === 1 ? '工作台建好了，把 url 发给用户。' : '工作台已更新。') : '内容没有变化，只更新了检查时间。';
  return `${head}下次带 expected_revision: ${revision} 再发；没有变化也照常发，超过 15 分钟没核对页面会提示数据可能过时。`;
}

/** 409 响应里的 current：现在存着的是哪一份。 */
function stamp(row: DashboardRow | undefined) {
  return { revision: row?.revision ?? 0, content_hash: row?.content_hash ?? null, checked_at: row?.checked_at ?? null, updated_at: row?.updated_at ?? null };
}

function dashboardUrl(deps: AppDeps, row: DashboardRow): string {
  return `${deps.config.publicUrl}/s/${row.space_id}/dashboard/${row.slug}`;
}

function snapshotBody(deps: AppDeps, row: DashboardRow, data: unknown) {
  return { ...stamp(row), data, url: dashboardUrl(deps, row) };
}

/** 读回上次发布的快照；没有工作台、还没发过快照都是 404。 */
export function readSnapshot(deps: AppDeps, spaceId: string, slug: string) {
  const row = findDashboard(deps.db, spaceId, slug);
  if (!row || row.revision === 0) throw dashboardNotFound(deps, slug);
  return {
    ...snapshotBody(deps, row, readSnapshotData(deps.db, row.id)),
    next: `有新情况时改好整份 data，带 expected_revision: ${row.revision} 用 PUT /api/v1/dashboards/${row.slug}/snapshot 发回来；没有变化也定时发，只更新检查时间。`,
  };
}

/** 这个空间的工作台。 */
export function dashboardsForAgent(deps: AppDeps, spaceId: string) {
  const rows = listDashboards(deps.db, spaceId);
  return {
    dashboards: rows.map((r) => ({
      slug: r.slug,
      url: dashboardUrl(deps, r),
      revision: r.revision,
      checked_at: r.checked_at,
      updated_at: r.updated_at,
      template_version: r.template_version,
    })),
    next:
      rows.length === 0
        ? `还没有工作台。用 PUT /api/v1/dashboards/${DEFAULT_DASHBOARD_SLUG}/snapshot 发第一份快照就会建好。`
        : '读一份快照：GET /api/v1/dashboards/<slug>/snapshot。更新已有的工作台，不要每次换一个 slug。',
  };
}
