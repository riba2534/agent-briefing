/**
 * 页面详情里的 versionDiff：正在看的版本和紧挨着的上一版比改了什么（比较本身见 src/shared/briefing/version-diff.ts）。
 * 按 (page_id, version) 缓存在进程内：page_versions 只插入、不修改，第 N 版和第 N-1 版都不会变，结果也不会变，缓存不需要失效；
 * 只设条数上限，满了丢掉最早放进去的（写法同 page-type.ts）。一条结果通常只有几十个字符；
 * 章节标题、题干特别长、加起来超过 VERSION_DIFF_CACHE_ENTRY_CHARS 的不缓存，免得少数几页占住大块内存。
 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import type { ParsedBriefing } from '../../shared/briefing/types';
import { diffVersions, type VersionDiff } from '../../shared/briefing/version-diff';

export const VERSION_DIFF_CACHE_MAX = 5000;
/** 单条结果里的文字（章节标题、删掉的题干）超过这么多字符就不缓存，每次现算（仍然是线性的）。 */
export const VERSION_DIFF_CACHE_ENTRY_CHARS = 4096;

const caches = new WeakMap<Db, Map<string, VersionDiff | null>>();

function cacheOf(db: Db): Map<string, VersionDiff | null> {
  let cache = caches.get(db);
  if (!cache) {
    cache = new Map();
    caches.set(db, cache);
  }
  return cache;
}

const keyOf = (pageId: string, version: number) => `${pageId}#${version}`;

function textSize(diff: VersionDiff | null): number {
  if (!diff) return 0;
  let n = 0;
  for (const s of diff.sections) n += s.title?.length ?? 0;
  for (const d of diff.decisions) n += d.id.length;
  for (const d of diff.removedDecisions) n += d.id.length + d.question.length;
  return n;
}

function remember(db: Db, key: string, diff: VersionDiff | null): void {
  if (textSize(diff) > VERSION_DIFF_CACHE_ENTRY_CHARS) return;
  const cache = cacheOf(db);
  if (!cache.has(key) && cache.size >= VERSION_DIFF_CACHE_MAX) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, diff);
}

/**
 * 第 version 版和第 version-1 版比改了什么。第 1 版、上一版读不到或解析不出 front matter、比较时出错，都是 null：
 * 这只是辅助信息，不能让详情接口报错。出错的不缓存，其余（包括 null）都缓存。
 * source 是第 version 版的原文；parsedOf 取某一版的解析结果（详情里用 pageCarry 的，同一个请求里每版只解析一次）。
 */
export function versionDiffOf(
  deps: AppDeps,
  pageId: string,
  version: number,
  source: string,
  parsedOf: (version: number) => ParsedBriefing | null,
): VersionDiff | null {
  if (version < 2) return null;
  const { db } = deps;
  const key = keyOf(pageId, version);
  const cache = cacheOf(db);
  if (cache.has(key)) return cache.get(key)!;
  let diff: VersionDiff | null = null;
  try {
    const prev = db.get<{ source_md: string }>('SELECT source_md FROM page_versions WHERE page_id = ? AND version = ?', pageId, version - 1);
    const prevParsed = prev ? parsedOf(version - 1) : null;
    const curParsed = prevParsed?.frontMatter ? parsedOf(version) : null;
    if (prev && prevParsed?.frontMatter && curParsed?.frontMatter) {
      diff = diffVersions({ parsed: prevParsed, source: prev.source_md }, { parsed: curParsed, source }, version - 1);
    }
  } catch {
    // 出错不缓存：下次再算
    return null;
  }
  remember(db, key, diff);
  return diff;
}

/** 测试用：清空缓存、看缓存里有没有某一版。 */
export const versionDiffCacheForTest = {
  clear: (db: Db) => cacheOf(db).clear(),
  size: (db: Db) => cacheOf(db).size,
  has: (db: Db, pageId: string, version: number) => cacheOf(db).has(keyOf(pageId, version)),
};
