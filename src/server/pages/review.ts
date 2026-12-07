/**
 * 网页上的批阅：保存草稿、提交（各种结论各自的规则；汇报一律按已阅存）、修改批阅。状态机见 CONTRACT.md 第 2 节。
 * 调用方先用 access.ts 确认页面属于当前用户。
 */
import type { AppDeps } from '../context';
import type { PageRow, ReviewRow } from '../auth/rows';
import { ApiError, badRequest, conflict } from '../lib/errors';
import { newId } from '../lib/ids';
import { unansweredRequired, validateAnswers } from '../../shared/briefing';
import { isQuickVerdict, type Decision, type ReviewAnswers, type Verdict } from '../../shared/briefing/types';
import type { ReviewDTO, ReviewMutationResponse } from '../../shared/web-api';
import { moveCarriedAnnotations } from './carry';
import { getPage, getPageVersion, getReview, parseAnswersJson, parseSource } from './common';
import { loadPageListItem, toReviewDTO } from './dto';
import { versionType } from './page-type';
import { storedVerdict } from './verdict';

export const COMMENT_MAX_CHARS = 10_000;

/** 只有当前版本可以批阅。 */
export function assertCurrentVersion(page: PageRow, version: number): void {
  if (version !== page.current_version) {
    throw conflict('version_conflict', `Agent 已经发布了第 ${page.current_version} 版，第 ${version} 版不能再修改`, {
      hint: '刷新页面查看最新版本',
      extra: { currentVersion: page.current_version },
    });
  }
}

export function assertNotSubmitted(review: ReviewRow | undefined): void {
  if (review?.state === 'submitted') {
    throw conflict('review_submitted', '这一版的批阅已经提交', { hint: '要改动请先点「修改批阅」' });
  }
}

function decisionsOf(deps: AppDeps, page: PageRow, version: number): Decision[] {
  const v = getPageVersion(deps.db, page.id, version);
  return v ? parseSource(deps, v.source_md).decisions : [];
}

function checkAnswers(decisions: Decision[], answers: ReviewAnswers, draft: boolean): void {
  const issues = validateAnswers(decisions, answers, { draft });
  if (issues.length > 0) {
    const first = issues[0]!;
    throw new ApiError(400, 'invalid_answers', first.message, { field: first.field, line: first.line, hint: first.hint, errors: issues });
  }
}

function checkComment(comment: string): void {
  if (comment.length > COMMENT_MAX_CHARS) {
    throw badRequest('invalid_request', `总评最多 ${COMMENT_MAX_CHARS} 个字`, { field: 'comment' });
  }
}

/** 插入或更新这一版的批阅行，返回最新的行。 */
function upsertReview(deps: AppDeps, page: PageRow, version: number, fields: Partial<ReviewRow>): ReviewRow {
  const { db } = deps;
  const now = deps.now().toISOString();
  const existing = getReview(db, page.id, version);
  const row: ReviewRow = {
    id: existing?.id ?? newId('rv'),
    page_id: page.id,
    version,
    state: 'draft',
    verdict: null,
    comment: '',
    answers: '{}',
    submitted_at: null,
    collected_at: null,
    collected_by_key_id: null,
    collected_by_key_name: null,
    ...existing,
    ...fields,
    updated_at: now,
  };
  db.run(
    `INSERT INTO reviews (id, page_id, version, state, verdict, comment, answers, updated_at, submitted_at, collected_at, collected_by_key_id, collected_by_key_name)
     VALUES (:id, :page_id, :version, :state, :verdict, :comment, :answers, :updated_at, :submitted_at, :collected_at, :collected_by_key_id, :collected_by_key_name)
     ON CONFLICT(page_id, version) DO UPDATE SET
       state = excluded.state, verdict = excluded.verdict, comment = excluded.comment, answers = excluded.answers,
       updated_at = excluded.updated_at, submitted_at = excluded.submitted_at`,
    { ...row },
  );
  return getReview(db, page.id, version)!;
}

export function saveDraft(
  deps: AppDeps,
  pageId: string,
  input: { version: number; answers: ReviewAnswers; comment: string },
): ReviewDTO {
  return deps.db.tx(() => {
    const page = getPage(deps.db, pageId)!;
    assertCurrentVersion(page, input.version);
    assertNotSubmitted(getReview(deps.db, page.id, input.version));
    checkComment(input.comment);
    checkAnswers(decisionsOf(deps, page, input.version), input.answers, true);
    const row = upsertReview(deps, page, input.version, {
      state: 'draft',
      answers: JSON.stringify(input.answers),
      comment: input.comment,
    });
    return toReviewDTO(row);
  });
}

export function submitReview(
  deps: AppDeps,
  pageId: string,
  input: { version: number; verdict: Verdict; answers: ReviewAnswers; comment: string },
): ReviewMutationResponse {
  const result = deps.db.tx(() => {
    const { db } = deps;
    const page = getPage(db, pageId)!;
    assertCurrentVersion(page, input.version);
    assertNotSubmitted(getReview(db, page.id, input.version));
    // 归档后 Agent 被告知不要再等（见 agent-api 的 archived）：提交了也没人来取，要先恢复
    if (page.archived_at) {
      throw conflict('page_archived', '页面已归档，恢复后才能提交批阅', { hint: '点页面上的「恢复」，或者在列表里恢复这个页面' });
    }
    checkComment(input.comment);
    // 汇报只有「已阅」：不管前端传的是什么结论（缓存的旧前端可能传 revise / reject）都按 approve 存，
    // 没有选择题，也不要求批注或总评；给 Agent 时换成 acknowledged（见 result.ts 的 agentVerdict）
    const report = versionType(db, page.id, input.version) === 'report';
    const verdict: Verdict = report ? 'approve' : input.verdict;
    const answers: ReviewAnswers = report ? {} : input.answers;
    const decisions = report ? [] : decisionsOf(deps, page, input.version);
    // 「不归我管，别跟了」「先放着」点一下就交出去：不要求作答，答了一半的题照草稿的规则查（多选可以少于下限）
    checkAnswers(decisions, answers, isQuickVerdict(verdict));
    // 更早版本上没随批阅提交过的批注跟着这一版提交（下面「要求修改至少一条批注」也算上它们）；提交不成功时随事务撤回
    moveCarriedAnnotations(deps, page);

    const hasComment = input.comment.trim().length > 0;
    if (verdict === 'approve') {
      const missing = unansweredRequired(decisions, answers);
      if (missing.length > 0) {
        const errors = missing.map((d) => ({
          code: 'required_unanswered',
          message: `必答题「${d.question}」还没有作答`,
          field: `answers.${d.id}`,
        }));
        throw new ApiError(400, 'required_unanswered', `还有 ${missing.length} 道必答题没有作答：${missing[0]!.question}`, {
          field: errors[0]!.field,
          errors,
        });
      }
    } else if (verdict === 'reject') {
      if (!hasComment) {
        throw badRequest('comment_required', '否决时请在总评里写明原因', { field: 'comment' });
      }
    } else if (verdict === 'revise') {
      const annotations =
        db.get<{ n: number }>('SELECT COUNT(*) AS n FROM annotations WHERE page_id = ? AND version = ?', page.id, input.version)?.n ?? 0;
      if (annotations === 0 && !hasComment) {
        throw badRequest('revise_needs_feedback', '要求修改时请至少写一条批注或总评，让 Agent 知道改什么', { field: 'comment' });
      }
    }

    const now = deps.now().toISOString();
    const row = upsertReview(deps, page, input.version, {
      state: 'submitted',
      ...storedVerdict(verdict, answers),
      comment: input.comment,
      submitted_at: now,
    });
    db.run(`UPDATE pages SET status = 'reviewed', updated_at = ? WHERE id = ?`, now, page.id);
    return { review: toReviewDTO(row), page: loadPageListItem(db, page.id) };
  });
  deps.events.emitReviewChanged(pageId);
  return result;
}

export function reopenReview(deps: AppDeps, pageId: string, input: { version: number }): ReviewMutationResponse {
  const result = deps.db.tx(() => {
    const { db } = deps;
    const page = getPage(db, pageId)!;
    assertCurrentVersion(page, input.version);
    const review = getReview(db, page.id, input.version);
    if (!review || review.state !== 'submitted') {
      throw conflict('review_not_submitted', '这一版的批阅还没有提交，不需要修改');
    }
    if (review.collected_at) {
      throw conflict('already_collected', 'Agent 已经取走了批阅结果，不能再修改', {
        hint: '想补充意见，请让 Agent 发布新版本',
      });
    }
    const now = deps.now().toISOString();
    // 记在 answers 里的结论（见 verdict.ts）随结论一起去掉
    const row = upsertReview(deps, page, input.version, {
      state: 'draft',
      verdict: null,
      answers: JSON.stringify(parseAnswersJson(review.answers)),
      submitted_at: null,
    });
    db.run(`UPDATE pages SET status = 'pending', updated_at = ? WHERE id = ?`, now, page.id);
    return { review: toReviewDTO(row), page: loadPageListItem(db, page.id) };
  });
  deps.events.emitReviewChanged(pageId);
  return result;
}
