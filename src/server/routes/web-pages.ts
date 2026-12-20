import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { currentUser, requireUser } from '../auth/session';
import { getOwnedAnnotation, getOwnedFolder, getOwnedPage, getOwnedSpace } from '../auth/access';
import { badRequest, notFound } from '../lib/errors';
import { readJson } from '../lib/validate';
import type {
  AnnotationResponse,
  MarkNotesSeenResponse,
  OkResponse,
  PageDetailResponse,
  PageListResponse,
  PageResponse,
  ProjectTimelineResponse,
  ReviewDTO,
  ReviewMutationResponse,
} from '../../shared/web-api';
import { isPageTypeFilter } from '../../shared/web-api';
import type { ReviewAnswers } from '../../shared/briefing/types';
import { archivePage, parsePositiveInt } from '../pages/common';
import { loadPageListItem } from '../pages/dto';
import { getPageDetail } from '../pages/detail';
import { isStatusFilter, listPagesForWeb } from '../pages/listing';
import { handOver, reopenReview, saveDraft, submitReview } from '../pages/review';
import { createAnnotation, deleteAnnotation, resolveAnnotation, updateAnnotation } from '../pages/annotations';
import { markNotesSeen, normalizeUpTo } from '../pages/notes';
import { projectTimeline } from '../pages/timeline';

const versionSchema = z.number().int().min(1);
const answerSchema = z.object({
  selected: z.array(z.string().max(200)).max(200).default([]),
  other: z.string().max(20_000).nullable().default(null),
  text: z.string().max(20_000).nullable().default(null),
  note: z.string().max(20_000).nullable().default(null),
  // 沿用第几版（只给界面用，不出现在给 Agent 的结果里）；zod 会剥掉没声明的键，要显式写上才存得下来
  carriedFrom: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
});
const answersSchema = z
  .record(z.string().max(200), answerSchema)
  .refine((v) => Object.keys(v).length <= 500, { message: '答案里的题目太多' });
const commentSchema = z.string().max(100_000).default('');
const kindSchema = z.enum(['comment', 'change_request', 'question']);

const draftSchema = z.object({ version: versionSchema, answers: answersSchema, comment: commentSchema });
const submitSchema = z.object({
  version: versionSchema,
  verdict: z.enum(['approve', 'revise', 'reject', 'not_mine', 'on_hold']),
  answers: answersSchema,
  comment: commentSchema,
});
const reopenSchema = z.object({ version: versionSchema });
const handOverSchema = z.object({
  version: versionSchema,
  ids: z.array(z.string().max(200)).min(1).max(500),
  answers: answersSchema,
  comment: commentSchema,
});
const anchorSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    block: z.string().min(1).max(50),
    section: z.string().max(500).nullable().default(null),
    quote: z.object({
      exact: z.string().min(1).max(4000),
      prefix: z.string().max(200).default(''),
      suffix: z.string().max(200).default(''),
    }),
  }),
  z.object({
    type: z.literal('block'),
    block: z.string().min(1).max(50),
    section: z.string().max(500).nullable().default(null),
  }),
]);
const createAnnotationSchema = z.object({ version: versionSchema, anchor: anchorSchema, kind: kindSchema, body: z.string().max(20_000) });
// pageVersion：页面所在的版本，传了且不是当前版本时 409 version_conflict；缓存的旧前端不传，不查（见 annotations.ts）
const updateAnnotationSchema = z.object({ kind: kindSchema.optional(), body: z.string().max(20_000).optional(), pageVersion: versionSchema.optional() });
const resolveSchema = z.object({ resolved: z.boolean(), pageVersion: versionSchema.optional() });
const moveSchema = z.object({ folderId: z.string().max(100).nullable() });
const notesSeenSchema = z.object({ upTo: z.string({ error: 'upTo 必须是字符串' }).max(100) });

/** DELETE 没有请求体，页面所在的版本放在查询参数 ?pageVersion= 里；不传（或为空）时不查。 */
function pageVersionQuery(value: string | undefined): number | undefined {
  const v = parsePositiveInt(value);
  if (v === null) throw badRequest('invalid_request', 'pageVersion 必须是正整数', { field: 'pageVersion' });
  return v;
}

/** 页面列表、页面详情、批阅草稿与提交、批注、移动归档恢复的网页接口（子项 B2）。 */
export function webPageRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db } = deps;

  app.get('/spaces/:spaceId/pages', requireUser, (c) => {
    const user = currentUser(c);
    const space = getOwnedSpace(db, user, c.req.param('spaceId'));
    const folderParam = c.req.query('folderId');
    let folder: string | null | undefined;
    if (folderParam === undefined || folderParam === '') folder = undefined;
    else if (folderParam === 'root') folder = null;
    else {
      const f = getOwnedFolder(db, user, folderParam);
      if (f.space_id !== space.id) throw notFound('folder_not_found', '目录不存在');
      folder = f.id;
    }
    const status = c.req.query('status') || 'all';
    if (!isStatusFilter(status)) {
      throw badRequest('invalid_request', 'status 只能是 all、pending、reviewed、collected、archived 之一', { field: 'status' });
    }
    const type = c.req.query('type') || 'all';
    if (!isPageTypeFilter(type)) {
      throw badRequest('invalid_request', 'type 只能是 plan、report、item、display 之一', { field: 'type', hint: '不传为全部' });
    }
    return c.json<PageListResponse>(listPagesForWeb(db, space.id, folder, status, type));
  });

  app.get('/pages/:pageId', requireUser, (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    const version = parsePositiveInt(c.req.query('version'));
    if (version === null) throw notFound('version_not_found', '版本号不合法');
    return c.json<PageDetailResponse>(getPageDetail(deps, page, version));
  });

  /** 事项的项目时间线（只读，从现有的版本、进展、挂着的方案汇报和批阅记录拼出来）。 */
  app.get('/pages/:pageId/timeline', requireUser, (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    return c.json<ProjectTimelineResponse>(projectTimeline(deps, page, { limit: c.req.query('limit'), before: c.req.query('before') }));
  });

  app.put('/pages/:pageId/review/draft', requireUser, async (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    const body = await readJson(c, draftSchema);
    const review = saveDraft(deps, page.id, { ...body, answers: body.answers as ReviewAnswers });
    return c.json<{ review: ReviewDTO }>({ review });
  });

  app.post('/pages/:pageId/review/submit', requireUser, async (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    const body = await readJson(c, submitSchema);
    return c.json<ReviewMutationResponse>(submitReview(deps, page.id, { ...body, answers: body.answers as ReviewAnswers }));
  });

  // 按题提交：先把答好的几题交给 Agent（见 shared/web-api.ts 的 HandOverRequest）
  app.post('/pages/:pageId/review/handover', requireUser, async (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    const body = await readJson(c, handOverSchema);
    return c.json<ReviewMutationResponse>(handOver(deps, page.id, { ...body, answers: body.answers as ReviewAnswers }));
  });

  app.post('/pages/:pageId/review/reopen', requireUser, async (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    const body = await readJson(c, reopenSchema);
    return c.json<ReviewMutationResponse>(reopenReview(deps, page.id, body));
  });

  app.post('/pages/:pageId/annotations', requireUser, async (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    const body = await readJson(c, createAnnotationSchema);
    return c.json<AnnotationResponse>({ annotation: createAnnotation(deps, page.id, body) }, 201);
  });

  app.patch('/annotations/:annotationId', requireUser, async (c) => {
    const annotation = getOwnedAnnotation(db, currentUser(c), c.req.param('annotationId'));
    const body = await readJson(c, updateAnnotationSchema);
    return c.json<AnnotationResponse>({ annotation: updateAnnotation(deps, annotation, body) });
  });

  app.delete('/annotations/:annotationId', requireUser, (c) => {
    const annotation = getOwnedAnnotation(db, currentUser(c), c.req.param('annotationId'));
    deleteAnnotation(deps, annotation, pageVersionQuery(c.req.query('pageVersion')));
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/annotations/:annotationId/resolve', requireUser, async (c) => {
    const annotation = getOwnedAnnotation(db, currentUser(c), c.req.param('annotationId'));
    const body = await readJson(c, resolveSchema);
    return c.json<AnnotationResponse>({ annotation: resolveAnnotation(deps, annotation, body.resolved, body.pageVersion) });
  });

  // 机主看到了 Agent 的回复和进展：upTo（前端显示出来的最新一条的 createdAt）及之前写的标为已看。不改页面状态和更新时间
  app.post('/pages/:pageId/notes/seen', requireUser, async (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    const body = await readJson(c, notesSeenSchema);
    const upTo = normalizeUpTo(body.upTo);
    if (upTo === null) {
      throw badRequest('invalid_request', 'upTo 不是合法的时间', { field: 'upTo', hint: '传显示出来的最新一条的 createdAt（ISO 8601）' });
    }
    return c.json<MarkNotesSeenResponse>({ unseen: markNotesSeen(deps, page.id, upTo) });
  });

  app.post('/pages/:pageId/move', requireUser, async (c) => {
    const user = currentUser(c);
    const page = getOwnedPage(db, user, c.req.param('pageId'));
    const body = await readJson(c, moveSchema);
    let folderId: string | null = null;
    if (body.folderId !== null) {
      const folder = getOwnedFolder(db, user, body.folderId);
      if (folder.space_id !== page.space_id) {
        throw badRequest('invalid_move', '只能移到同一个空间里的目录', { field: 'folderId' });
      }
      folderId = folder.id;
    }
    db.run('UPDATE pages SET folder_id = ?, updated_at = ? WHERE id = ?', folderId, deps.now().toISOString(), page.id);
    return c.json<PageResponse>({ page: loadPageListItem(db, page.id) });
  });

  app.post('/pages/:pageId/archive', requireUser, (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    archivePage(deps, page);
    return c.json<PageResponse>({ page: loadPageListItem(db, page.id) });
  });

  app.post('/pages/:pageId/restore', requireUser, (c) => {
    const page = getOwnedPage(db, currentUser(c), c.req.param('pageId'));
    if (page.archived_at) {
      db.run('UPDATE pages SET archived_at = NULL, updated_at = ? WHERE id = ?', deps.now().toISOString(), page.id);
    }
    return c.json<PageResponse>({ page: loadPageListItem(db, page.id) });
  });

  return app;
}
