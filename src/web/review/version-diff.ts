/**
 * 和上一版比改了什么（服务端算好的 versionDiff）在批阅页上的说法：页首的一行总括、二级标题和目录旁的记号、题目卡片上的记号。
 * 都是纯函数。旧服务端不返回 versionDiff（undefined）、第 1 版（null）时什么都不标；不认识的变化类型（更新的服务端加的）跳过。
 * 题目卡片上的记号和「沿用上一版答案」的提示是一套说法：沿用提示已经说了的（推荐已改、这道题和第 N 版不同、上一版选的选项没有了），这里不再重复。
 */
import type { Decision, TocEntry } from '../../shared/briefing/types';
import type { DecisionChange, HeaderField, SectionDiff, VersionDiff } from '../../shared/briefing/version-diff';
import type { DecisionCarry } from './carry';

export type SectionMark = 'changed' | 'added';

export const SECTION_MARK_LABEL: Record<SectionMark, string> = { changed: '改过', added: '新加' };

export const DECISION_CHANGE_LABEL: Record<DecisionChange, string> = {
  added: '新增',
  question: '题目改了',
  options: '选项变了',
  recommended: '推荐变了',
};

const HEADER_LABEL: Record<HeaderField, string> = {
  title: '标题',
  summary: '摘要',
  stage: '进度',
  recommendation: 'Agent 推荐',
  type: '页面类型',
  outcome: '结果',
  links: '相关链接',
};

/** 总括里每类最多点名几项，其余写「等 N 节 / 题」。 */
const LISTED_MAX = 4;
/** 总括里章节名、题干最多显示的字数（按码点截）。 */
const NAME_MAX = 16;

const sectionsOf = (diff: VersionDiff): SectionDiff[] => diff.sections ?? [];

/** 目录项和正文标题的块 id：按（标题文字，同名的第几个）找。 */
function headingIds(toc: readonly TocEntry[]): Map<string, string> {
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  for (const t of toc) {
    const n = seen.get(t.text) ?? 0;
    seen.set(t.text, n + 1);
    out.set(`${n}\u0000${t.text}`, t.blockId);
  }
  return out;
}

const headingKey = (s: SectionDiff) => `${s.occurrence}\u0000${s.title}`;

/** 二级标题（块 id）→ 记号：改过、新加。删掉的章节正文里已经没有了，只在总括里写。 */
export function sectionMarks(toc: readonly TocEntry[], diff: VersionDiff | null | undefined): Map<string, SectionMark> {
  const out = new Map<string, SectionMark>();
  if (!diff) return out;
  const ids = headingIds(toc);
  for (const s of sectionsOf(diff)) {
    if (s.title === null || (s.change !== 'changed' && s.change !== 'added')) continue;
    const id = ids.get(headingKey(s));
    if (id) out.set(id, s.change);
  }
  return out;
}

/** 题目 id → 这道题的变化。 */
export function decisionChanges(diff: VersionDiff | null | undefined): Map<string, DecisionChange[]> {
  return new Map((diff?.decisions ?? []).map((d) => [d.id, d.changes]));
}

/**
 * 题目卡片上要标的变化：沿用提示已经说了的不再标——
 * 推荐已改（沿用的答案没采纳新推荐）时不标「推荐变了」；「这道题和第 N 版不同」时不标「题目改了」「选项变了」；
 * 「上一版选的选项没有了」时不标「选项变了」。
 */
export function decisionTags(changes: readonly DecisionChange[] | undefined, carry: DecisionCarry | null): DecisionChange[] {
  if (!changes) return [];
  return changes.filter((c) => {
    if (!Object.hasOwn(DECISION_CHANGE_LABEL, c)) return false;
    if (c === 'recommended') return !carry?.recChanged;
    if (c === 'question') return !carry?.changed;
    if (c === 'options') return !carry?.changed && !carry?.gone;
    return true;
  });
}

/** 总括的一段：普通文字，或可以点、跳到那一节的章节名。 */
export type NotePart = string | { text: string; blockId: string };

function clip(text: string, max = NAME_MAX): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

/** 一、两、3、4……：「一节」「两节」「3 节」。 */
function countWord(n: number): string {
  if (n === 1) return '一';
  if (n === 2) return '两';
  return `${n} `;
}

/** 「改了开头部分和「方案」「风险」两节」：verb + 开头部分 + 章节名（改过、新加的可以点）。 */
function sectionPhrase(verb: string, list: SectionDiff[], ids: Map<string, string> | null): NotePart[] {
  const lead = list.some((s) => s.title === null);
  const named = list.filter((s) => s.title !== null);
  const out: NotePart[] = [verb];
  if (lead) out.push(named.length > 0 ? '开头部分和' : '开头部分');
  if (named.length === 0) return out;
  for (const s of named.slice(0, LISTED_MAX)) {
    const text = `「${clip(s.title!)}」`;
    const blockId = ids?.get(headingKey(s));
    out.push(blockId ? { text, blockId } : text);
  }
  out.push(named.length > LISTED_MAX ? `等 ${named.length} 节` : `${countWord(named.length)}节`);
  return out;
}

/** 「第 1、3 题」，太多时「第 1、2、3、4 等 9 题」。 */
function questionNumbers(indices: number[]): string {
  const shown = indices.slice(0, LISTED_MAX).join('、');
  return indices.length > LISTED_MAX ? `第 ${shown} 等 ${indices.length} 题` : `第 ${shown} 题`;
}

const ASPECT: Partial<Record<DecisionChange, string>> = { question: '题目', options: '选项', recommended: '推荐' };

function decisionPhrases(diff: VersionDiff, decisions: readonly Decision[]): string[] {
  const index = new Map(decisions.map((d, i) => [d.id, i + 1]));
  const added: number[] = [];
  // 同样几处变了的题合在一起说：「第 1、3 题的推荐变了」
  const groups = new Map<string, number[]>();
  for (const d of diff.decisions ?? []) {
    const n = index.get(d.id);
    if (n === undefined) continue;
    if (d.changes.includes('added')) {
      added.push(n);
      continue;
    }
    const aspects = d.changes.flatMap((c) => (ASPECT[c] ? [ASPECT[c]] : []));
    if (aspects.length === 0) continue;
    const key = aspects.join('、');
    const nums = groups.get(key);
    if (nums) nums.push(n);
    else groups.set(key, [n]);
  }
  const out: string[] = [];
  if (added.length > 0) out.push(`新增${questionNumbers(added)}`);
  for (const [aspects, nums] of groups) out.push(`${questionNumbers(nums)}的${aspects}${aspects === '题目' ? '改了' : '变了'}`);
  const removed = diff.removedDecisions ?? [];
  if (removed.length > 0) {
    const names = removed
      .slice(0, LISTED_MAX)
      .map((d) => `「${clip(d.question)}」`)
      .join('');
    if (removed.length === 1) out.push(`删了${names}这道题`);
    else out.push(removed.length > LISTED_MAX ? `删了${names}等 ${removed.length} 道题` : `删了${names}${countWord(removed.length)}道题`);
  }
  return out;
}

/**
 * 页首的一行总括，例如「和第 2 版比：改了「方案」「风险」两节，第 1 题的推荐变了」；
 * 只有页头变了时「和第 2 版比：正文和题目没有变化，只改了摘要」；什么都没变时「和第 2 版比没有变化」。
 * 改过、新加的章节名可以点（blockId 是那一节的标题）。
 */
export function diffSummary(diff: VersionDiff, toc: readonly TocEntry[], decisions: readonly Decision[]): NotePart[] {
  const ids = headingIds(toc);
  const sections = sectionsOf(diff);
  const phrases: NotePart[][] = [];
  const changed = sections.filter((s) => s.change === 'changed');
  const added = sections.filter((s) => s.change === 'added');
  const removed = sections.filter((s) => s.change === 'removed');
  if (changed.length > 0) phrases.push(sectionPhrase('改了', changed, ids));
  if (added.length > 0) phrases.push(sectionPhrase('新加了', added, ids));
  if (removed.length > 0) phrases.push(sectionPhrase('删了', removed, null));
  for (const p of decisionPhrases(diff, decisions)) phrases.push([p]);

  const header = (diff.header ?? []).map((f) => HEADER_LABEL[f]).filter(Boolean).join('、');
  const prefix = `和第 ${diff.base} 版比`;
  if (phrases.length === 0) {
    if (!header) return [`${prefix}没有变化`];
    return [`${prefix}：${decisions.length > 0 ? '正文和题目' : '正文'}没有变化，只改了${header}`];
  }
  if (header) phrases.push([`${header}也改了`]);
  const out: NotePart[] = [`${prefix}：`];
  phrases.forEach((p, i) => {
    if (i > 0) out.push('，');
    out.push(...p);
  });
  // 相邻的纯文字合并，渲染和测试都简单一些
  return out.reduce<NotePart[]>((acc, p) => {
    const last = acc[acc.length - 1];
    if (typeof p === 'string' && typeof last === 'string') acc[acc.length - 1] = last + p;
    else acc.push(p);
    return acc;
  }, []);
}

/** 总括的纯文字。 */
export function noteText(parts: readonly NotePart[]): string {
  return parts.map((p) => (typeof p === 'string' ? p : p.text)).join('');
}
