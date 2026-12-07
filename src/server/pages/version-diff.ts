/**
 * 页面详情里的 versionDiff：正在看的版本和紧挨着的上一版比改了什么（比较本身见 src/shared/briefing/version-diff.ts）。
 * 按 (page_id, version) 缓存在进程内（见 lib/version-cache.ts）：第 N 版和第 N-1 版都不会变，结果也不会变。
 * 一条结果通常只有几十个字符；章节标题、题干特别长、加起来超过 VERSION_DIFF_CACHE_ENTRY_CHARS 的不缓存，免得少数几页占住大块内存。
 */
import type { AppDeps } from '../context';
import { VersionCache } from '../lib/version-cache';
import { diffVersions, type DiffSide, type VersionDiff } from '../../shared/briefing/version-diff';

export const VERSION_DIFF_CACHE_MAX = 5000;
/** 单条结果里的文字（章节标题、删掉的题干）超过这么多字符就不缓存，每次现算（仍然是线性的）。 */
export const VERSION_DIFF_CACHE_ENTRY_CHARS = 4096;

/** 每一版和上一版的比较结果（测试里用 clear、has 看缓存）。 */
export const versionDiffCache = new VersionCache<VersionDiff | null>(VERSION_DIFF_CACHE_MAX);

function textSize(diff: VersionDiff): number {
  let n = 0;
  for (const s of diff.sections) n += s.title?.length ?? 0;
  for (const d of diff.decisions) n += d.id.length;
  for (const d of diff.removedDecisions) n += d.id.length + d.question.length;
  return n;
}

/**
 * 第 version 版和第 version-1 版比改了什么。第 1 版、上一版读不到或解析不出 front matter、比较时出错，都是 null：
 * 这只是辅助信息，不能让详情接口报错。出错的不缓存，其余（包括 null）都缓存。
 * sideOf 取某一版的原文和解析结果（详情里用 pageCarry 的，同一个请求里每版只读、只解析一次）。
 */
export function versionDiffOf(deps: AppDeps, pageId: string, version: number, sideOf: (version: number) => DiffSide | null): VersionDiff | null {
  if (version < 2) return null;
  const { db } = deps;
  if (versionDiffCache.has(db, pageId, version)) return versionDiffCache.get(db, pageId, version)!;
  let diff: VersionDiff | null = null;
  try {
    const prev = sideOf(version - 1);
    const cur = prev?.parsed.frontMatter ? sideOf(version) : null;
    if (prev && cur?.parsed.frontMatter) {
      // 章节标题等字符串是原文的切片，直接存会让缓存一直占着整份原文（最多 1 MiB × 2）；存一份扁平的拷贝
      diff = JSON.parse(JSON.stringify(diffVersions(prev, cur, version - 1))) as VersionDiff;
    }
  } catch {
    // 出错不缓存：下次再算
    return null;
  }
  if (!diff || textSize(diff) <= VERSION_DIFF_CACHE_ENTRY_CHARS) versionDiffCache.set(db, pageId, version, diff);
  return diff;
}
