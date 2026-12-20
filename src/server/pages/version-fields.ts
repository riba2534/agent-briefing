/**
 * 每一版 front matter 里看板要用的字段（事项的 state、stage、next、due、project，活页的 refresh，方案、汇报挂的 item，
 * 方案的 approval）和事项的 stateSince。
 * 和 page-type.ts 一样按 (page_id, version) 缓存在进程内：page_versions 只插入、不修改，缓存不需要失效；
 * 只读原文开头一段，读不全 front matter 时再读整份。
 */
import type { Db } from '../db/db';
import { VersionCache } from '../lib/version-cache';
import { frontMatterInHead, frontMatterOf } from '../../shared/briefing/front-matter';
import type { ApprovalInfo, FrontMatter, ItemState, ProjectInfo, RefreshSpec, StageInfo } from '../../shared/briefing/types';
import { PAGE_TYPE_CACHE_MAX, readVersionHead, readVersionSource, versionType } from './page-type';

/** 某一版 front matter 里看板要用的字段。 */
export interface VersionFields {
  state: ItemState | null;
  stage: StageInfo | null;
  next: string | null;
  due: string | null;
  refresh: RefreshSpec | null;
  /** 方案、汇报挂在哪件事项上（事项的 slug）。 */
  item: string | null;
  /** 事项的项目信息（Agent 本地策略的展示副本）。 */
  project: ProjectInfo | null;
  /** 方案的审批信息。 */
  approval: ApprovalInfo | null;
}

const EMPTY_FIELDS: VersionFields = { state: null, stage: null, next: null, due: null, refresh: null, item: null, project: null, approval: null };

/** 每一版的卡片字段。 */
const versionFieldsCache = new VersionCache<VersionFields>(PAGE_TYPE_CACHE_MAX);

/** 每一版的 stateSince（往回找连续同一 state 的最早那一版的发布时间）：同一版永远不变。 */
const stateSinceCache = new VersionCache<string>(PAGE_TYPE_CACHE_MAX);

/** 某一版原文开头的 front matter（读不全时读整份）；版本不存在或没有 front matter 为 null。不缓存（时间线这类按需的读取用）。 */
export function versionFrontMatter(db: Db, pageId: string, version: number): FrontMatter | null {
  const head = readVersionHead(db, pageId, version);
  if (!head) return null;
  const source = frontMatterInHead(head.head, head.complete) ? head.head : (readVersionSource(db, pageId, version) ?? '');
  return frontMatterOf(source);
}

/** 某个页面第 version 版 front matter 里的卡片字段；版本不存在、没有 front matter 时都是 null，不缓存版本不存在的。 */
export function versionFields(db: Db, pageId: string, version: number): VersionFields {
  const hit = versionFieldsCache.get(db, pageId, version);
  if (hit) return hit;
  const head = readVersionHead(db, pageId, version);
  if (!head) return EMPTY_FIELDS;
  const source = frontMatterInHead(head.head, head.complete) ? head.head : (readVersionSource(db, pageId, version) ?? '');
  const fm = frontMatterOf(source);
  // 解析出来的字符串是原文的切片，直接存会让缓存一直占着整段原文（最多 1 MiB）；存一份扁平的拷贝
  const fields: VersionFields = fm
    ? (JSON.parse(
        JSON.stringify({
          state: fm.state,
          stage: fm.stage,
          next: fm.next,
          due: fm.due,
          refresh: fm.refresh,
          item: fm.item,
          project: fm.project,
          approval: fm.approval,
        }),
      ) as VersionFields)
    : EMPTY_FIELDS;
  versionFieldsCache.set(db, pageId, version, fields);
  return fields;
}

/**
 * 当前这个 state 从什么时候开始：从 version 往回找连续同一 state 的事项版本，取最早那一版的发布时间。
 * 往回走只看各版的类型和 state（都有缓存）；碰到已经算过 stateSince 的同 state 版本就直接用它。
 * 发布时间排在原文后面（读它要沿着溢出页读），只读最后找到的那一版的。
 */
export function stateSinceOf(db: Db, pageId: string, version: number): string | null {
  const hit = stateSinceCache.get(db, pageId, version);
  if (hit) return hit;
  const state = versionFields(db, pageId, version).state;
  let earliest = version;
  let since: string | undefined;
  for (let v = version - 1; v >= 1; v--) {
    if (versionType(db, pageId, v) !== 'item' || versionFields(db, pageId, v).state !== state) break;
    since = stateSinceCache.get(db, pageId, v);
    if (since) break;
    earliest = v;
  }
  since ??= db.get<{ created_at: string }>('SELECT created_at FROM page_versions WHERE page_id = ? AND version = ?', pageId, earliest)?.created_at;
  if (!since) return null;
  stateSinceCache.set(db, pageId, version, since);
  return since;
}
