/** 工作台相关测试共用的造数据工具（只给测试用）。 */
import { call, type Actor, type Json } from '../pages/test-fixtures';
import { agentRequest, webRequest, type TestContext } from '../test/helpers';
import type { DashboardResponse } from '../../shared/dashboard/web';

export const SLUG = 'work-progress';
export const SNAPSHOT_PATH = `/api/v1/dashboards/${SLUG}/snapshot`;

/** 一份只有这几节有内容的快照。 */
export function snapshot(over: Json = {}): Json {
  return { schema_version: 1, projects: [], tasks: [], events: [], decisions: [], commitments: [], agenda: [], actions: [], health: { state: 'ok', issues: [] }, ...over };
}

/** 发一份快照。at 是钟点（2026-01-15 的 UTC 时间，例如 '02:00'）。 */
export function put(t: TestContext, actor: Actor, rev: number, at: string, data: Json, query = '') {
  return call(agentRequest(t, actor.key.secret, 'PUT', `${SNAPSHOT_PATH}${query}`, { expected_revision: rev, checked_at: `2026-01-15T${at}:00Z`, data }));
}

/** 发一份快照，断言成功并且 revision 变成 rev + 1。 */
export async function publishSnapshot(t: TestContext, actor: Actor, rev: number, at: string, data: Json): Promise<Json> {
  const r = await put(t, actor, rev, at, data);
  if (r.status !== 200 || r.body.revision !== rev + 1) throw new Error(`发快照失败：${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

export function webPath(actor: Actor, rest = ''): string {
  return `/api/web/spaces/${actor.space.id}/dashboards/${SLUG}${rest}`;
}

/** 网页上看到的工作台。 */
export async function view(t: TestContext, actor: Actor, query = ''): Promise<DashboardResponse> {
  const r = await call(webRequest(t, actor.auth, 'GET', webPath(actor, query)));
  if (r.status !== 200) throw new Error(`取工作台失败：${r.status} ${JSON.stringify(r.body)}`);
  return r.body as DashboardResponse;
}

/** 工作台几张表的全部内容，用来确认什么都没写。 */
export function dump(t: TestContext): Json {
  return Object.fromEntries(
    ['dashboards', 'dashboard_parts', 'dashboard_items', 'dashboard_templates', 'dashboard_reads'].map((n) => [n, t.deps.db.all(`SELECT * FROM ${n} ORDER BY rowid`)]),
  );
}
