/**
 * Agent 发布页面：建页（POST）和发布新版本（PUT），含 dry_run、slug 重放、目录自动创建、
 * replies 写回批注、状态机（新版本 → pending，已归档的取消归档）。
 */
import type { AppDeps, ApiKeyContext } from '../context';
import type { Db } from '../db/db';
import type { PageRow, ReviewBatchRow, ReviewRow } from '../auth/rows';
import { ensureFolderPath, findFolderByPath, folderPath } from '../folders';
import { ApiError, badRequest, conflict } from '../lib/errors';
import { newId, sha256Hex } from '../lib/ids';
import { normalizeFolderPath } from '../../shared/folder-path';
import { parseBriefing } from '../../shared/briefing';
import { pageTypeOf } from '../../shared/briefing/front-matter';
import {
  SLUG_RE,
  type AnnotationReply,
  type BriefingIssue,
  type CommentReply,
  type Decision,
  type DecisionType,
  type PageType,
} from '../../shared/briefing/types';
import type { PublishInput } from './body';
import { latestBatchNo } from './batches';
import { getPage, getPageVersion, getReview, pageRef, pageSummary, pageUrl, reportCollectHint } from './common';
import { applyCommentReplies } from './notes';
import { rememberPageType, reportTypeField, versionType } from './page-type';
import { agentVerdict } from './result';
import { reviewVerdict } from './verdict';
import { guideUrl } from '../context';

export interface DecisionSummary {
  id: string;
  type: DecisionType;
  options: string[];
  recommended: string[];
}

/** 校验通过、准备写库的一次发布。 */
export interface PreparedPublish {
  source: string;
  contentHash: string;
  /** 这一版的类型（front matter 的 type）。 */
  type: PageType;
  title: string;
  summary: string;
  /** front matter 或 JSON 里写了 path。 */
  pathSpecified: boolean;
  folder: { path: string; segments: string[] };
  slug: string | null;
  /** front matter 的 replies 里回复批注的项。 */
  replies: AnnotationReply[];
  /** front matter 的 replies 里回复总评的项（写进 agent_notes，见 notes.ts）。 */
  commentReplies: CommentReply[];
  decisions: DecisionSummary[];
  decisionCount: number;
  requiredCount: number;
  /** 解析器给出的警告。 */
  warnings: BriefingIssue[];
}

/** front matter 里某个字段所在的行号（整份源文件，从 1 开始）；找不到返回 undefined。 */
function frontMatterLine(source: string, key: string): number | undefined {
  const lines = source.split('\n');
  if (lines[0]?.trim() !== '---') return undefined;
  const re = new RegExp(`^${key}\\s*:`);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '---') return undefined;
    if (re.test(line)) return i + 1;
  }
  return undefined;
}

function summarizeDecision(d: Decision): DecisionSummary {
  return { id: d.id, type: d.type, options: d.options.map((o) => o.id), recommended: [...d.recommended] };
}

/** 解析并校验 Markdown，规范化 path 和 slug。不合法时抛 400。 */
export function preparePublish(deps: AppDeps, input: PublishInput): PreparedPublish {
  const parsed = parseBriefing(input.source, { docsUrl: guideUrl(deps) });
  if (parsed.errors.length > 0 || !parsed.frontMatter) {
    const errors: BriefingIssue[] = parsed.errors.length
      ? parsed.errors
      : [
          {
            code: 'missing_field',
            message: '缺少 front matter',
            line: 1,
            hint: '文件开头写 ---，下一行起写 title: 和 summary:，再用 --- 结束',
            docs: guideUrl(deps, 'format'),
          },
        ];
    const first = errors[0]!;
    const { code, message, ...rest } = first;
    throw new ApiError(400, code, message, { ...rest, errors, extra: { warnings: parsed.warnings } });
  }
  const fm = parsed.frontMatter;
  const contentHash = sha256Hex(input.source);
  // 列表、计数、结果都用 pageTypeOf 只读 type（见 page-type.ts），入库前确认它和完整解析的结果一致
  if (pageTypeOf(input.source) !== fm.type) {
    throw badRequest('invalid_front_matter', '没能确定这是方案还是汇报：front matter 里 type 的写法太特殊', {
      field: 'type',
      line: frontMatterLine(input.source, 'type'),
      hint: 'type 单独写一行：type: report',
      docs: guideUrl(deps, 'report'),
    });
  }

  const rawPath = input.pathOverride ?? fm.path;
  const pathSpecified = rawPath !== null && rawPath !== undefined && rawPath.trim() !== '';
  const normalized = normalizeFolderPath(pathSpecified ? rawPath : '/');
  if (!normalized.ok) {
    throw badRequest('invalid_front_matter', normalized.message, {
      field: 'path',
      line: input.pathOverride === undefined ? frontMatterLine(input.source, 'path') : undefined,
      hint: normalized.hint,
      docs: guideUrl(deps, 'front-matter'),
    });
  }

  let slug = fm.slug;
  if (input.slugOverride !== undefined) {
    if (!SLUG_RE.test(input.slugOverride)) {
      throw badRequest('invalid_request', `slug「${input.slugOverride}」不合法`, {
        field: 'slug',
        hint: 'slug 只能用小写字母、数字和连字符，1–80 位，不能以连字符开头或结尾，例如 db-daily-backup',
        docs: guideUrl(deps, 'front-matter'),
      });
    }
    slug = input.slugOverride;
  }

  return {
    source: input.source,
    contentHash,
    type: fm.type,
    title: fm.title,
    summary: fm.summary,
    pathSpecified,
    folder: { path: normalized.path, segments: normalized.segments },
    slug: slug ?? null,
    replies: fm.replies,
    commentReplies: fm.commentReplies,
    decisions: parsed.decisions.map(summarizeDecision),
    decisionCount: parsed.decisions.length,
    requiredCount: parsed.decisions.filter((d) => d.required).length,
    warnings: [...parsed.warnings],
  };
}

/** 不写库，算出 ensureFolderPath 将会新建哪些目录。 */
function previewFolders(db: Db, spaceId: string, segments: string[]): { path: string; created: string[] } {
  let parentPath = '';
  let displayPath = '';
  const created: string[] = [];
  let missing = false;
  for (const name of segments) {
    parentPath = `${parentPath}/${name}`;
    const existing = missing ? undefined : findFolderByPath(db, spaceId, parentPath);
    if (existing) {
      displayPath = existing.path;
    } else {
      missing = true;
      displayPath = `${displayPath}/${name}`;
      created.push(displayPath);
    }
  }
  return { path: displayPath || '/', created };
}

function findBySlug(db: Db, spaceId: string, slug: string): PageRow | undefined {
  return db.get<PageRow>('SELECT * FROM pages WHERE space_id = ? AND slug = ?', spaceId, slug);
}

function waitHint(page: Pick<PageRow, 'id' | 'slug'>): string {
  return `GET /api/v1/pages/${pageRef(page)}/review?wait=50`;
}

/**
 * front matter 的 replies：回复批注的写回批注（只认这个页面更早版本上的批注），回复总评的写进 agent_notes（见 notes.ts 的 applyCommentReplies）。
 * now 为 null 时只检查不写（dry_run）。返回能写入的条数（两种合计）和找不到目标等产生的警告。
 */
function applyReplies(
  deps: AppDeps,
  key: ApiKeyContext,
  pageId: string | null,
  prep: Pick<PreparedPublish, 'replies' | 'commentReplies'>,
  version: number,
  now: string | null,
): { applied: number; warnings: BriefingIssue[] } {
  let applied = 0;
  const warnings: BriefingIssue[] = [];
  prep.replies.forEach((r) => {
    const i = r.index;
    let found = false;
    if (pageId && now) {
      found =
        deps.db.run(
          `UPDATE annotations SET agent_reply = ?, agent_reply_version = ?, updated_at = ?
           WHERE id = ? AND page_id = ? AND version < ?`,
          r.reply,
          version,
          now,
          r.annotation,
          pageId,
          version,
        ).changes > 0;
    } else if (pageId) {
      found = !!deps.db.get('SELECT 1 FROM annotations WHERE id = ? AND page_id = ? AND version < ?', r.annotation, pageId, version);
    }
    if (found) applied++;
    else {
      warnings.push({
        code: 'reply_target_not_found',
        message: `replies 第 ${i + 1} 条：这个页面的更早版本里没有批注 ${r.annotation}，这条回复${now ? '没有' : '不会'}写入`,
        field: `replies.${i}.annotation`,
        hint: '批注 id 从 GET /api/v1/pages/<ref>/review 的 review.annotations[].id 取，形如 an_xxx',
        docs: guideUrl(deps, 'replies'),
      });
    }
  });
  const comments = applyCommentReplies(deps, key, pageId, prep.commentReplies, version, now);
  return { applied: applied + comments.applied, warnings: [...warnings, ...comments.warnings] };
}

/* ---------------- POST /api/v1/pages ---------------- */

export interface CreateResult {
  status: 200 | 201;
  body: Record<string, unknown>;
}

export function createPage(
  deps: AppDeps,
  key: ApiKeyContext,
  prep: PreparedPublish,
  opts: { dryRun: boolean },
): CreateResult {
  const { db } = deps;
  const spaceId = key.spaceId;

  const replayOrConflict = (existing: PageRow): CreateResult => {
    const current = getPageVersion(db, existing.id, existing.current_version);
    if (!current || current.content_hash !== prep.contentHash) {
      throw conflict('slug_taken', `这个空间里已经有 slug 为 ${existing.slug} 的页面，内容和它的最新版本不同`, {
        field: 'slug',
        hint: `改用 PUT /api/v1/pages/${existing.slug} 发布新版本；如果是另一件事，换一个 slug`,
        docs: guideUrl(deps, 'update'),
      });
    }
    const body: Record<string, unknown> = {
      page: pageSummary(deps, existing, prep.type),
      created_folders: [],
      decisions: prep.decisions,
      warnings: prep.warnings,
      replayed: true,
      next:
        prep.type === 'report'
          ? `内容和已有页面的第 ${existing.current_version} 版完全相同，没有重复创建。这是一份汇报：把 url 发给用户，告诉他看完点「已阅」就行；汇报不用等结果，之后用 ${reportCollectHint(existing)}。`
          : `内容和已有页面的第 ${existing.current_version} 版完全相同，没有重复创建。把 url 发给用户请他批阅；之后用 ${waitHint(existing)} 取结果。`,
    };
    if (opts.dryRun) return { status: 200, body: { dry_run: true, valid: true, ...body } };
    return { status: 200, body };
  };

  if (opts.dryRun) {
    if (prep.slug) {
      const existing = findBySlug(db, spaceId, prep.slug);
      if (existing) return replayOrConflict(existing);
    }
    const preview = previewFolders(db, spaceId, prep.folder.segments);
    const { warnings: replyWarnings } = applyReplies(deps, key, null, prep, 1, null);
    return {
      status: 200,
      body: {
        dry_run: true,
        valid: true,
        page: { title: prep.title, ...reportTypeField(prep.type), slug: prep.slug, path: preview.path, version: 1 },
        created_folders: preview.created,
        decisions: prep.decisions,
        warnings: [...prep.warnings, ...replyWarnings],
        next: '校验通过，没有写入。去掉 dry_run=true 再提交一次即可创建页面。',
      },
    };
  }

  return db.tx(() => {
    if (prep.slug) {
      const existing = findBySlug(db, spaceId, prep.slug);
      if (existing) return replayOrConflict(existing);
    }
    const now = deps.now().toISOString();
    const { folderId, created } = ensureFolderPath(db, spaceId, prep.folder.segments, now);
    const page: PageRow = {
      id: newId('pg'),
      space_id: spaceId,
      folder_id: folderId,
      slug: prep.slug,
      title: prep.title,
      summary: prep.summary,
      status: 'pending',
      archived_at: null,
      current_version: 1,
      created_by_key_id: key.id,
      created_at: now,
      updated_at: now,
    };
    db.run(
      `INSERT INTO pages (id, space_id, folder_id, slug, title, summary, status, archived_at, current_version, created_by_key_id, created_at, updated_at)
       VALUES (:id, :space_id, :folder_id, :slug, :title, :summary, :status, :archived_at, :current_version, :created_by_key_id, :created_at, :updated_at)`,
      { ...page },
    );
    insertVersion(db, page.id, 1, prep, key, now);
    const { warnings: replyWarnings } = applyReplies(deps, key, null, prep, 1, now);
    return {
      status: 201,
      body: {
        page: pageSummary(deps, page, prep.type),
        created_folders: created,
        decisions: prep.decisions,
        warnings: [...prep.warnings, ...replyWarnings],
        next:
          prep.type === 'report'
            ? `这是一份汇报：把 url 发给用户，告诉他看完点「已阅」就行。汇报不用等结果；想知道用户有没有留批注，之后用 ${reportCollectHint(page)}。`
            : `把 url 发给用户请他批阅；之后用 ${waitHint(page)} 取结果。`,
      },
    };
  });
}

function insertVersion(db: Db, pageId: string, version: number, prep: PreparedPublish, key: ApiKeyContext, now: string): void {
  db.run(
    `INSERT INTO page_versions (page_id, version, source_md, content_hash, title, summary, decision_count, required_count, key_id, key_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    pageId,
    version,
    prep.source,
    prep.contentHash,
    prep.title,
    prep.summary,
    prep.decisionCount,
    prep.requiredCount,
    key.id,
    key.name,
    now,
  );
  // 先写库再记类型；事务回滚时留下的条目也没关系，下次同一版本发布成功会覆盖（rememberPageType 直接覆盖写入）
  rememberPageType(db, pageId, version, prep.type);
}

/* ---------------- PUT /api/v1/pages/{ref} ---------------- */

/**
 * 更早版本里已提交、还没被取走的批阅（取最新的一个版本）。结论按那一版的类型给（汇报是 acknowledged）。
 * 按题提交时，那一版先交的几题还没取走也算：整页结论没提交时结论是 partial，并带 batch（同取结果里的 review.batch）。
 */
function uncollectedReview(db: Db, pageId: string, beforeVersion: number) {
  const row = db.get<ReviewRow>(
    `SELECT * FROM reviews WHERE page_id = ? AND version < ? AND state = 'submitted' AND collected_at IS NULL
     ORDER BY version DESC LIMIT 1`,
    pageId,
    beforeVersion,
  );
  const batch = db.get<ReviewBatchRow>(
    `SELECT * FROM review_batches WHERE page_id = ? AND version < ? AND collected_at IS NULL ORDER BY version DESC, seq DESC LIMIT 1`,
    pageId,
    beforeVersion,
  );
  if (batch && (!row || batch.version > row.version)) {
    const final = getReview(db, pageId, batch.version);
    const submitted = final?.state === 'submitted';
    return {
      version: batch.version,
      verdict: submitted ? agentVerdict(reviewVerdict(final), versionType(db, pageId, batch.version)) : ('partial' as const),
      submitted_at: submitted ? final.submitted_at : batch.submitted_at,
      batch: latestBatchNo(db, pageId, batch.version, final)!,
    };
  }
  if (!row) return null;
  const batchNo = latestBatchNo(db, pageId, row.version, row);
  return {
    version: row.version,
    verdict: agentVerdict(reviewVerdict(row), versionType(db, pageId, row.version)),
    submitted_at: row.submitted_at,
    ...(batchNo !== null ? { batch: batchNo } : {}),
  };
}

function openAnnotationCount(db: Db, pageId: string, beforeVersion: number): number {
  return (
    db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM annotations WHERE page_id = ? AND version < ? AND status = 'open'`,
      pageId,
      beforeVersion,
    )?.n ?? 0
  );
}

export function publishVersion(
  deps: AppDeps,
  key: ApiKeyContext,
  pageId: string,
  prep: PreparedPublish,
  opts: { dryRun: boolean },
): { body: Record<string, unknown>; published: boolean } {
  const { db } = deps;
  const run = () => {
    const page = db.get<PageRow>('SELECT * FROM pages WHERE id = ? AND space_id = ?', pageId, key.spaceId)!;
    const current = getPageVersion(db, page.id, page.current_version)!;

    if (current.content_hash === prep.contentHash) {
      const pending = uncollectedReview(db, page.id, page.current_version + 1);
      const body: Record<string, unknown> = {
        page: pageSummary(deps, page, prep.type),
        changed: false,
        annotations_carried: { open: openAnnotationCount(db, page.id, page.current_version) },
        replies_applied: 0,
        uncollected_review: pending,
        warnings: prep.warnings,
        next:
          prep.type === 'report'
            ? `内容和第 ${page.current_version} 版完全相同，没有产生新版本。汇报不用等结果；用户看完后用 ${reportCollectHint(page)}。`
            : `内容和第 ${page.current_version} 版完全相同，没有产生新版本。用户批阅后用 ${waitHint(page)} 取结果。`,
      };
      return { body: opts.dryRun ? { dry_run: true, valid: true, ...body } : body, published: false };
    }

    const version = page.current_version + 1;
    const now = deps.now().toISOString();
    const warnings: BriefingIssue[] = [...prep.warnings];

    const currentPath = folderPath(db, page.folder_id);
    if (prep.pathSpecified && prep.folder.path.toLowerCase() !== currentPath.toLowerCase()) {
      warnings.push({
        code: 'path_ignored',
        message: `页面现在在 ${currentPath}，front matter 的 path「${prep.folder.path}」没有生效：path 只在新建页面时使用，页面放在哪以用户的整理为准`,
        field: 'path',
        hint: '发布新版本时可以不写 path',
        docs: guideUrl(deps, 'front-matter'),
      });
    }

    let slug = page.slug;
    if (prep.slug && prep.slug !== page.slug) {
      const taken = findBySlug(db, key.spaceId, prep.slug);
      if (!page.slug && !taken) {
        slug = prep.slug;
      } else {
        warnings.push({
          code: 'slug_ignored',
          message: page.slug
            ? `页面的 slug 是 ${page.slug}，不能改成 ${prep.slug}，新的 slug 没有生效`
            : `slug ${prep.slug} 已被这个空间的其他页面使用，没有生效`,
          field: 'slug',
          hint: page.slug ? `front matter 里写回 slug: ${page.slug}，或者删掉 slug 这一行` : '换一个 slug，或者删掉 slug 这一行',
          docs: guideUrl(deps, 'front-matter'),
        });
      }
    }

    if (page.archived_at !== null) {
      warnings.push({
        code: 'unarchived',
        message: opts.dryRun ? '页面已归档，发布新版本后会自动取消归档' : '页面原来已归档，发布新版本后已自动取消归档',
      });
    }

    const pending = uncollectedReview(db, page.id, version);
    const carried = openAnnotationCount(db, page.id, version);
    const newRef = slug ?? page.id;

    if (opts.dryRun) {
      const { applied, warnings: replyWarnings } = applyReplies(deps, key, page.id, prep, version, null);
      return {
        body: {
          dry_run: true,
          valid: true,
          page: { id: page.id, slug, title: prep.title, ...reportTypeField(prep.type), path: currentPath, version, url: pageUrl(deps, page.id) },
          changed: true,
          annotations_carried: { open: carried },
          replies_applied: applied,
          uncollected_review: pending,
          warnings: [...warnings, ...replyWarnings],
          next: `校验通过，没有写入。去掉 dry_run=true 再提交一次即可发布第 ${version} 版。`,
        },
        published: false,
      };
    }

    db.run(
      `UPDATE pages SET title = ?, summary = ?, slug = ?, current_version = ?, status = 'pending', archived_at = NULL, updated_at = ?
       WHERE id = ?`,
      prep.title,
      prep.summary,
      slug,
      version,
      now,
      page.id,
    );
    insertVersion(db, page.id, version, prep, key, now);
    const { applied, warnings: replyWarnings } = applyReplies(deps, key, page.id, prep, version, now);
    const updated = getPage(db, page.id)!;

    let next =
      prep.type === 'report'
        ? `已发布第 ${version} 版，状态回到待阅。把 url 发给用户请他再看一眼；汇报不用等结果，之后用 ${reportCollectHint({ id: page.id, slug })}。`
        : `已发布第 ${version} 版，状态回到待批阅。把 url 发给用户请他再看一遍；之后用 GET /api/v1/pages/${newRef}/review?wait=50 取结果。`;
    if (pending) {
      next +=
        pending.verdict === 'partial'
          ? `第 ${pending.version} 版用户先交的几题还没取走（结论 partial），用 GET /api/v1/pages/${newRef}/review?version=${pending.version} 取，照那几题的决定办。`
          : `第 ${pending.version} 版还有没取走的批阅结果，可以用 GET /api/v1/pages/${newRef}/review?version=${pending.version} 取。`;
    }
    return {
      body: {
        page: pageSummary(deps, updated, prep.type),
        changed: true,
        annotations_carried: { open: carried },
        replies_applied: applied,
        uncollected_review: pending,
        warnings: [...warnings, ...replyWarnings],
        next,
      },
      published: true,
    };
  };
  return opts.dryRun ? run() : db.tx(run);
}
