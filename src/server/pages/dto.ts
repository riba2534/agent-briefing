/**
 * 数据库行 → 网页接口 DTO（src/shared/web-api.ts）。
 */
import type { Db } from '../db/db';
import type { AnnotationRow, PageRow, ReviewRow } from '../auth/rows';
import type { AnnotationAnchor, PageType } from '../../shared/briefing/types';
import type { AnnotationDTO, AnnotationPlacement, PageListItemDTO, PageNotesSummaryDTO, ReviewDTO } from '../../shared/web-api';
import { effectiveStatus, parseAnswersJson, parseStoredAnchor } from './common';
import { pageNotesSummary } from './notes';
import { currentPageType } from './page-type';

/** 页面行加上所在目录路径、当前版本的必答数和来源 key。 */
export interface PageListRow extends PageRow {
  folder_path: string | null;
  required_count: number;
  key_name: string | null;
}

/** 列表查询的 SELECT 部分；调用方在后面接 WHERE / ORDER BY。 */
export const PAGE_LIST_SELECT = `
SELECT p.*, f.path AS folder_path, v.required_count AS required_count, v.key_name AS key_name
FROM pages p
LEFT JOIN folders f ON f.id = p.folder_id
JOIN page_versions v ON v.page_id = p.id AND v.version = p.current_version`;

/**
 * type 不传时按当前版本查（见 page-type.ts）；notes 不传时查这一个页面的回复和进展摘要
 * （列表一次查好整屏的传进来，见 notes.ts 的 noteSummaries）。
 */
export function toPageListItem(
  db: Db,
  row: PageListRow,
  type: PageType = currentPageType(db, row),
  notes: PageNotesSummaryDTO | null = pageNotesSummary(db, row.id),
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
    type,
    notes,
  };
}

export function loadPageListItem(db: Db, pageId: string): PageListItemDTO {
  const row = db.get<PageListRow>(`${PAGE_LIST_SELECT} WHERE p.id = ?`, pageId);
  if (!row) throw new Error(`页面 ${pageId} 不存在`);
  return toPageListItem(db, row);
}

export function toReviewDTO(row: ReviewRow): ReviewDTO {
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
