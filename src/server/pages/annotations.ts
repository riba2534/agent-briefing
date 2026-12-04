/**
 * 网页上的批注：只能在当前版本、批阅未提交时增删改；「上一版的批注」可以标为已解决 / 取消。
 * 调用方先用 access.ts 确认页面或批注属于当前用户。
 */
import type { AppDeps } from '../context';
import type { AnnotationRow, PageRow } from '../auth/rows';
import { badRequest, conflict } from '../lib/errors';
import { newId } from '../lib/ids';
import { charCount } from '../../shared/briefing/issues';
import type { AnnotationAnchor, AnnotationKind } from '../../shared/briefing/types';
import { ANNOTATION_BODY_MAX } from '../../shared/review';
import type { AnnotationDTO } from '../../shared/web-api';
import { getPage, getPageVersion, getReview, parseSource } from './common';
import { toAnnotationDTO } from './dto';
import { assertCurrentVersion, assertNotSubmitted } from './review';

function checkBody(body: string): string {
  const text = body.trim();
  const chars = charCount(text);
  if (chars < 1 || chars > ANNOTATION_BODY_MAX) {
    throw badRequest('invalid_request', `批注内容要在 1–${ANNOTATION_BODY_MAX} 个字之间`, { field: 'body' });
  }
  return text;
}

function assertEditable(deps: AppDeps, page: PageRow, version: number): void {
  assertCurrentVersion(page, version);
  assertNotSubmitted(getReview(deps.db, page.id, version));
}

/** block 必须是这一版解析出的块；section 以服务端解析结果为准。 */
function resolveAnchor(deps: AppDeps, page: PageRow, version: number, anchor: AnnotationAnchor): AnnotationAnchor {
  const v = getPageVersion(deps.db, page.id, version);
  const block = v ? parseSource(deps, v.source_md).blocks.find((b) => b.id === anchor.block) : undefined;
  if (!block) {
    throw badRequest('invalid_anchor', `第 ${version} 版里没有块 ${anchor.block}`, { field: 'anchor.block' });
  }
  return anchor.type === 'text'
    ? { type: 'text', block: block.id, section: block.section, quote: anchor.quote }
    : { type: 'block', block: block.id, section: block.section };
}

export function createAnnotation(
  deps: AppDeps,
  pageId: string,
  input: { version: number; anchor: AnnotationAnchor; kind: AnnotationKind; body: string },
): AnnotationDTO {
  return deps.db.tx(() => {
    const page = getPage(deps.db, pageId)!;
    assertEditable(deps, page, input.version);
    const body = checkBody(input.body);
    const anchor = resolveAnchor(deps, page, input.version, input.anchor);
    const now = deps.now().toISOString();
    const row: AnnotationRow = {
      id: newId('an'),
      page_id: page.id,
      version: input.version,
      anchor: JSON.stringify(anchor),
      kind: input.kind,
      body,
      status: 'open',
      agent_reply: null,
      agent_reply_version: null,
      created_at: now,
      updated_at: now,
    };
    deps.db.run(
      `INSERT INTO annotations (id, page_id, version, anchor, kind, body, status, agent_reply, agent_reply_version, created_at, updated_at)
       VALUES (:id, :page_id, :version, :anchor, :kind, :body, :status, :agent_reply, :agent_reply_version, :created_at, :updated_at)`,
      { ...row },
    );
    return toAnnotationDTO(row);
  });
}

export function updateAnnotation(
  deps: AppDeps,
  annotation: AnnotationRow,
  input: { kind?: AnnotationKind; body?: string },
): AnnotationDTO {
  return deps.db.tx(() => {
    const page = getPage(deps.db, annotation.page_id)!;
    assertEditable(deps, page, annotation.version);
    const body = input.body === undefined ? annotation.body : checkBody(input.body);
    const kind = input.kind ?? annotation.kind;
    const now = deps.now().toISOString();
    deps.db.run('UPDATE annotations SET body = ?, kind = ?, updated_at = ? WHERE id = ?', body, kind, now, annotation.id);
    return toAnnotationDTO({ ...annotation, body, kind, updated_at: now });
  });
}

export function deleteAnnotation(deps: AppDeps, annotation: AnnotationRow): void {
  deps.db.tx(() => {
    const page = getPage(deps.db, annotation.page_id)!;
    assertEditable(deps, page, annotation.version);
    deps.db.run('DELETE FROM annotations WHERE id = ?', annotation.id);
  });
}

/**
 * 「上一版的批注」标为已解决 / 取消。只允许更早版本上的批注；那一版的批阅已被取走也可以，
 * 这是用户在整理自己的意见，不影响 Agent 已经拿到的结果。
 */
export function resolveAnnotation(deps: AppDeps, annotation: AnnotationRow, resolved: boolean): AnnotationDTO {
  return deps.db.tx(() => {
    const page = getPage(deps.db, annotation.page_id)!;
    if (annotation.version >= page.current_version) {
      throw conflict('annotation_not_previous', '只有上一版（更早版本）的批注可以标为已解决', {
        hint: '当前版本的批注可以直接修改或删除',
      });
    }
    const status = resolved ? 'resolved' : 'open';
    const now = deps.now().toISOString();
    deps.db.run('UPDATE annotations SET status = ?, updated_at = ? WHERE id = ?', status, now, annotation.id);
    return toAnnotationDTO({ ...annotation, status, updated_at: now });
  });
}
