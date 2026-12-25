import { Hono, type MiddlewareHandler } from 'hono';
import type { AppDeps, AppEnv, ApiKeyContext } from '../context';
import { keyPrefix, requireApiKey } from '../auth/api-keys';
import { findPageByRef } from '../auth/access';
import type { PageRow, PageVersionRow, ReviewRow, SpaceRow } from '../auth/rows';
import type { Db } from '../db/db';
import { ApiError, badRequest, notFound } from '../lib/errors';
import { RateLimiter } from '../lib/rate-limit';
import { normalizeFolderPath } from '../../shared/folder-path';
import { isPageTypeFilter } from '../../shared/web-api';
import { isLiveType, PAGE_TYPE_NOUN, type LivePageType, type PageType } from '../../shared/briefing/types';
import { readPublishInput } from '../pages/body';
import { archivePage, assertKeyActive, reportCollectHint, getPageVersion, getReview, pageRef, pageSummary, parsePositiveInt } from '../pages/common';
import { guideUrl } from '../context';
import { findIdempotent, readIdempotencyKey, saveIdempotent } from '../pages/idempotency';
import { decodeCursor, folderTreeForAgent, isAgentStatusFilter, listPagesForAgent } from '../pages/listing';
import { boardForAgent } from '../pages/live';
import { agentNotes, notesField, notesListNext, readNoteInput, writeNote } from '../pages/notes';
import { versionType } from '../pages/page-type';
import { createPage, preparePublish, publishVersion } from '../pages/publish';
import { agentVerdict, tryCollect, undecidedCountText } from '../pages/result';
import { agentTimeline } from '../pages/timeline';
import { isMinor } from '../../shared/briefing/answers';
import { decisionsOfVersion, handedOver, latestBatchNo, listBatches } from '../pages/batches';
import { reviewVerdict } from '../pages/verdict';
import { MAX_WAIT_SECONDS, ReviewWaiters } from '../pages/wait';
import { agentDashboardRoutes } from './agent-dashboards';
import { agentDashboardTemplateRoutes } from './agent-dashboard-templates';

export const WRITE_LIMIT_PER_MINUTE = 60;
/**
 * 请求开始时页面就已归档、又带了 wait：最多挂这么久再返回 archived。按「直到 collected 才停」写循环的老脚本
 * 不会因为 archived 立即返回而空转；正在等的请求遇到归档仍立即返回。
 */
export const ARCHIVED_HOLD_SECONDS = 5;

function pageNotFound(deps: AppDeps, ref: string): ApiError {
  return notFound('page_not_found', `这个空间里没有页面 ${ref}`, {
    hint: `用 GET /api/v1/pages 列出这个空间的页面，或用 POST /api/v1/pages 新建；用法见 ${guideUrl(deps)}`,
    docs: guideUrl(deps, 'list'),
  });
}

function versionNotFound(deps: AppDeps, page: PageRow, version: number | null): ApiError {
  return notFound('version_not_found', version === null ? 'version 必须是正整数' : `页面没有第 ${version} 版`, {
    field: 'version',
    hint: `页面当前是第 ${page.current_version} 版；用 GET /api/v1/pages/${pageRef(page)} 查看。用法见 ${guideUrl(deps)}`,
    docs: guideUrl(deps, 'review'),
  });
}

/** 查询参数里的布尔值：true/1/yes 为真，false/0/no 或不传为假。 */
export function boolParam(deps: AppDeps, name: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  const v = value.toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  throw badRequest('invalid_request', `${name} 只能是 true 或 false`, {
    field: name,
    hint: `写成 ${name}=true 或 ${name}=false`,
    docs: guideUrl(deps, 'api'),
  });
}

/** 按题提交的进展（当前版本交过几批时才有）：还有没取走的批次、已交几题、还剩几题没定。 */
interface PartialProgress {
  open: boolean;
  decided: number;
  undecided: number;
  /** 「3 题」「2 题和 1 项细项」：没定的主要的题和细项分开说（见 undecidedCountText）。 */
  undecidedText: string;
  batch: number;
}

/** 当前版本按题提交的情况：交过的题（文档顺序）、没定的题、最新的批次号、有没有没取走的；这一版没有交过时为 null。 */
function partialState(db: Db, page: PageRow, review: ReviewRow | undefined) {
  const batches = listBatches(db, page.id, page.current_version);
  if (batches.length === 0) return null;
  const held = handedOver(db, page.id, page.current_version);
  const all = [...decisionsOfVersion(db, page.id, page.current_version).values()];
  const decisions = all.map((d) => d.id);
  const final = review?.state === 'submitted';
  const open = final ? [] : all.filter((d) => !held.has(d.id));
  const minors = open.filter(isMinor).length;
  return {
    batches,
    decided: decisions.filter((id) => held.has(id)),
    undecided: open.map((d) => d.id),
    undecidedText: undecidedCountText(open.length - minors, minors),
    batch: latestBatchNo(db, page.id, page.current_version, review)!,
    open: batches.some((b) => b.collected_at === null),
    final,
  };
}

/** 活页（事项、展示页）的状态说明：没有批阅结果，有变化就用同一个 slug 原地更新。 */
function liveStatusNext(page: PageRow, type: LivePageType): string {
  const ref = pageRef(page);
  const noun = PAGE_TYPE_NOUN[type];
  if (page.archived_at) return `这个${noun}已经被用户归档了：不要再更新它（PUT 会返回 409 page_archived）。确实还要继续时先问用户，请他在网站上恢复。`;
  return `这是${noun}，显示在空间的看板上，没有批阅结果，不用等。有变化时用 PUT /api/v1/pages/${ref} 原地更新；只是有进展用 POST /api/v1/pages/${ref}/notes。`;
}

/** type 是当前版本的类型：汇报只说「看没看」，不让 Agent 挂着 wait 等。partial：当前版本按题提交的进展（见 partialState）。 */
function pageStatusNext(page: PageRow, review: ReviewRow | undefined, type: PageType, partial: PartialProgress | null = null): string {
  const ref = pageRef(page);
  if (type === 'report') {
    if (page.archived_at) {
      if (page.status === 'reviewed') return `页面已归档，但用户归档前点的「已阅」还没取走，用 GET /api/v1/pages/${ref}/review 取结果，看有没有批注。`;
      return '页面已归档。用户可以在网站上恢复；你也可以用 PUT 发布新版本，发布后会自动取消归档。';
    }
    if (page.status === 'reviewed') return `用户已阅，用 GET /api/v1/pages/${ref}/review 取结果，看有没有批注。`;
    if (page.status === 'collected') return `批阅结果已经取走。需要修改时用 PUT /api/v1/pages/${ref} 发布新版本。`;
    return `用户还没看这份汇报（待阅）。汇报不用等：之后再用 GET /api/v1/pages/${ref}/review 取结果。`;
  }
  // 已经取走的「不归我管，别跟了」「先放着」：提醒别再发新版本、或者等什么时候再发（归档后、取走后查状态时都一样）
  const settled = page.status === 'collected' && review ? reviewVerdict(review) : null;
  if (settled === 'not_mine') return '用户说过这件事不归他管、别再跟了（结论 not_mine）：不要再为它发新版本或新页面。';
  if (settled === 'on_hold') {
    return `用户让这件事先放着（结论 on_hold）：不要催；等用户自己回来说，或者事情有了实质变化，再用 PUT /api/v1/pages/${ref} 发布新版本。`;
  }
  if (page.archived_at) {
    // 归档前已提交、还没取走的批阅照样能取
    if (page.status === 'reviewed') return `页面已归档，但用户归档前提交的批阅还没取走，用 GET /api/v1/pages/${ref}/review 取。`;
    if (partial?.open) return `页面已归档，但用户归档前先交的几题（只是其中一部分，整页没有结论）还没取走，用 GET /api/v1/pages/${ref}/review 取。`;
    return '页面已归档。用户可以在网站上恢复；你也可以用 PUT 发布新版本，发布后会自动取消归档。';
  }
  // 按题提交、整页还没有结论：先说清只交了一部分
  if (partial && page.status === 'pending') {
    const head = `用户按题提交了其中 ${partial.decided} 题，还有 ${partial.undecidedText}没定，整页还没有结论（结论 partial）。`;
    return partial.open
      ? `${head}第 ${partial.batch} 批还没取走：用 GET /api/v1/pages/${ref}/review 取，照取到的那几题去做，其余的继续等。`
      : `${head}交了的都已经取走：照它们去做；其余的继续等，用 GET /api/v1/pages/${ref}/review?wait=50 等下一批或整页结论。`;
  }
  if (page.status === 'reviewed') return `用户已提交批阅，用 GET /api/v1/pages/${ref}/review 取结果。`;
  if (page.status === 'collected') return `批阅结果已经取走。需要修改时用 PUT /api/v1/pages/${ref} 发布新版本。`;
  if (review?.state === 'draft') return `用户正在批阅（有草稿，还没提交）。用 GET /api/v1/pages/${ref}/review?wait=50 等结果。`;
  return `用户还没开始批阅。把 url 发给用户；之后用 GET /api/v1/pages/${ref}/review?wait=50 等结果。`;
}

/** Agent API /api/v1/*（子项 B2）：只认 Bearer key，所有查询限定在 key 所属的空间。 */
export function agentApiRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db } = deps;
  const auth = requireApiKey(deps);
  const writeLimiter = new RateLimiter(WRITE_LIMIT_PER_MINUTE, 60_000, () => deps.now().getTime());
  const waiters = new ReviewWaiters(deps.events);

  /** 写操作限速：每个 key 每分钟 60 次。挂在 auth 之后。 */
  const writeLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
    const key = c.get('apiKey');
    const r = writeLimiter.hit(key.id);
    if (!r.ok) {
      throw new ApiError(429, 'rate_limited', `写操作太频繁：每个 key 每分钟最多 ${WRITE_LIMIT_PER_MINUTE} 次`, {
        hint: `${r.retryAfterSec} 秒后再试；不要在循环里反复提交，先用 dry_run 校验好再发`,
        docs: guideUrl(deps, 'limits'),
        headers: { 'Retry-After': String(r.retryAfterSec) },
      });
    }
    return next();
  };

  const requirePage = (key: ApiKeyContext, ref: string): PageRow => {
    const page = findPageByRef(db, key.spaceId, ref);
    if (!page) throw pageNotFound(deps, ref);
    return page;
  };

  /** 查询参数 version 指定的版本；不传为当前版本。 */
  const requireVersion = (page: PageRow, raw: string | undefined): PageVersionRow => {
    const n = parsePositiveInt(raw);
    if (n === null) throw versionNotFound(deps, page, null);
    const version = n ?? page.current_version;
    const row = getPageVersion(db, page.id, version);
    if (!row) throw versionNotFound(deps, page, version);
    return row;
  };

  app.get('/me', auth, (c) => {
    const key = c.get('apiKey');
    const space = db.get<SpaceRow>('SELECT * FROM spaces WHERE id = ?', key.spaceId)!;
    return c.json({
      space: { id: space.id, name: space.name },
      key: { name: key.name, prefix: keyPrefix({ public_id: key.publicId }), scopes: ['publish', 'read'], expires_at: null },
      guide: guideUrl(deps),
      next: '建页面：POST /api/v1/pages，请求体是 Markdown（-H "Content-Type: text/markdown" --data-binary @plan.md）。格式见说明文档的 #format 一节。',
    });
  });

  app.post('/pages', auth, writeLimit, async (c) => {
    const key = c.get('apiKey');
    const dryRun = boolParam(deps, 'dry_run', c.req.query('dry_run'), false);
    const idemKey = readIdempotencyKey(deps, c.req.header('idempotency-key'));
    const input = await readPublishInput(deps, c);
    // 读请求体期间 key 可能被吊销；之后到写库都是同步的
    assertKeyActive(deps, key);
    const prep = preparePublish(deps, input);
    const useIdem = idemKey !== null && !prep.slug && !dryRun;
    if (useIdem) {
      const saved = findIdempotent(deps, key.id, idemKey, input.requestHash);
      if (saved) {
        c.header('Idempotent-Replayed', 'true');
        return c.json(saved.body as object, saved.status as 201);
      }
    }
    const result = db.tx(() => {
      const r = createPage(deps, key, prep, { dryRun });
      if (useIdem) saveIdempotent(deps, key.id, idemKey, input.requestHash, r.status, r.body);
      return r;
    });
    return c.json(result.body, result.status);
  });

  app.put('/pages/:ref', auth, writeLimit, async (c) => {
    const key = c.get('apiKey');
    const dryRun = boolParam(deps, 'dry_run', c.req.query('dry_run'), false);
    const page = requirePage(key, c.req.param('ref'));
    const input = await readPublishInput(deps, c);
    // 读请求体期间 key 可能被吊销；之后到写库都是同步的
    assertKeyActive(deps, key);
    const prep = preparePublish(deps, input);
    const result = publishVersion(deps, key, page.id, prep, { dryRun });
    if (result.published) deps.events.emitReviewChanged(page.id);
    return c.json(result.body);
  });

  app.get('/pages/:ref', auth, (c) => {
    const page = requirePage(c.get('apiKey'), c.req.param('ref'));
    const review = getReview(db, page.id, page.current_version);
    const type = versionType(db, page.id, page.current_version);
    if (isLiveType(type)) {
      return c.json({
        page: { ...pageSummary(deps, page, type), updated_at: page.updated_at },
        review: null,
        ...notesField(agentNotes(db, page.id)),
        next: liveStatusNext(page, type),
      });
    }
    const partial = partialState(db, page, review);
    let reviewObj: Record<string, unknown> | null = review
      ? {
          version: review.version,
          state: review.state,
          verdict: agentVerdict(reviewVerdict(review), type),
          submitted_at: review.submitted_at,
          collected_at: review.collected_at,
        }
      : null;
    if (reviewObj && partial) {
      // 按题提交：整页结论没提交时结论是 partial，时间按最新的一批；batch 每次有新的可取结果都会变
      const last = partial.batches.at(-1)!;
      reviewObj = {
        ...reviewObj,
        ...(partial.final
          ? {}
          : {
              verdict: 'partial',
              submitted_at: last.submitted_at,
              collected_at: partial.open ? null : last.collected_at,
            }),
        batch: partial.batch,
        decided: partial.decided,
        undecided: partial.undecided,
      };
    }
    return c.json({
      page: { ...pageSummary(deps, page, type), updated_at: page.updated_at },
      review: reviewObj,
      ...notesField(agentNotes(db, page.id)),
      next: pageStatusNext(
        page,
        review,
        type,
        partial ? { open: partial.open, decided: partial.decided.length, undecided: partial.undecided.length, undecidedText: partial.undecidedText, batch: partial.batch } : null,
      ),
    });
  });

  /** 回复和进展：不发新版本时写给用户的话（见 pages/notes.ts）。不改页面状态，不唤醒 review?wait=。 */
  app.post('/pages/:ref/notes', auth, writeLimit, async (c) => {
    const key = c.get('apiKey');
    const page = requirePage(key, c.req.param('ref'));
    const input = await readNoteInput(deps, c);
    // 读请求体期间 key 可能被吊销；之后到写库都是同步的
    assertKeyActive(deps, key);
    const result = writeNote(deps, key, page.id, input);
    return c.json(result.body, result.status);
  });

  app.get('/pages/:ref/notes', auth, (c) => {
    const page = requirePage(c.get('apiKey'), c.req.param('ref'));
    const notes = agentNotes(db, page.id);
    return c.json({ notes, next: notesListNext(page, notes) });
  });

  /** 事项的项目时间线（只读）：版本、state 和项目信息的变化、进展、挂着的方案汇报的发布和批阅。见 pages/timeline.ts。 */
  app.get('/pages/:ref/timeline', auth, (c) => {
    const page = requirePage(c.get('apiKey'), c.req.param('ref'));
    return c.json(agentTimeline(deps, page, { limit: c.req.query('limit'), before: c.req.query('before') }));
  });

  app.get('/pages/:ref/review', auth, async (c) => {
    const key = c.get('apiKey');
    const page = requirePage(key, c.req.param('ref'));
    const waitRaw = c.req.query('wait');
    let wait = 0;
    if (waitRaw !== undefined && waitRaw !== '') {
      if (!/^\d{1,6}$/.test(waitRaw)) {
        throw badRequest('invalid_request', 'wait 必须是 0–50 的整数（秒）', {
          field: 'wait',
          hint: '例如 ?wait=50；超过 50 按 50 处理',
          docs: guideUrl(deps, 'review'),
        });
      }
      wait = Math.min(Number(waitRaw), MAX_WAIT_SECONDS);
    }
    const { version } = requireVersion(page, c.req.query('version'));
    const peek = boolParam(deps, 'peek', c.req.query('peek'), false);
    const ref = pageRef(page);
    // 活页（事项、展示页）没有批阅结果：立即返回 live，不等待、不改任何状态
    const versionKind = versionType(db, page.id, version);
    if (isLiveType(versionKind)) {
      return c.json({ status: 'live', version, review: null, waited_seconds: 0, next: liveStatusNext(page, versionKind) });
    }
    // 按请求的这一版的类型说话：汇报不用等，也不要挂着 wait
    const report = versionKind === 'report';

    /** 请求的不是最新版本：这一版不会再有结果，按最新版本的类型说接下来怎么取。 */
    const staleNext = (fresh: PageRow): string => {
      const head = report
        ? `第 ${version} 版已经不是最新版本（现在是第 ${fresh.current_version} 版），这一版不会再有结果。`
        : `第 ${version} 版已经不是最新版本（现在是第 ${fresh.current_version} 版），用户只能批阅最新版本，这一版不会再有新的结果。`;
      return versionType(db, fresh.id, fresh.current_version) === 'report'
        ? `${head}最新版本是汇报，不用等：之后用 ${reportCollectHint(page)}。`
        : `${head}改用 GET /api/v1/pages/${ref}/review?wait=50 等最新版本。`;
    };

    /** 按题提交、交了的都已经取走、整页还没有结论时，pending 的 next：先说清已经交了几题、还有几题没定。其余情况为 null。 */
    const partialPendingNext = (fresh: PageRow): string | null => {
      const partial = partialState(db, fresh, getReview(db, fresh.id, fresh.current_version));
      if (!partial || partial.final || partial.open) return null;
      return (
        `用户按题提交了其中 ${partial.decided.length} 题（${partial.batch === 1 ? '第 1 批' : `第 1–${partial.batch} 批`}，你都已经取走了），还有 ${partial.undecidedText}没定，整页还没有结论。` +
        `照已经取走的那几题去做；其余的继续等：可以再调用一次 GET /api/v1/pages/${ref}/review?wait=50（wait 最多 50），或者先做别的事，过一会儿再来取。不要高频轮询。`
      );
    };

    /**
     * 取不到结果时的响应。页面已归档返回 archived（不会再有结果，让 Agent 别再等，多带 archived_at），优先于「这一版不是最新」；
     * 其余返回 pending。两者结构相同，只是 status 和 next 不同。
     */
    const noResult = (waitedSeconds: number) => {
      // 等待期间空间可能被删除
      const fresh = db.get<PageRow>('SELECT * FROM pages WHERE id = ? AND space_id = ?', page.id, key.spaceId);
      if (!fresh) throw pageNotFound(deps, ref);
      const archivedAt = fresh.archived_at;
      const stale = version < fresh.current_version;
      const body: Record<string, unknown> = {
        status: archivedAt ? 'archived' : 'pending',
        version,
        review: null,
        waited_seconds: waitedSeconds,
        ...(archivedAt ? { archived_at: archivedAt } : {}),
        next: archivedAt
          ? report
            ? `这个页面已经归档了（一般是用户在网站上归档的，通常表示这份不需要了），归档期间用户不能点「已阅」，不会有结果。不要再等，也不要再轮询这个接口；需要时先问用户怎么处理（用户恢复页面并看完后会让你来取）。如果还要推进，用 PUT /api/v1/pages/${ref} 发布新版本，发布后会自动取消归档、回到待阅。`
            : `这个页面已经归档了（一般是用户在网站上归档的，通常表示这份不需要了），归档期间用户不能提交批阅，不会有结果。不要再等，也不要再轮询这个接口；需要时先问用户怎么处理（用户恢复页面并批完后会让你来取）。如果还要推进，用 PUT /api/v1/pages/${ref} 发布新版本，发布后会自动取消归档、回到待批阅。`
          : stale
            ? staleNext(fresh)
            : report
              ? `用户还没看这份汇报。汇报不用等：先做别的事，之后再用 ${reportCollectHint(page)}。不要高频轮询。`
              : (partialPendingNext(fresh) ??
                `用户还没提交。可以再调用一次 GET /api/v1/pages/${ref}/review?wait=50 继续等（wait 最多 50），或者先做别的事，等用户说批完了再来取。不要高频轮询。`),
      };
      if (stale) body.current_version = fresh.current_version;
      return body;
    };

    // 先取结果：已提交没取走的，页面之后被归档也照样能取到。检查和订阅之间没有 await，提交、归档事件不会漏掉。
    // 按题提交、交了的都取走了、还有题没定时：带 wait 是要等下一批，不把上次取到的再给一遍（不带 wait、旧版本、已归档时照旧再给一遍）
    const partialReread = wait === 0 || version < page.current_version || page.archived_at !== null;
    const immediate = tryCollect(deps, key, page.id, version, peek, partialReread);
    if (immediate) return c.json(immediate);
    if (wait === 0 || version < page.current_version) return c.json(noResult(0));
    // 已经归档：不用等满 wait，挂一小会儿就返回 archived（见 ARCHIVED_HOLD_SECONDS）
    const archivedAtStart = page.archived_at !== null;
    const holdSeconds = archivedAtStart ? Math.min(wait, ARCHIVED_HOLD_SECONDS) : wait;
    if (!waiters.tryAcquire(key.id)) {
      throw new ApiError(429, 'too_many_waits', `这个 key 已经有 ${waiters.maxPerKey} 个请求在等待批阅结果`, {
        hint: '等已有的请求返回后再发起新的等待；同一个页面只需要一个等待',
        docs: guideUrl(deps, 'review'),
        headers: { 'Retry-After': String(holdSeconds) },
      });
    }
    const started = Date.now();
    try {
      // 发布了新版本或页面被归档：这一版不会再有结果，立即返回
      const NO_RESULT = Symbol('no-result');
      const result = await waiters.wait<Record<string, unknown> | typeof NO_RESULT>({
        pageId: page.id,
        timeoutMs: holdSeconds * 1000,
        signal: c.req.raw.signal,
        check: () => {
          const collected = tryCollect(deps, key, page.id, version, peek, false);
          if (collected) return collected;
          const fresh = db.get<{ current_version: number; archived_at: string | null }>(
            'SELECT current_version, archived_at FROM pages WHERE id = ?',
            page.id,
          );
          return fresh && (fresh.current_version > version || (!archivedAtStart && fresh.archived_at)) ? NO_RESULT : null;
        },
      });
      const waited = Math.min(holdSeconds, Math.round((Date.now() - started) / 1000));
      if (result === null || result === NO_RESULT) {
        assertKeyActive(deps, key);
        return c.json(noResult(waited));
      }
      return c.json(result);
    } finally {
      waiters.release(key.id);
    }
  });

  app.get('/pages', auth, (c) => {
    const key = c.get('apiKey');
    const pathRaw = c.req.query('path');
    let path: string | undefined;
    if (pathRaw !== undefined && pathRaw !== '') {
      const n = normalizeFolderPath(pathRaw);
      if (!n.ok) throw badRequest('invalid_request', n.message, { field: 'path', hint: n.hint, docs: guideUrl(deps, 'list') });
      path = n.path;
    }
    const recursive = boolParam(deps, 'recursive', c.req.query('recursive'), path === undefined);
    const status = c.req.query('status') || 'all';
    if (!isAgentStatusFilter(status)) {
      throw badRequest('invalid_request', 'status 只能是 pending、reviewed、collected、archived、live、all 之一', {
        field: 'status',
        hint: '例如 status=reviewed；live 是事项和展示页；不传为 all（不含已归档）',
        docs: guideUrl(deps, 'list'),
      });
    }
    const type = c.req.query('type') || 'all';
    if (!isPageTypeFilter(type)) {
      throw badRequest('invalid_request', 'type 只能是 plan、report、item、display 之一', {
        field: 'type',
        hint: 'type 只能是 plan、report、item、display 之一；不传为全部',
        docs: guideUrl(deps, 'list'),
      });
    }
    const cursorRaw = c.req.query('cursor');
    const cursor = cursorRaw ? decodeCursor(cursorRaw) : null;
    if (cursorRaw && !cursor) {
      throw badRequest('invalid_request', 'cursor 不合法', {
        field: 'cursor',
        hint: 'cursor 原样使用上一页响应里的 next_cursor',
        docs: guideUrl(deps, 'list'),
      });
    }
    const limitRaw = c.req.query('limit');
    let limit = 50;
    if (limitRaw !== undefined && limitRaw !== '') {
      const n = parsePositiveInt(limitRaw);
      if (!n) {
        throw badRequest('invalid_request', 'limit 必须是 1–200 的整数', { field: 'limit', hint: '例如 limit=50；超过 200 按 200 处理', docs: guideUrl(deps, 'list') });
      }
      limit = Math.min(n, 200);
    }
    return c.json(listPagesForAgent(deps, key.spaceId, { path, recursive, status, type, cursor, limit }));
  });

  app.get('/folders', auth, (c) => {
    const key = c.get('apiKey');
    const raw = c.req.query('path') || '/';
    const n = normalizeFolderPath(raw);
    if (!n.ok) throw badRequest('invalid_request', n.message, { field: 'path', hint: n.hint, docs: guideUrl(deps, 'folders') });
    const tree = folderTreeForAgent(db, key.spaceId, n.path);
    const next = tree.exists
      ? '目录在建页面时按 front matter 的 path 自动创建，不需要单独建。用 GET /api/v1/pages?path=<目录> 列出某个目录下的页面。'
      : `目录 ${n.path} 不存在。建页面时在 front matter 里写 path: ${n.path}，会自动创建。`;
    return c.json({ path: tree.path, pages: tree.pages, folders: tree.folders, next });
  });

  app.get('/pages/:ref/source', auth, (c) => {
    const page = requirePage(c.get('apiKey'), c.req.param('ref'));
    const row = requireVersion(page, c.req.query('version'));
    return c.body(row.source_md, 200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'X-Page-Version': String(row.version),
    });
  });

  app.post('/pages/:ref/archive', auth, writeLimit, (c) => {
    const page = requirePage(c.get('apiKey'), c.req.param('ref'));
    assertKeyActive(deps, c.get('apiKey'));
    archivePage(deps, page);
    const live = isLiveType(versionType(db, page.id, page.current_version));
    return c.json({
      page: { id: page.id, status: 'archived' },
      next: live
        ? '已归档，它不再出现在看板上。用户可以在网站上恢复；归档期间 PUT 会返回 409 page_archived。'
        : '已归档。用户可以在网站上恢复；你用 PUT 发布新版本时也会自动取消归档。',
    });
  });

  /** 这个 key 所在空间的看板：事项（卡片字段、更新时间、可能过时、挂在下面还没批的页面）和展示页。 */
  app.get('/board', auth, (c) => {
    const key = c.get('apiKey');
    const space = db.get<SpaceRow>('SELECT * FROM spaces WHERE id = ?', key.spaceId)!;
    return c.json({ space: { id: space.id, name: space.name }, ...boardForAgent(deps, key.spaceId) });
  });

  // 工作台：快照、自定义视图的模板。鉴权和写操作限速和上面共用一份
  app.route('/dashboards', agentDashboardRoutes(deps, { auth, writeLimit }));
  app.route('/dashboards', agentDashboardTemplateRoutes(deps, { auth, writeLimit }));

  return app;
}
