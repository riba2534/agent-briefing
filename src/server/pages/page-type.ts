/**
 * 页面类型（方案 plan / 汇报 report）：库里没有这一列，由每一版的原文用 pageTypeOf 算出。
 * 结果按 page_versions.content_hash（原文的 SHA-256）缓存在进程内：类型是内容的纯函数，同一个哈希永远是同一个类型，
 * 缓存不需要失效；只设一个条数上限，满了丢掉最早放进去的。发布时 preparePublish 会先把新内容的类型放进来。
 */
import type { Db } from '../db/db';
import { pageTypeOf } from '../../shared/briefing/front-matter';
import type { PageType } from '../../shared/briefing/types';

export const PAGE_TYPE_CACHE_MAX = 100_000;

const cache = new Map<string, PageType>();

/** 记下某份内容的类型（已经算过、或发布时核对过的）。 */
export function rememberPageType(contentHash: string, type: PageType): void {
  if (cache.has(contentHash)) return;
  if (cache.size >= PAGE_TYPE_CACHE_MAX) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(contentHash, type);
}

/** 已经知道哈希的某一版：缓存没命中时按 (page_id, version) 取原文算一次。版本不存在按 plan，不缓存。 */
export function pageTypeByHash(db: Db, contentHash: string, pageId: string, version: number): PageType {
  const hit = cache.get(contentHash);
  if (hit) return hit;
  const row = db.get<{ source_md: string }>('SELECT source_md FROM page_versions WHERE page_id = ? AND version = ?', pageId, version);
  if (!row) return 'plan';
  const type = pageTypeOf(row.source_md);
  rememberPageType(contentHash, type);
  return type;
}

/** 已经读出整行（带原文）的某一版。 */
export function pageTypeOfVersion(row: { content_hash: string; source_md: string }): PageType {
  const hit = cache.get(row.content_hash);
  if (hit) return hit;
  const type = pageTypeOf(row.source_md);
  rememberPageType(row.content_hash, type);
  return type;
}

/** 某个页面第 version 版的类型；版本不存在按 plan。 */
export function versionType(db: Db, pageId: string, version: number): PageType {
  const row = db.get<{ content_hash: string }>('SELECT content_hash FROM page_versions WHERE page_id = ? AND version = ?', pageId, version);
  return row ? pageTypeByHash(db, row.content_hash, pageId, version) : 'plan';
}

/** 列表行（页面行带上当前版本的 content_hash，没有版本行时为 null）的类型。 */
export function currentPageType(db: Db, row: { id: string; current_version: number; content_hash: string | null }): PageType {
  return row.content_hash === null ? 'plan' : pageTypeByHash(db, row.content_hash, row.id, row.current_version);
}

/** Agent API 的 page 对象、列表项：只有汇报才多一个 type 字段，方案的响应和以前逐字相同。 */
export function reportTypeField(type: PageType): { type?: 'report' } {
  return type === 'report' ? { type: 'report' } : {};
}

/** 测试用：清空缓存、看缓存里有多少条。 */
export const pageTypeCacheForTest = {
  clear: () => cache.clear(),
  size: () => cache.size,
  has: (contentHash: string) => cache.has(contentHash),
};
