/**
 * 项目时间线（GET /api/v1/pages/{ref}/timeline、GET /api/web/pages/:pageId/timeline）：一件事项从建立到现在发生了什么，新的在前。
 * 只从现有的表里拼出来，不另存：事项的每一版（发布、state 变化、项目阶段和自动化等级变化）、Agent 写的进展、
 * 挂在这件事项下的方案和汇报（发布、按题先交、提交结论、Agent 取走、归档）。
 * 挂着的页面按「当前版本的 item 是这件事项」认（含已归档的），它的各版只算 item 也是这件事项的那几版。
 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import type { AgentNoteRow, PageRow, ReviewBatchRow, ReviewRow } from '../auth/rows';
import { badRequest } from '../lib/errors';
import { guideUrl } from '../context';
import { AUTOMATION_LABEL, ITEM_STATE_LABEL, PAGE_TYPE_NOUN, type ApprovalInfo, type ItemState, type ProjectInfo, type Verdict } from '../../shared/briefing/types';
import { ACKNOWLEDGED_LABEL, VERDICT_LABEL } from '../../shared/review';
import type { ProjectFieldChange, TimelineEventDTO, TimelineEventKind, TimelinePageRef } from '../../shared/web-api';
import { parseAnswersJson, pageUrl } from './common';
import { parseLinks } from './notes';
import { currentPageType, versionType } from './page-type';
import { agentApproval } from './project';
import { reviewVerdict } from './verdict';
import { versionFields, versionFrontMatter } from './version-fields';

/** 一页最多几条；不传 limit 时 50 条。 */
export const TIMELINE_LIMIT_MAX = 200;
export const TIMELINE_LIMIT_DEFAULT = 50;

/** 同一时刻发生的几件事的先后（越大越晚）：先发版，再变 state，再变项目信息。 */
const KIND_RANK: Record<TimelineEventKind, number> = {
  item_version: 0,
  state_change: 1,
  project_change: 2,
  progress: 3,
  page_published: 4,
  review_batch: 5,
  review_submitted: 6,
  review_collected: 7,
  page_archived: 8,
};

interface Ranked {
  event: TimelineEventDTO;
  /** 排序键：时间、同一时刻的先后、id；字典序就是时间序。 */
  key: string;
}

function ranked(event: TimelineEventDTO): Ranked {
  return { event, key: `${event.at}|${KIND_RANK[event.kind]}|${event.id}` };
}

const PROJECT_FIELD_LABEL: Record<ProjectFieldChange['field'], string> = {
  phase: '阶段',
  env: '环境',
  automation: '自动化等级',
  policy_rev: '策略版本',
};

/** 项目信息里时间线关心的几项，按显示用的文字比较。 */
function projectFacts(p: ProjectInfo | null): Record<ProjectFieldChange['field'], string | null> {
  return {
    phase: p?.phase ?? null,
    env: p && p.env.length > 0 ? p.env.join('、') : null,
    automation: p?.automation ? AUTOMATION_LABEL[p.automation] : null,
    policy_rev: p?.policyRev ?? null,
  };
}

function projectChanges(prev: ProjectInfo | null, cur: ProjectInfo | null): ProjectFieldChange[] {
  const a = projectFacts(prev);
  const b = projectFacts(cur);
  return (Object.keys(PROJECT_FIELD_LABEL) as ProjectFieldChange['field'][]).filter((f) => a[f] !== b[f]).map((field) => ({ field, from: a[field], to: b[field] }));
}

function changeText(c: ProjectFieldChange): string {
  const label = PROJECT_FIELD_LABEL[c.field];
  if (c.from === null) return `${label}：${c.to}`;
  if (c.to === null) return `${label}：${c.from} → 不再写`;
  return `${label}：${c.from} → ${c.to}`;
}

function stateText(s: ItemState | null): string {
  return s ? ITEM_STATE_LABEL[s] : '没写';
}

/** 一页挂着的方案、汇报（当前版本的 item 是这件事项），含已归档的。 */
function attachedPages(db: Db, spaceId: string, slug: string): { row: PageRow; type: 'plan' | 'report' }[] {
  const out: { row: PageRow; type: 'plan' | 'report' }[] = [];
  for (const row of db.all<PageRow>('SELECT * FROM pages WHERE space_id = ?', spaceId)) {
    const type = currentPageType(db, row);
    if (type !== 'plan' && type !== 'report') continue;
    if (versionFields(db, row.id, row.current_version).item === slug) out.push({ row, type });
  }
  return out;
}

/** 结论的说法：「同意」「已阅」……；汇报存的 approve 是已阅。 */
function verdictOf(verdict: Verdict, type: 'plan' | 'report'): { verdict: Verdict | 'acknowledged'; label: string } {
  if (type === 'report' && verdict === 'approve') return { verdict: 'acknowledged', label: ACKNOWLEDGED_LABEL };
  return { verdict, label: VERDICT_LABEL[verdict] };
}

/** 事项（item）的全部时间线记录，按时间从旧到新排好序。 */
function collect(deps: AppDeps, item: PageRow): Ranked[] {
  const { db } = deps;
  const out: Ranked[] = [];

  // 1. 事项的每一版：发布、state 变化、项目信息变化
  const versions = db.all<{ version: number; created_at: string }>('SELECT version, created_at FROM page_versions WHERE page_id = ? ORDER BY version', item.id);
  let prevState: ItemState | null = null;
  let prevProject: ProjectInfo | null = null;
  for (const v of versions) {
    const fm = versionFrontMatter(db, item.id, v.version);
    const isItem = versionType(db, item.id, v.version) === 'item';
    out.push(
      ranked({
        id: `v:${item.id}:${v.version}`,
        kind: 'item_version',
        at: v.created_at,
        title: v.version === 1 ? '建立事项' : `发布第 ${v.version} 版`,
        detail: fm?.changes ?? null,
        version: v.version,
      }),
    );
    const state = isItem ? (fm?.state ?? null) : null;
    if (state !== prevState && (state !== null || v.version > 1)) {
      out.push(
        ranked({
          id: `s:${item.id}:${v.version}`,
          kind: 'state_change',
          at: v.created_at,
          title: v.version === 1 || prevState === null ? `状态：${stateText(state)}` : `${stateText(prevState)} → ${stateText(state)}`,
          detail: null,
          version: v.version,
          state: { from: v.version === 1 ? null : prevState, to: state },
        }),
      );
    }
    prevState = state;
    const project = isItem ? (fm?.project ?? null) : null;
    const changed = projectChanges(prevProject, project);
    if (changed.length > 0) {
      out.push(
        ranked({
          id: `j:${item.id}:${v.version}`,
          kind: 'project_change',
          at: v.created_at,
          title: changed.map(changeText).join('；'),
          detail: null,
          version: v.version,
          changed,
        }),
      );
    }
    prevProject = project;
  }

  // 2. Agent 写的进展
  for (const n of db.all<AgentNoteRow>(`SELECT * FROM agent_notes WHERE page_id = ? AND kind = 'progress' ORDER BY created_at, id`, item.id)) {
    out.push(
      ranked({
        id: `n:${n.id}`,
        kind: 'progress',
        at: n.created_at,
        title: 'Agent 写了一条进展',
        detail: n.body,
        version: n.version,
        links: parseLinks(n.links),
      }),
    );
  }

  // 3. 挂在这件事项下的方案和汇报
  if (item.slug) {
    for (const { row, type } of attachedPages(db, item.space_id, item.slug)) {
      const noun = PAGE_TYPE_NOUN[type];
      const ref = (title: string): TimelinePageRef => ({ id: row.id, slug: row.slug, title, type });
      const attachedVersions = new Map<number, string>();
      for (const v of db.all<{ version: number; created_at: string; title: string }>(
        'SELECT version, created_at, title FROM page_versions WHERE page_id = ? ORDER BY version',
        row.id,
      )) {
        const f = versionFields(db, row.id, v.version);
        if (f.item !== item.slug) continue;
        attachedVersions.set(v.version, v.title);
        const approval: ApprovalInfo | null = type === 'plan' ? f.approval : null;
        out.push(
          ranked({
            id: `p:${row.id}:${v.version}`,
            kind: 'page_published',
            at: v.created_at,
            title: v.version === 1 ? `发来${noun}：${v.title}` : `${noun}发了第 ${v.version} 版：${v.title}`,
            detail: null,
            version: v.version,
            page: ref(v.title),
            approval,
          }),
        );
      }
      const titleOf = (version: number) => attachedVersions.get(version) ?? row.title;
      const collected = new Set<string>();
      const pushCollected = (version: number, at: string | null) => {
        if (!at || !attachedVersions.has(version)) return;
        const id = `c:${row.id}:${version}:${at}`;
        if (collected.has(id)) return;
        collected.add(id);
        out.push(ranked({ id, kind: 'review_collected', at, title: `Agent 取走了结果：${titleOf(version)}`, detail: null, version, page: ref(titleOf(version)) }));
      };
      for (const b of db.all<ReviewBatchRow>('SELECT * FROM review_batches WHERE page_id = ? ORDER BY version, seq', row.id)) {
        if (!attachedVersions.has(b.version)) continue;
        const n = Object.keys(parseAnswersJson(b.answers)).length;
        out.push(
          ranked({
            id: `b:${b.id}`,
            kind: 'review_batch',
            at: b.submitted_at,
            title: `你先交了 ${n} 题：${titleOf(b.version)}`,
            detail: null,
            version: b.version,
            page: ref(titleOf(b.version)),
          }),
        );
        pushCollected(b.version, b.collected_at);
      }
      for (const r of db.all<ReviewRow>(`SELECT * FROM reviews WHERE page_id = ? AND state = 'submitted' ORDER BY version`, row.id)) {
        if (!attachedVersions.has(r.version) || !r.submitted_at) continue;
        const exact = reviewVerdict(r);
        if (exact) {
          const v = verdictOf(exact, type);
          out.push(
            ranked({
              id: `r:${r.id}`,
              kind: 'review_submitted',
              at: r.submitted_at,
              title: `你的结论：${v.label}（${titleOf(r.version)}）`,
              detail: r.comment ? r.comment : null,
              version: r.version,
              page: ref(titleOf(r.version)),
              verdict: v.verdict,
            }),
          );
        }
        pushCollected(r.version, r.collected_at);
      }
      if (row.archived_at) {
        out.push(
          ranked({
            id: `a:${row.id}:${row.archived_at}`,
            kind: 'page_archived',
            at: row.archived_at,
            title: `${noun}已归档：${row.title}`,
            detail: null,
            version: row.current_version,
            page: ref(row.title),
          }),
        );
      }
    }
  }

  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function encodeTimelineCursor(key: string): string {
  return Buffer.from(key, 'utf8').toString('base64url');
}

function decodeTimelineCursor(raw: string): string | null {
  try {
    const key = Buffer.from(raw, 'base64url').toString('utf8');
    return /^\d{4}-\d{2}-\d{2}T[^|]+\|\d+\|[^|]/.test(key) ? key : null;
  } catch {
    return null;
  }
}

export interface TimelineQuery {
  limit?: string;
  before?: string;
}

/** 解析 limit、before；写错时 400 invalid_request。 */
function parseQuery(deps: AppDeps, q: TimelineQuery): { limit: number; before: string | null } {
  let limit = TIMELINE_LIMIT_DEFAULT;
  if (q.limit !== undefined) {
    const n = /^\d{1,4}$/.test(q.limit) ? Number(q.limit) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > TIMELINE_LIMIT_MAX) {
      throw badRequest('invalid_request', `limit 要写 1 到 ${TIMELINE_LIMIT_MAX} 的整数`, { field: 'limit', docs: guideUrl(deps, 'project-timeline') });
    }
    limit = n;
  }
  let before: string | null = null;
  if (q.before !== undefined && q.before !== '') {
    before = decodeTimelineCursor(q.before);
    if (before === null) {
      throw badRequest('invalid_request', 'before 不是这个接口给的游标', {
        field: 'before',
        hint: '用上一次响应里的 next_cursor（网页接口是 nextCursor）原样传回来；从最新的开始看就不传 before',
        docs: guideUrl(deps, 'project-timeline'),
      });
    }
  }
  return { limit, before };
}

/** 只有事项有时间线。 */
function assertItem(deps: AppDeps, page: PageRow): void {
  const type = currentPageType(deps.db, page);
  if (type !== 'item') {
    throw badRequest('not_item', `这个页面现在是${PAGE_TYPE_NOUN[type]}，只有事项（type: item）有项目时间线`, {
      hint: '方案、汇报的经过看挂着它们的那件事项的时间线（front matter 的 item 指向的事项）',
      docs: guideUrl(deps, 'project-timeline'),
    });
  }
}

/** 一页时间线（新的在前）和下一页的游标。 */
export function projectTimeline(deps: AppDeps, page: PageRow, q: TimelineQuery): { events: TimelineEventDTO[]; nextCursor: string | null } {
  assertItem(deps, page);
  const { limit, before } = parseQuery(deps, q);
  const all = collect(deps, page);
  const newer = before === null ? all : all.filter((r) => r.key < before);
  const slice = newer.slice(Math.max(0, newer.length - limit)).reverse();
  const hasMore = newer.length > limit;
  const last = slice[slice.length - 1];
  return { events: slice.map((r) => r.event), nextCursor: hasMore && last ? encodeTimelineCursor(last.key) : null };
}

/** Agent API 的样子（snake_case；页面带完整链接）。 */
export function agentTimeline(deps: AppDeps, page: PageRow, q: TimelineQuery) {
  const { events, nextCursor } = projectTimeline(deps, page, q);
  return {
    events: events.map((e) => ({
      id: e.id,
      kind: e.kind,
      at: e.at,
      title: e.title,
      detail: e.detail,
      version: e.version,
      ...(e.state ? { state: e.state } : {}),
      ...(e.changed ? { changed: e.changed } : {}),
      ...(e.page ? { page: { ...e.page, url: pageUrl(deps, e.page.id) } } : {}),
      ...(e.verdict ? { verdict: e.verdict } : {}),
      ...(e.approval !== undefined ? { approval: agentApproval(e.approval) } : {}),
      ...(e.links ? { links: e.links } : {}),
    })),
    next_cursor: nextCursor,
    next:
      nextCursor === null
        ? '这是这件事项的全部记录（新的在前）。'
        : `还有更早的记录：GET /api/v1/pages/${page.slug ?? page.id}/timeline?before=${nextCursor}`,
  };
}
