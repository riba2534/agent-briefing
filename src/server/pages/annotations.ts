/**
 * 网页上的批注：只能在当前版本、批阅未提交时增删改（从更早版本带进当前版本、还没搬的也可以改和删，见 carry.ts）；
 * 「上一版的批注」可以标为已解决 / 取消。改、删、标为已解决带了页面所在的版本（pageVersion）时，先查它是不是当前版本。
 * 调用方先用 access.ts 确认页面或批注属于当前用户。
 */
import type { AppDeps } from '../context';
import type { AnnotationRow, PageRow } from '../auth/rows';
import { badRequest, conflict, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { charCount } from '../../shared/briefing/issues';
import type { AnnotationAnchor, AnnotationKind } from '../../shared/briefing/types';
import { ANNOTATION_BODY_MAX } from '../../shared/review';
import type { AnnotationDTO } from '../../shared/web-api';
import { pageCarry, type PageCarry } from './carry';
import { getPage, getPageVersion, getReview, parseSource } from './common';
import { toAnnotationDTO } from './dto';
import { assertCurrentVersion, assertNotSubmitted, assertReviewable } from './review';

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

/**
 * 请求带了页面所在的版本（pageVersion）时，它必须是当前版本：页面停在旧版本、Agent 已经发了新版本时，
 * 改、删、标为已解决都按版本冲突处理，不管这条批注写在哪一版、是不是从更早版本带过来的，和新建批注、存草稿、提交一致
 * （只看批注本身的话，没提交过的批注都等着带进新版本，从旧页面上也改得动）。不传（缓存的旧前端）时不查。
 */
function assertPageVersion(page: PageRow, pageVersion: number | undefined): void {
  if (pageVersion !== undefined) assertCurrentVersion(page, pageVersion);
}

/**
 * 已有的批注能不能改、删：写在当前版本的照上面的规则；还没随批阅提交、等着带进当前版本的，
 * 看当前版本的批阅提交了没有。返回页面的批注上下文，用来按详情里的样子给 DTO。
 */
function assertRowEditable(deps: AppDeps, page: PageRow, annotation: AnnotationRow): PageCarry {
  const carry = pageCarry(deps, page);
  if (carry.awaitsCarry(annotation)) assertNotSubmitted(getReview(deps.db, page.id, page.current_version));
  else assertEditable(deps, page, annotation.version);
  return carry;
}

/**
 * 在事务里按 id 重新读一次批注行：路由先读出行再等请求体，这段时间里批注可能已经随提交搬到别的版本、被取走或删掉，
 * 不能拿那份旧行判断能不能改。
 */
function freshRow(deps: AppDeps, annotation: AnnotationRow): AnnotationRow {
  const row = deps.db.get<AnnotationRow>('SELECT * FROM annotations WHERE id = ?', annotation.id);
  if (!row) throw notFound('annotation_not_found', '批注不存在');
  return row;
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
    assertReviewable(deps, page, input.version);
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
    return toAnnotationDTO(row, { submitted: false });
  });
}

export function updateAnnotation(
  deps: AppDeps,
  stale: AnnotationRow,
  input: { kind?: AnnotationKind; body?: string; pageVersion?: number },
): AnnotationDTO {
  return deps.db.tx(() => {
    const annotation = freshRow(deps, stale);
    const page = getPage(deps.db, annotation.page_id)!;
    assertPageVersion(page, input.pageVersion);
    assertReviewable(deps, page, page.current_version);
    const carry = assertRowEditable(deps, page, annotation);
    const body = input.body === undefined ? annotation.body : checkBody(input.body);
    const kind = input.kind ?? annotation.kind;
    const now = deps.now().toISOString();
    // 带进来、还没搬的批注只改内容，提交当前版本时统一搬
    deps.db.run('UPDATE annotations SET body = ?, kind = ?, updated_at = ? WHERE id = ?', body, kind, now, annotation.id);
    return carry.dto({ ...annotation, body, kind, updated_at: now });
  });
}

export function deleteAnnotation(deps: AppDeps, stale: AnnotationRow, pageVersion?: number): void {
  deps.db.tx(() => {
    const annotation = freshRow(deps, stale);
    const page = getPage(deps.db, annotation.page_id)!;
    assertPageVersion(page, pageVersion);
    assertReviewable(deps, page, page.current_version);
    assertRowEditable(deps, page, annotation);
    deps.db.run('DELETE FROM annotations WHERE id = ?', annotation.id);
  });
}

/**
 * 「上一版的批注」标为已解决 / 取消。只允许更早版本上的批注；那一版的批阅已被取走也可以，
 * 这是用户在整理自己的意见，不影响 Agent 已经拿到的结果。带了 pageVersion 时页面也要在当前版本：
 * 这个操作在最新版本的侧栏里做，页面停在旧版本时还看不到 Agent 在新版本里对这条批注的回复。
 */
export function resolveAnnotation(deps: AppDeps, stale: AnnotationRow, resolved: boolean, pageVersion?: number): AnnotationDTO {
  return deps.db.tx(() => {
    const annotation = freshRow(deps, stale);
    const page = getPage(deps.db, annotation.page_id)!;
    assertPageVersion(page, pageVersion);
    assertReviewable(deps, page, page.current_version);
    if (annotation.version >= page.current_version) {
      throw conflict('annotation_not_previous', '只有上一版（更早版本）的批注可以标为已解决', {
        hint: '当前版本的批注可以直接修改或删除',
      });
    }
    const status = resolved ? 'resolved' : 'open';
    const now = deps.now().toISOString();
    deps.db.run('UPDATE annotations SET status = ?, updated_at = ? WHERE id = ?', status, now, annotation.id);
    return pageCarry(deps, page).dto({ ...annotation, status, updated_at: now });
  });
}
