/**
 * 数据库行 → 网页接口 DTO（src/shared/web-api.ts）。
 */
import type { Db } from '../db/db';
import type { AnnotationRow, PageRow, ReviewRow } from '../auth/rows';
import { isQuickVerdict, type AnnotationAnchor, type PageType } from '../../shared/briefing/types';
import type { AnnotationDTO, AnnotationPlacement, PageHandoverSummaryDTO, PageListItemDTO, PageNotesSummaryDTO, ReviewDTO } from '../../shared/web-api';
import { handoverSummaries } from './batches';
import { effectiveStatus, parseAnswersJson, parseStoredAnchor } from './common';
import { pageNotesSummary } from './notes';
import { versionFields } from './version-fields';
import { currentPageType } from './page-type';
import { reviewVerdict } from './verdict';

/** 页面行加上所在目录路径、当前版本的必答数、来源 key 和发布时间。 */
export interface PageListRow extends PageRow {
  folder_path: string | null;
  required_count: number;
  key_name: string | null;
  /** 当前版本的发布时间（page_versions.created_at）。 */
  published_at: string;
}

/** 列表查询的 SELECT 部分；调用方在后面接 WHERE / ORDER BY。 */
export const PAGE_LIST_SELECT = `
SELECT p.*, f.path AS folder_path, v.required_count AS required_count, v.key_name AS key_name, v.created_at AS published_at
FROM pages p
LEFT JOIN folders f ON f.id = p.folder_id
JOIN page_versions v ON v.page_id = p.id AND v.version = p.current_version`;

/**
 * type 不传时按当前版本查（见 page-type.ts）；notes 不传时查这一个页面的回复和进展摘要
 * （列表一次查好整屏的传进来，见 notes.ts 的 noteSummaries）；handover（按题提交的「已交 6/9」）同理，见 batches.ts。
 */
export function toPageListItem(
  db: Db,
  row: PageListRow,
  type: PageType = currentPageType(db, row),
  notes: PageNotesSummaryDTO | null = pageNotesSummary(db, row.id),
  handover: PageHandoverSummaryDTO | null = handoverSummaries(db, [row]).get(row.id) ?? null,
): PageListItemDTO {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    status: effectiveStatus(row),
    version: row.current_version,
    folderId: row.folder_id,
    path: row.folder_path ?? '/',
    requiredCount: row.required_count,
    keyName: row.key_name,
    updatedAt: row.updated_at,
    publishedAt: row.published_at,
    type,
    ...(type === 'item' ? itemStateField(db, row) : {}),
    ...(type === 'plan' ? planApprovalField(db, row) : {}),
    notes,
    ...(handover ? { handover } : {}),
  };
}

/** 事项的列表项带上 state（看板之外的列表上显示事项的状态）；读不出来时不带。 */
function itemStateField(db: Db, row: PageListRow): Pick<PageListItemDTO, 'state'> {
  const state = versionFields(db, row.id, row.current_version).state;
  return state ? { state } : {};
}

/** 方案的列表项带上审批信息（待处理列表上显示动作、风险、谁去做）；没写时不带。 */
function planApprovalField(db: Db, row: PageListRow): Pick<PageListItemDTO, 'approval'> {
  const approval = versionFields(db, row.id, row.current_version).approval;
  return approval ? { approval } : {};
}

export function loadPageListItem(db: Db, pageId: string): PageListItemDTO {
  const row = db.get<PageListRow>(`${PAGE_LIST_SELECT} WHERE p.id = ?`, pageId);
  if (!row) throw new Error(`页面 ${pageId} 不存在`);
  return toPageListItem(db, row);
}

export function toReviewDTO(row: ReviewRow): ReviewDTO {
  const exact = reviewVerdict(row);
  return {
    id: row.id,
    version: row.version,
    state: row.state,
    verdict: row.verdict,
    comment: row.comment,
    answers: parseAnswersJson(row.answers),
    updatedAt: row.updated_at,
    submittedAt: row.submitted_at,
    collectedAt: row.collected_at,
    collectedByKeyName: row.collected_by_key_name,
    ...(isQuickVerdict(exact) ? { exactVerdict: exact } : {}),
  };
}

/**
 * 批注行 → DTO。fromVersion / placement 取 anchor 里记的 carried（没有时 fromVersion 等于行的版本、placement 为 null）。
 * 从更早版本带进当前版本、还没搬的批注由 carry.ts 传入 view 覆盖所属版本、锚点和定位方式。
 */
export function toAnnotationDTO(
  row: AnnotationRow,
  view: { submitted: boolean; version?: number; anchor?: AnnotationAnchor; placement?: AnnotationPlacement | null },
): AnnotationDTO {
  const { anchor, carried } = parseStoredAnchor(row.anchor);
  return {
    id: row.id,
    version: view.version ?? row.version,
    anchor: view.anchor ?? anchor,
    kind: row.kind,
    body: row.body,
    status: row.status,
    agentReply: row.agent_reply,
    agentReplyVersion: row.agent_reply_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    fromVersion: carried?.fromVersion ?? row.version,
    placement: view.placement !== undefined ? view.placement : (carried?.placement ?? null),
    submitted: view.submitted,
  };
}
