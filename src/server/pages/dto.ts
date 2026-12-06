/**
 * 数据库行 → 网页接口 DTO（src/shared/web-api.ts）。
 */
import type { Db } from '../db/db';
import type { AnnotationRow, PageRow, ReviewRow } from '../auth/rows';
import type { AnnotationDTO, PageListItemDTO, ReviewDTO } from '../../shared/web-api';
import { effectiveStatus, parseAnchorJson, parseAnswersJson } from './common';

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

export function toPageListItem(row: PageListRow): PageListItemDTO {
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
  };
}

export function loadPageListItem(db: Db, pageId: string): PageListItemDTO {
  const row = db.get<PageListRow>(`${PAGE_LIST_SELECT} WHERE p.id = ?`, pageId);
  if (!row) throw new Error(`页面 ${pageId} 不存在`);
  return toPageListItem(row);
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

export function toAnnotationDTO(row: AnnotationRow): AnnotationDTO {
  return {
    id: row.id,
    version: row.version,
    anchor: parseAnchorJson(row.anchor),
    kind: row.kind,
    body: row.body,
    status: row.status,
    agentReply: row.agent_reply,
    agentReplyVersion: row.agent_reply_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // 过渡实现：子项 C 按批阅状态和带过来的信息填
    fromVersion: row.version,
    placement: null,
    submitted: false,
  };
}
