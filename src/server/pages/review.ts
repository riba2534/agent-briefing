/**
 * 网页上的批阅：保存草稿、提交（各种结论各自的规则；汇报一律按已阅存）、修改批阅。状态机见 CONTRACT.md 第 2 节。
 * 调用方先用 access.ts 确认页面属于当前用户。
 */
import type { AppDeps } from '../context';
import type { PageRow, ReviewRow } from '../auth/rows';
import { ApiError, badRequest, conflict } from '../lib/errors';
import { newId } from '../lib/ids';
import { unansweredRequired, validateAnswers } from '../../shared/briefing';
import { canHandOver, isMinor } from '../../shared/briefing/answers';
import { isLiveType, isQuickVerdict, PAGE_TYPE_NOUN, type Decision, type DecisionAnswer, type ReviewAnswers, type Verdict } from '../../shared/briefing/types';
import type { ReviewDTO, ReviewMutationResponse } from '../../shared/web-api';
import { decisionsOfVersion, handedOver, listBatches, toHandoverDTO, withHandedOver } from './batches';
import { moveCarriedAnnotations } from './carry';
import { getPage, getReview, parseAnswersJson } from './common';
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

/**
 * 活页（事项、展示页）不批阅：存草稿、提交、按题提交、撤回、写批注都拒绝。缓存的旧前端会把活页当成方案显示，
 * 这里挡住，活页就不会被提交、变成已批阅或回到待处理。
 */
export function assertReviewable(deps: AppDeps, page: PageRow, version: number): void {
  const type = versionType(deps.db, page.id, version);
  if (!isLiveType(type)) return;
  throw badRequest('not_reviewable', `这是${PAGE_TYPE_NOUN[type]}，不用批阅，也不能写批注`, {
    hint: '刷新页面；需要你拍板的事 Agent 会另发方案，挂在这件事下面',
  });
}

export function assertNotSubmitted(review: ReviewRow | undefined): void {
  if (review?.state === 'submitted') {
    throw conflict('review_submitted', '这一版的批阅已经提交', { hint: '要改动请先点「修改批阅」' });
  }
}

/** 这一版的选择题（按版本缓存在进程内，见 batches.ts 的 decisionsOfVersion；自动保存草稿不用每次都解析一遍原文）。 */
function decisionsOf(deps: AppDeps, page: PageRow, version: number): Decision[] {
  return [...decisionsOfVersion(deps.db, page.id, version).values()];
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
    assertReviewable(deps, page, input.version);
    assertNotSubmitted(getReview(deps.db, page.id, input.version));
    checkComment(input.comment);
    checkAnswers(decisionsOf(deps, page, input.version), input.answers, true);
    // 已经交给 Agent 的题锁住：按交出去的答案存，不按前端传的（缓存的旧前端、别的设备上没刷新的页面都可能还在改它）
    const answers = withHandedOver(input.answers, handedOver(deps.db, page.id, input.version));
    const row = upsertReview(deps, page, input.version, {
      state: 'draft',
      answers: JSON.stringify(answers),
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
    assertReviewable(deps, page, input.version);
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
    // 按题提交过的题锁住：整页结论只管其余的题，这几题按交出去的答案存（前端传来的可能是旧的）
    const held = report ? new Map() : handedOver(deps.db, page.id, input.version);
    const answers: ReviewAnswers = report ? {} : withHandedOver(input.answers, held);
    const decisions = report ? [] : decisionsOf(deps, page, input.version);
    // 「不归我管，别跟了」「先放着」点一下就交出去：不要求作答，答了一半的题照草稿的规则查（多选可以少于下限）
    checkAnswers(decisions, answers, isQuickVerdict(verdict));
    // 更早版本上没随批阅提交过的批注跟着这一版提交（下面「要求修改至少一条批注」也算上它们）；提交不成功时随事务撤回
    moveCarriedAnnotations(deps, page);

    const hasComment = input.comment.trim().length > 0;
    if (verdict === 'approve') {
      // 已经交给 Agent 的题算答了（只写了备注、没选的也是：用户已经对它表过态，而且锁住改不了）
      const missing = unansweredRequired(decisions, answers).filter((d) => !held.has(d.id));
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
    return { review: toReviewDTO(row), page: loadPageListItem(db, page.id), ...handoverField(deps, page, input.version, held) };
  });
  deps.events.emitReviewChanged(pageId);
  return result;
}

/** 提交、撤回的响应里的 handover：这一版没有按题提交过时不带（和以前的响应一样）。 */
function handoverField(deps: AppDeps, page: PageRow, version: number, held = handedOver(deps.db, page.id, version)): Pick<ReviewMutationResponse, 'handover'> {
  const dto = toHandoverDTO(deps.db, page.id, version, held);
  return dto ? { handover: dto } : {};
}

/** 交出去的答案只留题目本身的内容：去掉沿用标记（只给界面用）。 */
function frozenAnswer(a: DecisionAnswer): DecisionAnswer {
  return { selected: [...a.selected], other: a.other ?? null, text: a.text ?? null, note: a.note ?? null };
}

/**
 * 按题提交：先把 ids 这几题交给 Agent（一批），其余的留着以后再批。规则见 shared/web-api.ts 的 HandOverRequest。
 * 草稿（answers、comment）一起存下；批注和总评不随这一批交出。
 */
export function handOver(
  deps: AppDeps,
  pageId: string,
  input: { version: number; ids: string[]; answers: ReviewAnswers; comment: string },
): ReviewMutationResponse {
  const result = deps.db.tx(() => {
    const { db } = deps;
    const page = getPage(db, pageId)!;
    assertCurrentVersion(page, input.version);
    assertReviewable(deps, page, input.version);
    assertNotSubmitted(getReview(db, page.id, input.version));
    if (page.archived_at) {
      throw conflict('page_archived', '页面已归档，恢复后才能提交批阅', { hint: '点页面上的「恢复」，或者在列表里恢复这个页面' });
    }
    if (versionType(db, page.id, input.version) === 'report') {
      throw badRequest('handover_not_allowed', '汇报没有选择题，不能按题提交', { hint: '看完点「已阅」' });
    }
    checkComment(input.comment);
    const decisions = decisionsOf(deps, page, input.version);
    if (decisions.length < 2) {
      throw badRequest('handover_not_allowed', '这一版只有一道题，不用按题提交', { hint: '直接给整页结论' });
    }
    checkAnswers(decisions, input.answers, true);
    const held = handedOver(deps.db, page.id, input.version);
    const ids = [...new Set(input.ids)];
    if (ids.length === 0) throw badRequest('invalid_request', '没有要交的题', { field: 'ids' });
    const picked: ReviewAnswers = {};
    for (const id of ids) {
      const d = decisions.find((x) => x.id === id);
      if (!d) throw badRequest('invalid_request', `没有 id 为「${id}」的选择题`, { field: 'ids' });
      if (held.has(id)) {
        throw conflict('already_handed_over', `「${d.question}」已经交给 Agent 了`, { hint: '可能在别的设备上刚交过，刷新页面后再交', field: `answers.${id}` });
      }
      const a = Object.hasOwn(input.answers, id) ? input.answers[id] : undefined;
      if (!a || !canHandOver(d, a)) {
        throw badRequest('handover_unanswered', `「${d.question}」还没有作答，不能交`, { hint: '先作答或写备注，再交', field: `answers.${id}` });
      }
      picked[id] = frozenAnswer(a);
    }
    // 交出去的答案按提交的规则查（多选要够下限）
    checkAnswers(decisions, picked, false);
    if (decisions.every((d) => held.has(d.id) || Object.hasOwn(picked, d.id))) {
      throw badRequest('handover_all', '这样所有题都交了，请直接给整页结论', { hint: '点「同意并提交」或其他结论，整页结论只管还没交的题' });
    }
    // 和网页上的规则一样：交完至少还要剩一道主要的题。只剩细项时直接给整页结论（细项不改就按推荐办）；缓存的旧前端、直接调接口也走这条
    if (decisions.filter((d) => !isMinor(d)).every((d) => held.has(d.id) || Object.hasOwn(picked, d.id))) {
      throw badRequest('handover_all', '这样主要的题都交了，只剩细项，请直接给整页结论', {
        hint: '点「同意并提交」或其他结论：没展开的细项按推荐办，整页结论只管还没交的题',
      });
    }

    const now = deps.now().toISOString();
    upsertReview(deps, page, input.version, {
      state: 'draft',
      answers: JSON.stringify(withHandedOver({ ...input.answers, ...picked }, held)),
      comment: input.comment,
    });
    const seq = (db.get<{ n: number | null }>('SELECT MAX(seq) AS n FROM review_batches WHERE page_id = ? AND version = ?', page.id, input.version)?.n ?? 0) + 1;
    db.run(
      'INSERT INTO review_batches (id, page_id, version, seq, answers, submitted_at) VALUES (?, ?, ?, ?, ?, ?)',
      newId('rb'),
      page.id,
      input.version,
      seq,
      JSON.stringify(picked),
      now,
    );
    db.run('UPDATE pages SET updated_at = ? WHERE id = ?', now, page.id);
    return { review: toReviewDTO(getReview(db, page.id, input.version)!), page: loadPageListItem(db, page.id), ...handoverField(deps, page, input.version) };
  });
  deps.events.emitReviewChanged(pageId);
  return result;
}

export function reopenReview(deps: AppDeps, pageId: string, input: { version: number }): ReviewMutationResponse {
  const result = deps.db.tx(() => {
    const { db } = deps;
    const page = getPage(db, pageId)!;
    assertCurrentVersion(page, input.version);
    assertReviewable(deps, page, input.version);
    const review = getReview(db, page.id, input.version);
    // 撤回这一版 Agent 还没取走的全部：整页结论和按题提交的几批。和 Agent 取走在同一把写锁下（事务），只会有一方成功
    const batches = listBatches(db, page.id, input.version);
    const open = batches.filter((b) => b.collected_at === null);
    const submitted = review?.state === 'submitted';
    if (!submitted && open.length === 0) {
      if (batches.length > 0) {
        throw conflict('already_collected', 'Agent 已经取走了先交的几题，不能再撤回', { hint: '想改的话，直接告诉 Agent，或者等它发布新版本' });
      }
      throw conflict('review_not_submitted', '这一版的批阅还没有提交，不需要修改');
    }
    if (submitted && review.collected_at) {
      throw conflict('already_collected', 'Agent 已经取走了批阅结果，不能再修改', {
        hint: '想补充意见，请让 Agent 发布新版本',
      });
    }
    const now = deps.now().toISOString();
    for (const b of open) db.run('DELETE FROM review_batches WHERE id = ?', b.id);
    // 记在 answers 里的结论（见 verdict.ts）随结论一起去掉
    const row = submitted
      ? upsertReview(deps, page, input.version, {
          state: 'draft',
          verdict: null,
          answers: JSON.stringify(parseAnswersJson(review.answers)),
          submitted_at: null,
        })
      : (review ?? upsertReview(deps, page, input.version, {}));
    db.run(`UPDATE pages SET status = 'pending', updated_at = ? WHERE id = ?`, now, page.id);
    return { review: toReviewDTO(row), page: loadPageListItem(db, page.id), ...handoverField(deps, page, input.version) };
  });
  deps.events.emitReviewChanged(pageId);
  return result;
}
