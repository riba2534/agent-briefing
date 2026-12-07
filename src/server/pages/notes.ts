/**
 * Agent 的回复和进展（agent_notes，迁移 3）：Agent 不发新版本时写给用户的话。
 * - Agent API：POST / GET /api/v1/pages/{ref}/notes，查状态和取结果时带回整页的 notes，取结果的摘要末尾列出来；
 * - 发新版本时 front matter 的 replies 回复总评（{ comment: 2, reply }），也存成 comment_reply；
 * - 网页：详情里的 AgentNoteDTO、列表项的摘要、空间的未看页面数（SQL 在 accounts/spaces.ts）、标为已看。
 * 写入不产生新版本，不改页面状态、更新时间和队列顺序，也不唤醒 review?wait=（不发 AppEvents）。
 */
import type { Context } from 'hono';
import type { AppDeps, AppEnv, ApiKeyContext } from '../context';
import { guideUrl } from '../context';
import type { Db } from '../db/db';
import type { AgentNoteRow, AnnotationRow, PageRow } from '../auth/rows';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import type { ApiErrorItem } from '../../shared/api-error';
import { relatedLinkUrl } from '../../shared/briefing/front-matter';
import { charCount, forbiddenChar } from '../../shared/briefing/issues';
import { NOTE_TEXT_MAX_CHARS, RELATED_LINK_LABEL_MAX, type BriefingIssue, type CommentReply } from '../../shared/briefing/types';
import type { AgentNoteDTO, AgentNoteKind, PageNotesSummaryDTO } from '../../shared/web-api';
import { readCapped } from './body';
import { getPage, pageRef, pageSummary, parseStoredAnchor } from './common';
import { versionType } from './page-type';

/** 每个页面最多多少条回复和进展（Agent API 写的和 front matter 回复总评的合计）。 */
export const NOTES_PER_PAGE_MAX = 100;
/** 一条回复或进展最多附几个链接。 */
export const NOTE_LINKS_MAX = 5;
/** POST …/notes 的请求体上限：文字最多 1000 字、链接最多 5 个，留足余量。 */
export const NOTE_BODY_MAX_BYTES = 64 * 1024;
/** 列表摘要（PageNotesSummaryDTO.latest.excerpt）最多几个字。 */
export const NOTE_EXCERPT_CHARS = 80;
/** 取结果的 markdown 摘要里每条最多显示几个字。 */
const NOTE_MARKDOWN_CHARS = 100;

export interface NoteLink {
  url: string;
  label: string | null;
}

/** 给 Agent 的一条回复或进展（snake_case）。 */
export interface AgentNoteJson {
  id: string;
  kind: AgentNoteKind;
  /** 写的时候页面是第几版。 */
  version: number;
  text: string;
  links: NoteLink[];
  /** 进展为 null；回复总评是 { comment: 第几版 }，回复批注是 { annotation: 批注 id }。 */
  reply_to: null | { comment: number } | { annotation: string };
  created_at: string;
  /** 用户在网页上看过。 */
  seen: boolean;
}

/* ---------------- 读取 ---------------- */

/** links 列：JSON 损坏或某一项不合法时跳过，不让详情和结果 500。 */
function parseLinks(json: string): NoteLink[] {
  try {
    const v = JSON.parse(json) as unknown;
    if (!Array.isArray(v)) return [];
    return v.flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const { url, label } = item as { url?: unknown; label?: unknown };
      if (typeof url !== 'string' || relatedLinkUrl(url) === null) return [];
      return [{ url, label: typeof label === 'string' ? label : null }];
    });
  } catch {
    return [];
  }
}

/** 整页的回复和进展，按写的先后。每页最多 NOTES_PER_PAGE_MAX 条。 */
function listNoteRows(db: Db, pageId: string): AgentNoteRow[] {
  return db.all<AgentNoteRow>('SELECT * FROM agent_notes WHERE page_id = ? ORDER BY created_at, rowid', pageId);
}

function toAgentNote(row: AgentNoteRow): AgentNoteJson {
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    text: row.body,
    links: parseLinks(row.links),
    reply_to:
      row.kind === 'comment_reply'
        ? { comment: row.target_version ?? 0 }
        : row.kind === 'annotation_reply'
          ? { annotation: row.annotation_id ?? '' }
          : null,
    created_at: row.created_at,
    seen: row.seen_at !== null,
  };
}

export function agentNotes(db: Db, pageId: string): AgentNoteJson[] {
  return listNoteRows(db, pageId).map(toAgentNote);
}

/**
 * 查状态、取结果的响应里展开用：有回复或进展时是 { notes }，没有时是空对象，响应和以前逐字一样。
 */
export function agentNotesField(db: Db, pageId: string): { notes?: AgentNoteJson[] } {
  const notes = agentNotes(db, pageId);
  return notes.length ? { notes } : {};
}

/** 去掉换行（连续空白并成一个空格），超过 max 个字时截断并以「…」结尾（合计不超过 max 个字）。 */
export function noteExcerpt(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (charCount(flat) <= max) return flat;
  return Array.from(flat).slice(0, max - 1).join('') + '…';
}

function replyLabel(note: AgentNoteJson): string {
  if (note.reply_to === null) return '进展';
  return 'comment' in note.reply_to ? `回复第 ${note.reply_to.comment} 版的总评` : `回复批注 ${note.reply_to.annotation}`;
}

/**
 * 取结果的 markdown 摘要末尾的一节。没有回复和进展时为空串（摘要和以前一样）。
 * 每条一行：类型、写在第几版、用户看过没有、文字开头（去掉换行，不会伪造出摘要里的标题）。
 */
export function notesMarkdown(notes: AgentNoteJson[]): string {
  if (notes.length === 0) return '';
  const out = ['', '## 你已经写过的回复和进展', '这些是你写给用户的话，不是用户的意见。写新的之前先看一下，不要重复。'];
  notes.forEach((n, i) => {
    out.push(`${i + 1}. [${replyLabel(n)}] 写在第 ${n.version} 版，${n.seen ? '用户已看过' : '用户还没看'}：${noteExcerpt(n.text, NOTE_MARKDOWN_CHARS)}`);
  });
  return out.join('\n') + '\n';
}

/* ---------------- Agent API：写入 ---------------- */

export type NoteTarget = { kind: 'progress' } | { kind: 'comment'; version: number | null } | { kind: 'annotation'; id: string };

export interface NoteInput {
  /** 去掉首尾空白、换行统一成 \n 之后的文字。 */
  text: string;
  target: NoteTarget;
  links: NoteLink[];
}

const NOTE_JSON_EXAMPLE = '{"text": "已按你的选择改成每周备份，PR #42 已合并。", "links": ["https://github.com/example/infra/pull/42"]}';

function notesUnsupported(deps: AppDeps, message: string): ApiError {
  return new ApiError(415, 'unsupported_media_type', message, {
    hint: `写回复和进展要发 JSON：-H "Content-Type: application/json" --data-binary @note.json，note.json 例如 ${NOTE_JSON_EXAMPLE}`,
    docs: guideUrl(deps, 'notes'),
  });
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 读取并校验 POST …/notes 的请求体。字段写错时一次列出全部错误（400），未知字段忽略。 */
export async function readNoteInput(deps: AppDeps, c: Context<AppEnv>): Promise<NoteInput> {
  const contentType = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw notesUnsupported(deps, contentType ? `不支持的 Content-Type：${contentType}` : '缺少 Content-Type（curl 不加 -H 时默认是表单格式）');
  }
  const encoding = (c.req.header('content-encoding') ?? '').trim().toLowerCase();
  if (encoding && encoding !== 'identity') throw notesUnsupported(deps, `不支持的 Content-Encoding：${encoding}（这个接口不接受压缩）`);
  const raw = await readCapped(
    c.req.raw,
    NOTE_BODY_MAX_BYTES,
    () =>
      new ApiError(413, 'too_large', `请求体超过 ${NOTE_BODY_MAX_BYTES / 1024} KiB`, {
        hint: `text 最多 ${NOTE_TEXT_MAX_CHARS} 字、links 最多 ${NOTE_LINKS_MAX} 个；长内容发新版本写进正文`,
        docs: guideUrl(deps, 'notes'),
      }),
  );
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    throw badRequest('invalid_json', '请求体不是合法的 UTF-8 JSON', {
      hint: `把请求体写进文件再用 --data-binary @note.json 上传（或用 heredoc），避免引号转义出错。例如：${NOTE_JSON_EXAMPLE}`,
      docs: guideUrl(deps, 'notes'),
    });
  }
  const docs = guideUrl(deps, 'notes');
  if (!isPlainObject(data)) {
    throw badRequest('invalid_request', '请求体必须是 JSON 对象', { hint: `例如：${NOTE_JSON_EXAMPLE}`, docs });
  }

  const errors: ApiErrorItem[] = [];
  const fail = (field: string, message: string, hint: string) => errors.push({ code: 'invalid_request', message, field, hint, docs });

  // text
  let text = '';
  if (data.text === undefined || data.text === null) fail('text', '缺少 text', `text 写要告诉用户的话，例如：${NOTE_JSON_EXAMPLE}`);
  else if (typeof data.text !== 'string') fail('text', 'text 必须是字符串', `例如：${NOTE_JSON_EXAMPLE}`);
  else {
    text = data.text.replace(/\r\n?/g, '\n').trim();
    const bad = forbiddenChar(text, true);
    if (!text) fail('text', 'text 不能为空', '写要告诉用户的话');
    else if (charCount(text) > NOTE_TEXT_MAX_CHARS) {
      fail('text', `text 最多 ${NOTE_TEXT_MAX_CHARS} 字，现在是 ${charCount(text)} 字`, '只写结论和关键信息，细节放进链接；内容多到要用户重新看一遍时，发新版本');
    } else if (bad !== null) fail('text', `text 含有不允许的字符 ${bad}`, 'text 里只能有可见文字、换行和制表符，去掉其他控制字符');
  }

  // reply_to、version
  let target: NoteTarget = { kind: 'progress' };
  const replyTo = data.reply_to;
  if (replyTo === 'comment') target = { kind: 'comment', version: null };
  else if (typeof replyTo === 'string' && /^an_[0-9A-Za-z_-]{1,100}$/.test(replyTo)) target = { kind: 'annotation', id: replyTo };
  else if (replyTo !== undefined && replyTo !== null) {
    fail(
      'reply_to',
      'reply_to 只能是 "comment"（回复总评）或批注 id（an_ 开头）',
      '写进展时不写 reply_to；回复总评写 "reply_to": "comment"；回复批注写 "reply_to": "an_xxx"（批注 id 从取结果的 review.annotations[].id 取）',
    );
  }
  if (data.version !== undefined && data.version !== null) {
    if (replyTo !== 'comment') {
      fail('version', 'version 只和 "reply_to": "comment" 一起用（回复第几版的总评）', '回复批注、写进展时去掉 version');
    } else if (typeof data.version !== 'number' || !Number.isInteger(data.version) || data.version < 1 || data.version > 1_000_000_000) {
      fail('version', 'version 必须是正整数', '写成数字，例如 "version": 2；不写时回复最近一个有总评的版本');
    } else if (target.kind === 'comment') target = { kind: 'comment', version: data.version };
  }

  // links
  const links: NoteLink[] = [];
  const linkHint = '每项写一个 http(s) 地址，或 {"label": "PR #42", "url": "https://..."}';
  if (data.links !== undefined && data.links !== null) {
    if (!Array.isArray(data.links)) fail('links', 'links 要写成数组', linkHint);
    else if (data.links.length > NOTE_LINKS_MAX) {
      fail('links', `links 最多 ${NOTE_LINKS_MAX} 项，现在是 ${data.links.length} 项`, '只留最重要的几个，其余写进 text 或发新版本');
    } else {
      data.links.forEach((item: unknown, i) => {
        const field = `links[${i}]`;
        let rawUrl: unknown;
        let label: string | null = null;
        if (typeof item === 'string') rawUrl = item;
        else if (isPlainObject(item)) {
          rawUrl = item.url;
          const rawLabel = item.label;
          if (rawLabel !== undefined && rawLabel !== null) {
            if (typeof rawLabel !== 'string') {
              fail(`${field}.label`, `links 第 ${i + 1} 项的 label 必须是字符串`, linkHint);
              return;
            }
            const trimmed = rawLabel.trim();
            const bad = forbiddenChar(trimmed, false);
            if (charCount(trimmed) > RELATED_LINK_LABEL_MAX) {
              fail(`${field}.label`, `links 第 ${i + 1} 项的 label 最多 ${RELATED_LINK_LABEL_MAX} 字`, '把 label 缩短；不写 label 时显示域名');
              return;
            }
            if (bad !== null) {
              fail(`${field}.label`, `links 第 ${i + 1} 项的 label 含有不允许的字符 ${bad}`, 'label 只能写一行可见文字');
              return;
            }
            label = trimmed || null;
          }
        } else {
          fail(field, `links 第 ${i + 1} 项要写成地址，或 {"label": ..., "url": ...}`, linkHint);
          return;
        }
        const url = typeof rawUrl === 'string' ? relatedLinkUrl(rawUrl) : null;
        if (url === null) {
          fail(
            isPlainObject(item) ? `${field}.url` : field,
            rawUrl === undefined || rawUrl === null
              ? `links 第 ${i + 1} 项缺少 url`
              : `links 第 ${i + 1} 项的地址不能用：只接受 http:// 或 https:// 开头的完整地址，不能带用户名密码`,
            linkHint,
          );
          return;
        }
        links.push({ url, label });
      });
    }
  }

  if (errors.length) {
    const first = errors[0]!;
    throw new ApiError(400, 'invalid_request', first.message, { field: first.field, hint: first.hint, docs, errors });
  }
  return { text, target, links };
}

/** 有已提交、总评不为空的批阅的版本，从小到大。 */
export function commentVersions(db: Db, pageId: string): number[] {
  return db
    .all<{ version: number; comment: string }>(
      `SELECT version, comment FROM reviews WHERE page_id = ? AND state = 'submitted' ORDER BY version`,
      pageId,
    )
    .filter((r) => r.comment.trim() !== '')
    .map((r) => r.version);
}

function versionList(versions: number[]): string {
  return `第 ${versions.join('、')} 版`;
}

/** 同一目标（同种类、同一版的总评或同一条批注）已经有一字不差的同样文字的那一条。 */
function findSame(
  db: Db,
  pageId: string,
  kind: AgentNoteKind,
  targetVersion: number | null,
  annotationId: string | null,
  body: string,
): AgentNoteRow | undefined {
  return db.get<AgentNoteRow>(
    `SELECT * FROM agent_notes WHERE page_id = ? AND kind = ? AND target_version IS ? AND annotation_id IS ? AND body = ?
     ORDER BY created_at, rowid LIMIT 1`,
    pageId,
    kind,
    targetVersion,
    annotationId,
    body,
  );
}

function countNotes(db: Db, pageId: string): number {
  return db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_notes WHERE page_id = ?', pageId)?.n ?? 0;
}

function insertNote(
  db: Db,
  row: Omit<AgentNoteRow, 'id' | 'seen_at' | 'links'> & { links: NoteLink[] },
): AgentNoteRow {
  const full: AgentNoteRow = { ...row, id: newId('nt'), links: JSON.stringify(row.links), seen_at: null };
  db.run(
    `INSERT INTO agent_notes (id, page_id, version, kind, target_version, annotation_id, body, links, key_id, key_name, created_at, seen_at)
     VALUES (:id, :page_id, :version, :kind, :target_version, :annotation_id, :body, :links, :key_id, :key_name, :created_at, :seen_at)`,
    { ...full },
  );
  return full;
}

/**
 * 写一条回复或进展（POST …/notes）。目标找不到 404 reply_target_not_found；同一目标已有同样的文字时不重复写，
 * 返回那一条（replayed）；整页已有 NOTES_PER_PAGE_MAX 条时 409 too_many_notes。
 * 只写 agent_notes：不改页面的状态、更新时间和版本，不发 AppEvents（review?wait= 不会被唤醒）。
 */
export function writeNote(
  deps: AppDeps,
  key: ApiKeyContext,
  pageId: string,
  input: NoteInput,
): { status: 200 | 201; body: Record<string, unknown> } {
  const { db } = deps;
  return db.tx(() => {
    const page = getPage(db, pageId);
    // 读请求体期间页面可能随空间一起被删了
    if (!page || page.space_id !== key.spaceId) {
      throw notFound('page_not_found', '页面不存在', { hint: '用 GET /api/v1/pages 列出这个空间的页面', docs: guideUrl(deps, 'list') });
    }
    const ref = pageRef(page);
    let kind: AgentNoteKind = 'progress';
    let targetVersion: number | null = null;
    let annotationId: string | null = null;
    const t = input.target;
    if (t.kind === 'comment') {
      kind = 'comment_reply';
      const versions = commentVersions(db, page.id);
      targetVersion = t.version ?? versions[versions.length - 1] ?? null;
      if (targetVersion === null || !versions.includes(targetVersion)) {
        throw notFound(
          'reply_target_not_found',
          t.version === null ? '这个页面还没有带总评的已提交批阅，没有总评可以回复' : `第 ${t.version} 版没有已提交的总评`,
          {
            field: t.version === null ? 'reply_to' : 'version',
            hint: versions.length
              ? `有总评的版本：${versionList(versions)}；不写 version 时回复最近的第 ${versions[versions.length - 1]} 版`
              : '用户还没有提交过带总评的批阅。只是告诉用户进展时不写 reply_to；回复批注写 "reply_to": "an_xxx"',
            docs: guideUrl(deps, 'notes'),
          },
        );
      }
    } else if (t.kind === 'annotation') {
      kind = 'annotation_reply';
      const found = db.get<{ id: string }>('SELECT id FROM annotations WHERE id = ? AND page_id = ?', t.id, page.id);
      if (!found) {
        throw notFound('reply_target_not_found', `这个页面没有批注 ${t.id}`, {
          field: 'reply_to',
          hint: `批注 id 从 GET /api/v1/pages/${ref}/review 的 review.annotations[].id 取，形如 an_xxx；只能回复这个页面上的批注`,
          docs: guideUrl(deps, 'notes'),
        });
      }
      annotationId = found.id;
    }

    const notifyTail = '网站不会通知用户，也不会改变页面状态，写完在对话里告诉用户一声。要用户重新决定的事，用 PUT 发新版本。';
    const pageObj = { ...pageSummary(deps, page, versionType(db, page.id, page.current_version)), updated_at: page.updated_at };
    const same = findSame(db, page.id, kind, targetVersion, annotationId, input.text);
    if (same) {
      return {
        status: 200,
        body: {
          note: toAgentNote(same),
          page: pageObj,
          replayed: true,
          next: `同一目标已经有一字不差的这条，没有重复写入。${notifyTail}`,
        },
      };
    }
    if (countNotes(db, page.id) >= NOTES_PER_PAGE_MAX) {
      throw conflict('too_many_notes', `这个页面的回复和进展已经有 ${NOTES_PER_PAGE_MAX} 条，不能再写`, {
        hint: `需要用户重新决定的事，用 PUT /api/v1/pages/${ref} 发新版本；只是告诉用户进展，直接在对话里说`,
        docs: guideUrl(deps, 'notes'),
      });
    }
    const row = insertNote(db, {
      page_id: page.id,
      version: page.current_version,
      kind,
      target_version: targetVersion,
      annotation_id: annotationId,
      body: input.text,
      links: input.links,
      key_id: key.id,
      key_name: key.name,
      created_at: deps.now().toISOString(),
    });
    return {
      status: 201,
      body: {
        note: toAgentNote(row),
        page: pageObj,
        next: `已写入。用户下次打开这个页面时会看到，列表里也会标出有新回复；${notifyTail}`,
      },
    };
  });
}

/** GET …/notes 的 next。 */
export function notesListNext(page: Pick<PageRow, 'id' | 'slug'>, notes: AgentNoteJson[]): string {
  const ref = pageRef(page);
  if (notes.length === 0) return `这个页面还没有回复和进展。要写就用 POST /api/v1/pages/${ref}/notes（见说明文档的 #notes 一节）。`;
  const unseen = notes.filter((n) => !n.seen).length;
  return (
    `共 ${notes.length} 条，用户还没看的有 ${unseen} 条（seen 为 false）。写新的之前先看这里，不要重复；` +
    '网站不会通知用户，写完在对话里告诉用户一声。'
  );
}

/* ---------------- 发新版本：front matter 的 replies 回复总评 ---------------- */

/**
 * front matter 里回复总评的项写进 agent_notes（comment_reply，version 是新版本号）：只认这个页面更早版本里已提交、总评不为空的批阅。
 * now 为 null 时只检查不写（dry_run）；pageId 为 null 时（建页面）没有可回复的总评。
 * 同一版的总评已经有同样的回复时不重复写，照样算写入；整页超过 NOTES_PER_PAGE_MAX 条时不写，给警告。
 */
export function applyCommentReplies(
  deps: AppDeps,
  key: ApiKeyContext,
  pageId: string | null,
  replies: CommentReply[],
  version: number,
  now: string | null,
): { applied: number; warnings: BriefingIssue[] } {
  const { db } = deps;
  const warnings: BriefingIssue[] = [];
  if (replies.length === 0) return { applied: 0, warnings };
  const versions = pageId ? commentVersions(db, pageId).filter((v) => v < version) : [];
  let total = pageId ? countNotes(db, pageId) : 0;
  const batch = new Set<string>();
  let applied = 0;
  for (const r of replies) {
    if (!pageId || !versions.includes(r.version)) {
      warnings.push({
        code: 'reply_target_not_found',
        message: `replies 第 ${r.index + 1} 条：这个页面的第 ${r.version} 版没有已提交的总评，这条回复${now ? '没有' : '不会'}写入`,
        field: `replies.${r.index}.comment`,
        hint: versions.length
          ? `comment 写有总评的版本号：${versionList(versions)}`
          : '用户还没有提交过带总评的批阅；要说的话写进正文，或者发布后用 POST /api/v1/pages/{ref}/notes 写进展',
        docs: guideUrl(deps, 'replies'),
      });
      continue;
    }
    const sig = `${r.version}\n${r.reply}`;
    if (batch.has(sig) || findSame(db, pageId, 'comment_reply', r.version, null, r.reply)) {
      applied++;
      continue;
    }
    if (total >= NOTES_PER_PAGE_MAX) {
      warnings.push({
        code: 'too_many_notes',
        message: `replies 第 ${r.index + 1} 条：这个页面的回复和进展已经有 ${NOTES_PER_PAGE_MAX} 条，这条回复${now ? '没有' : '不会'}写入`,
        field: `replies.${r.index}`,
        hint: '回复写进正文',
        docs: guideUrl(deps, 'notes'),
      });
      continue;
    }
    batch.add(sig);
    total++;
    applied++;
    if (now) {
      insertNote(db, {
        page_id: pageId,
        version,
        kind: 'comment_reply',
        target_version: r.version,
        annotation_id: null,
        body: r.reply,
        links: [],
        key_id: key.id,
        key_name: key.name,
        created_at: now,
      });
    }
  }
  return { applied, warnings };
}

/* ---------------- 网页 ---------------- */

type NoteDetailRow = AgentNoteRow & {
  a_version: number | null;
  a_anchor: string | null;
  a_kind: AnnotationRow['kind'] | null;
  a_body: string | null;
  r_comment: string | null;
};

/** 页面详情的 notes：整页的，按写的先后；带被回复的总评原文和批注。一次查询。 */
export function noteDTOs(db: Db, pageId: string): AgentNoteDTO[] {
  const rows = db.all<NoteDetailRow>(
    `SELECT n.*, a.version AS a_version, a.anchor AS a_anchor, a.kind AS a_kind, a.body AS a_body, r.comment AS r_comment
     FROM agent_notes n
     LEFT JOIN annotations a ON a.id = n.annotation_id
     LEFT JOIN reviews r ON r.page_id = n.page_id AND r.version = n.target_version
     WHERE n.page_id = ?
     ORDER BY n.created_at, n.rowid`,
    pageId,
  );
  return rows.map((row) => {
    let annotation: AgentNoteDTO['annotation'] = null;
    if (row.kind === 'annotation_reply' && row.annotation_id && row.a_kind && row.a_version !== null) {
      const { anchor, carried } = parseStoredAnchor(row.a_anchor ?? '');
      annotation = {
        id: row.annotation_id,
        version: carried?.fromVersion ?? row.a_version,
        kind: row.a_kind,
        quote: anchor.type === 'text' ? anchor.quote.exact : null,
        body: row.a_body ?? '',
      };
    }
    return {
      id: row.id,
      kind: row.kind,
      version: row.version,
      text: row.body,
      links: parseLinks(row.links),
      comment: row.kind === 'comment_reply' && row.target_version !== null ? { version: row.target_version, text: row.r_comment ?? '' } : null,
      annotation,
      keyName: row.key_name,
      createdAt: row.created_at,
      seen: row.seen_at !== null,
    };
  });
}

/**
 * 一批页面的回复和进展摘要（列表项的 notes）：一次查询拿到每个页面的条数、未看条数和最新一条。
 * 没有回复和进展的页面不在返回的 Map 里。
 */
export function noteSummaries(db: Db, pageIds: string[]): Map<string, PageNotesSummaryDTO> {
  const out = new Map<string, PageNotesSummaryDTO>();
  if (pageIds.length === 0) return out;
  const rows = db.all<{ page_id: string; kind: AgentNoteKind; body: string; created_at: string; count: number; unseen: number }>(
    `WITH ids(page_id) AS (SELECT DISTINCT value FROM json_each(?)),
     latest AS (
       SELECT ids.page_id,
         (SELECT n.rowid FROM agent_notes n WHERE n.page_id = ids.page_id ORDER BY n.created_at DESC, n.rowid DESC LIMIT 1) AS rid
       FROM ids
     )
     SELECT l.page_id, n.kind, n.body, n.created_at,
       (SELECT COUNT(*) FROM agent_notes c WHERE c.page_id = l.page_id) AS count,
       (SELECT COUNT(*) FROM agent_notes c WHERE c.page_id = l.page_id AND c.seen_at IS NULL) AS unseen
     FROM latest l JOIN agent_notes n ON n.rowid = l.rid`,
    JSON.stringify(pageIds),
  );
  for (const r of rows) {
    out.set(r.page_id, {
      count: r.count,
      unseen: r.unseen,
      latest: { kind: r.kind, excerpt: noteExcerpt(r.body, NOTE_EXCERPT_CHARS), createdAt: r.created_at },
    });
  }
  return out;
}

/** 单个页面的摘要；没有回复和进展时为 null。 */
export function pageNotesSummary(db: Db, pageId: string): PageNotesSummaryDTO | null {
  return noteSummaries(db, [pageId]).get(pageId) ?? null;
}

/** 合法的时间：ISO 8601，带时区（Z 或 ±hh:mm）。 */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** 把 upTo 规整成库里 created_at 的写法（toISOString）；不合法返回 null。 */
export function normalizeUpTo(upTo: string): string | null {
  if (!ISO_TIME.test(upTo)) return null;
  const ms = Date.parse(upTo);
  if (Number.isNaN(ms)) return null;
  const iso = new Date(ms).toISOString();
  // 年份超出 0000–9999 时 toISOString 会带正负号，和库里的写法比较不了
  return /^\d{4}-/.test(iso) ? iso : null;
}

/**
 * 机主看到了这些回复和进展：created_at 不晚于 upTo 的标为已看（之后才写的不标）。返回这个页面还剩几条没看。
 * 只改 agent_notes.seen_at，不改页面状态和更新时间。
 */
export function markNotesSeen(deps: AppDeps, pageId: string, upTo: string): number {
  const { db } = deps;
  return db.tx(() => {
    db.run(
      'UPDATE agent_notes SET seen_at = ? WHERE page_id = ? AND seen_at IS NULL AND created_at <= ?',
      deps.now().toISOString(),
      pageId,
      upTo,
    );
    return db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_notes WHERE page_id = ? AND seen_at IS NULL', pageId)?.n ?? 0;
  });
}
