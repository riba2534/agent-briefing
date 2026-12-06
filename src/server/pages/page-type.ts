/**
 * 页面类型（方案 plan / 汇报 report）：库里没有这一列，由每一版的原文用 pageTypeOf 算出。
 * 按 (page_id, version) 缓存在进程内：page_versions 只插入、不修改，同一版的类型永远不变，缓存不需要失效；
 * 只设一个条数上限，满了丢掉最早放进去的。
 * 列表、计数只需要 pages 表上的 (id, current_version) 就能查类型，不用为了类型去连 page_versions：
 * source_md 可能有 1 MiB（内联图片），排在它后面的列要沿着溢出页读。
 * 带选择题的版本一律按方案：新程序不接受带选择题的汇报，只有上线前旧程序存下的、front matter 里恰好写了 type: report 的方案
 * 会这样，它们照旧当方案（答案和结论不丢）。前端用同一条规则（src/web/review/ReviewView.tsx 的 pageType）。
 */
import type { Db } from '../db/db';
import { pageTypeOf, pageTypeOfHead } from '../../shared/briefing/front-matter';
import type { PageType } from '../../shared/briefing/types';

export const PAGE_TYPE_CACHE_MAX = 100_000;
/** 缓存没命中时先只读原文开头这么多个字符：front matter 在最前面，整份原文可能有 1 MiB。读不全 front matter 时再读整份。 */
export const PAGE_TYPE_HEAD_CHARS = 4096;

const caches = new WeakMap<Db, Map<string, PageType>>();

function cacheOf(db: Db): Map<string, PageType> {
  let cache = caches.get(db);
  if (!cache) {
    cache = new Map();
    caches.set(db, cache);
  }
  return cache;
}

const keyOf = (pageId: string, version: number) => `${pageId}#${version}`;

/** 记下某一版的类型（发布时已经核对过、或刚算出来的）。已有的条目直接覆盖：发布的事务回滚后，同一版本号可能再发一次。 */
export function rememberPageType(db: Db, pageId: string, version: number, type: PageType): void {
  const cache = cacheOf(db);
  const key = keyOf(pageId, version);
  if (!cache.has(key) && cache.size >= PAGE_TYPE_CACHE_MAX) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, type);
}

/** 某个页面第 version 版的类型；版本不存在按 plan，不缓存。 */
export function versionType(db: Db, pageId: string, version: number): PageType {
  const hit = cacheOf(db).get(keyOf(pageId, version));
  if (hit) return hit;
  const head = db.get<{ head: string; decision_count: number }>(
    'SELECT substr(source_md, 1, ?) AS head, decision_count FROM page_versions WHERE page_id = ? AND version = ?',
    PAGE_TYPE_HEAD_CHARS + 1,
    pageId,
    version,
  );
  if (!head) return 'plan';
  let type = head.decision_count > 0 ? 'plan' : pageTypeOfHead(head.head, head.head.length <= PAGE_TYPE_HEAD_CHARS);
  if (type === null) {
    const full = db.get<{ source_md: string }>('SELECT source_md FROM page_versions WHERE page_id = ? AND version = ?', pageId, version);
    type = full ? pageTypeOf(full.source_md) : 'plan';
  }
  rememberPageType(db, pageId, version, type);
  return type;
}

/** 已经读出整行（带原文）的某一版。 */
export function pageTypeOfVersion(db: Db, row: { page_id: string; version: number; source_md: string; decision_count: number }): PageType {
  const hit = cacheOf(db).get(keyOf(row.page_id, row.version));
  if (hit) return hit;
  const type = row.decision_count > 0 ? 'plan' : pageTypeOf(row.source_md);
  rememberPageType(db, row.page_id, row.version, type);
  return type;
}

/** 页面当前版本的类型。 */
export function currentPageType(db: Db, page: { id: string; current_version: number }): PageType {
  return versionType(db, page.id, page.current_version);
}

/** Agent API 的 page 对象、列表项：只有汇报才多一个 type 字段，方案的响应和以前逐字相同。 */
export function reportTypeField(type: PageType): { type?: 'report' } {
  return type === 'report' ? { type: 'report' } : {};
}

/** 测试用：清空缓存、看缓存里有多少条。 */
export const pageTypeCacheForTest = {
  clear: (db: Db) => cacheOf(db).clear(),
  size: (db: Db) => cacheOf(db).size,
  has: (db: Db, pageId: string, version: number) => cacheOf(db).has(keyOf(pageId, version)),
};
