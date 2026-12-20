/**
 * 页面相关服务共用的小工具：行查询、状态换算、链接、答案和锚点的反序列化。
 */
import type { AppDeps, ApiKeyContext } from '../context';
import { guideUrl } from '../context';
import type { Db } from '../db/db';
import type { AnnotationRow, PageRow, PageVersionRow, ReviewRow } from '../auth/rows';
import { folderPath } from '../folders';
import { unauthorized } from '../lib/errors';
import { parseBriefing } from '../../shared/briefing';
import { validCarriedFrom } from '../../shared/briefing/answers';
import { isLiveType, type AnnotationAnchor, type LivePageType, type PageType, type ParsedBriefing, type ReviewAnswers } from '../../shared/briefing/types';
import type { AnnotationPlacement, PageStatusDTO } from '../../shared/web-api';
import { typeField } from './page-type';
import { agentApproval, agentProject } from './project';
import { VERDICT_KEY } from './verdict';
import { versionFields } from './version-fields';

/**
 * 重新确认 key 仍然有效（没被吊销、空间所有者没被停用，条件同 requireApiKey）。
 * 鉴权中间件只在请求开始时检查一次；读完请求体、wait 挂起之后，取走结果或写库之前要再查一次。
 */
export function assertKeyActive(deps: AppDeps, key: ApiKeyContext): void {
  const row = deps.db.get<{ revoked_at: string | null }>(
    `SELECT k.revoked_at FROM api_keys k JOIN spaces s ON s.id = k.space_id JOIN users u ON u.id = s.owner_id
     WHERE k.id = ? AND k.space_id = ? AND u.disabled_at IS NULL`,
    key.id,
    key.spaceId,
  );
  if (!row) {
    throw unauthorized('invalid_key', 'API key 无效', {
      hint: '检查 key 是否完整复制（以 abk_ 开头）；找不到原 key 就在网站上新建一个',
      docs: guideUrl(deps, 'auth'),
    });
  }
  if (row.revoked_at) {
    throw unauthorized('key_revoked', '这个 API key 已被吊销', {
      hint: '请用户在网站的「空间设置 · API key」里新建一个 key 交给你',
      docs: guideUrl(deps, 'auth'),
    });
  }
}

/** 界面和 API 上显示的状态：已归档优先。 */
export function effectiveStatus(page: Pick<PageRow, 'status' | 'archived_at'>): PageStatusDTO {
  return page.archived_at ? 'archived' : page.status;
}

/**
 * 给 Agent 看的状态：按题提交时，用户先交的几题还没被取走，页面在网页上仍是待批阅（还有题没定），
 * 对 Agent 来说是「有结果可取」，显示为 reviewed（GET /api/v1/pages?status=reviewed 也按这个筛）。其余同 effectiveStatus。
 */
export function agentStatus(db: Db, page: Pick<PageRow, 'id' | 'status' | 'archived_at' | 'current_version'>): PageStatusDTO {
  const status = effectiveStatus(page);
  return status === 'pending' ? agentStatusOf(status, hasUncollectedBatch(db, page.id, page.current_version)) : status;
}

/** agentStatus 的规则本身：已经知道当前版本有没有没取走的批次时（列表一次查好）直接用。 */
export function agentStatusOf(status: PageStatusDTO, openBatch: boolean): PageStatusDTO {
  return status === 'pending' && openBatch ? 'reviewed' : status;
}

/** 某一版有没有 Agent 还没取走的按题提交批次。 */
export function hasUncollectedBatch(db: Db, pageId: string, version: number): boolean {
  return !!db.get('SELECT 1 FROM review_batches WHERE page_id = ? AND version = ? AND collected_at IS NULL LIMIT 1', pageId, version);
}

export function pageUrl(deps: AppDeps, pageId: string): string {
  return `${deps.config.publicUrl}/p/${pageId}`;
}

/** 说明文档的地址；anchor 是小节锚点（不带 #）。 */
/** 给 Agent 看的页面引用：有 slug 用 slug，否则用 id。 */
export function pageRef(page: Pick<PageRow, 'id' | 'slug'>): string {
  return page.slug ?? page.id;
}

/** 汇报不用等结果：之后用不带 wait 的 review 取。 */
export function reportCollectHint(page: Pick<PageRow, 'id' | 'slug'>): string {
  return `GET /api/v1/pages/${pageRef(page)}/review 取（不带 wait）`;
}

/**
 * Agent API 响应里的 page 对象。type 是当前版本的类型，汇报时多一个 type: report。
 * 活页（事项、展示页）：status 是 live（已归档为 archived），带 type；事项另带 state、stage、next、due、project。
 * 方案写了 approval 时多一个 approval（没写的方案和以前逐字相同）。
 */
export function pageSummary(deps: AppDeps, page: PageRow, type: PageType) {
  const live = isLiveType(type);
  return {
    id: page.id,
    slug: page.slug,
    title: page.title,
    ...typeField(type),
    path: folderPath(deps.db, page.folder_id),
    status: live ? liveAgentStatus(page) : agentStatus(deps.db, page),
    version: page.current_version,
    url: pageUrl(deps, page.id),
    ...(live ? itemCardFields(deps.db, page, type) : approvalField(deps.db, page, type)),
  };
}

/** Agent API 里活页的 status：live，已归档为 archived。 */
export function liveAgentStatus(page: Pick<PageRow, 'archived_at'>): 'live' | 'archived' {
  return page.archived_at ? 'archived' : 'live';
}

/** Agent API 的活页对象里事项多带的卡片字段（state、stage、next、due、project）；展示页没有。 */
export function itemCardFields(db: Db, page: Pick<PageRow, 'id' | 'current_version'>, type: LivePageType) {
  if (type !== 'item') return {};
  const f = versionFields(db, page.id, page.current_version);
  return { state: f.state, stage: f.stage, next: f.next, due: f.due, project: agentProject(f.project) };
}

/** 方案当前版本写了 approval 时的 { approval }；没写、不是方案时为空对象（响应和以前逐字相同）。 */
export function approvalField(db: Db, page: Pick<PageRow, 'id' | 'current_version'>, type: PageType) {
  if (type !== 'plan') return {};
  const approval = agentApproval(versionFields(db, page.id, page.current_version).approval);
  return approval ? { approval } : {};
}

/** 归档页面；已归档的不动。归档后不会再有结果，唤醒挂着的 review?wait=，让它们立即返回 archived。 */
export function archivePage(deps: AppDeps, page: PageRow): void {
  if (page.archived_at) return;
  const now = deps.now().toISOString();
  deps.db.run('UPDATE pages SET archived_at = ?, updated_at = ? WHERE id = ? AND space_id = ?', now, now, page.id, page.space_id);
  deps.events.emitReviewChanged(page.id);
}

export function getPageVersion(db: Db, pageId: string, version: number): PageVersionRow | undefined {
  return db.get<PageVersionRow>('SELECT * FROM page_versions WHERE page_id = ? AND version = ?', pageId, version);
}

export function getReview(db: Db, pageId: string, version: number): ReviewRow | undefined {
  return db.get<ReviewRow>('SELECT * FROM reviews WHERE page_id = ? AND version = ?', pageId, version);
}

export function getPage(db: Db, pageId: string): PageRow | undefined {
  return db.get<PageRow>('SELECT * FROM pages WHERE id = ?', pageId);
}

/** 某一版的批注，按写的先后。 */
export function listAnnotations(db: Db, pageId: string, version: number): AnnotationRow[] {
  return db.all<AnnotationRow>('SELECT * FROM annotations WHERE page_id = ? AND version = ? ORDER BY created_at, id', pageId, version);
}

/** 解析某个版本的原文。入库前已经校验过，这里不再报错，只取块和选择题。 */
export function parseSource(deps: AppDeps, source: string): ParsedBriefing {
  return parseBriefing(source, { docsUrl: guideUrl(deps) });
}

/** 库里的 answers JSON → 各题的答案。记结论的保留键（见 verdict.ts）不是答案，去掉。 */
export function parseAnswersJson(json: string): ReviewAnswers {
  try {
    const v = JSON.parse(json) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const answers = v as ReviewAnswers;
      if (Object.hasOwn(answers, VERDICT_KEY)) delete answers[VERDICT_KEY];
      return answers;
    }
  } catch {
    /* 损坏的数据按空答案处理 */
  }
  return {};
}

/**
 * 从没随批阅提交的旧版本带过来的批注，在 anchor JSON 里多记的 carried：
 * 原本写在第几版、哪个块、哪一节（第一次搬时记下，之后再搬不变），以及在现在所属版本里的定位方式。
 * 只给网页用，给 Agent 的结果里只出现 from_version。
 */
export interface CarriedInfo {
  fromVersion: number;
  fromBlock: string;
  fromSection: string | null;
  placement: AnnotationPlacement;
}

const PLACEMENTS: readonly AnnotationPlacement[] = ['quote', 'block', 'section', 'page'];

function parseCarried(v: unknown): CarriedInfo | null {
  if (!v || typeof v !== 'object') return null;
  const c = v as Partial<Record<keyof CarriedInfo, unknown>>;
  const fromVersion = validCarriedFrom(c.fromVersion);
  if (fromVersion === null) return null;
  if (typeof c.fromBlock !== 'string') return null;
  if (c.fromSection !== null && typeof c.fromSection !== 'string') return null;
  if (!PLACEMENTS.includes(c.placement as AnnotationPlacement)) return null;
  return { fromVersion, fromBlock: c.fromBlock, fromSection: c.fromSection, placement: c.placement as AnnotationPlacement };
}

/** 解析批注行的 anchor 列：锚点本身（不含 carried）和带过来的信息（没有或损坏为 null）。 */
export function parseStoredAnchor(json: string): { anchor: AnnotationAnchor; carried: CarriedInfo | null } {
  try {
    const v = JSON.parse(json) as (AnnotationAnchor & { carried?: unknown }) | null;
    if (v && typeof v === 'object' && (v.type === 'text' || v.type === 'block')) {
      const { carried, ...anchor } = v;
      const block = typeof anchor.block === 'string' ? anchor.block : '';
      const section = typeof anchor.section === 'string' ? anchor.section : null;
      const q = anchor.type === 'text' ? (anchor as { quote?: unknown }).quote : undefined;
      const quote =
        q && typeof q === 'object' && typeof (q as { exact?: unknown }).exact === 'string'
          ? {
              exact: (q as { exact: string }).exact,
              prefix: typeof (q as { prefix?: unknown }).prefix === 'string' ? (q as { prefix: string }).prefix : '',
              suffix: typeof (q as { suffix?: unknown }).suffix === 'string' ? (q as { suffix: string }).suffix : '',
            }
          : null;
      // 文字批注的 quote 损坏时按整段批注处理，不让详情和结果 500
      const clean: AnnotationAnchor = quote ? { type: 'text', block, section, quote } : { type: 'block', block, section };
      return { anchor: clean, carried: parseCarried(carried) };
    }
  } catch {
    /* 落到下面的兜底 */
  }
  return { anchor: { type: 'block', block: '', section: null }, carried: null };
}

/** 写回 anchor 列：锚点加上 carried。 */
export function storedAnchorJson(anchor: AnnotationAnchor, carried: CarriedInfo): string {
  return JSON.stringify({ ...anchor, carried });
}

/** 查询参数里的正整数；没传返回 undefined，不合法返回 null。 */
export function parsePositiveInt(value: string | undefined): number | undefined | null {
  if (value === undefined || value === '') return undefined;
  if (!/^\d{1,9}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 ? n : null;
}
