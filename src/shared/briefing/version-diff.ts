/**
 * 新版本和紧挨着的上一版比改了什么（轻量：按章节、选择题和页头字段，不做逐字对比）。
 * 服务端在页面详情里算好（PageDetailResponse.versionDiff），前端只负责标记和写总括。
 */
import { sameSet } from './answers';
import type { BriefingBlock, Decision, FrontMatter, ParsedBriefing, PageType } from './types';

/** 一个章节的变化。title 为 null 是第一个二级标题之前的开头部分。 */
export interface SectionDiff {
  title: string | null;
  /** 同名章节在所在版本里是第几个（从 0 开始），用来和目录、正文里的标题对上。删掉的章节按上一版算。 */
  occurrence: number;
  change: 'changed' | 'added' | 'removed';
}

/**
 * 选择题的变化，说法和「沿用上一版答案」一致：
 * added 新增；question 题目改了（题干变了）；options 选项变了（增删选项、选项文字变了，题型、能不能选「其他」变了也算）；
 * recommended 推荐变了（按选项 id 比）。只改补充说明（detail）、推荐理由（reason）不算。
 * added 单独出现；其余几种可以同时出现。
 */
export type DecisionChange = 'added' | 'question' | 'options' | 'recommended';

export interface DecisionDiff {
  id: string;
  changes: DecisionChange[];
}

/** 页头字段（不在正文里、不太显眼的地方）：标题、摘要、阶段、推荐、页面类型、汇报的结果和相关链接。 */
export type HeaderField = 'title' | 'summary' | 'stage' | 'recommendation' | 'type' | 'outcome' | 'links';

export interface VersionDiff {
  /** 和第几版比（正在看的版本减 1）。 */
  base: number;
  /**
   * 有变化的章节：改过的、新加的按这一版里的顺序，删掉的排在最后（按上一版的顺序）。没变的不列。
   * 比较章节正文时不含选择题块（选择题单独比，见 decisions），空白差别忽略。
   */
  sections: SectionDiff[];
  /** 有变化的选择题，按这一版里的顺序。没变的不列。 */
  decisions: DecisionDiff[];
  /** 上一版有、这一版没有的选择题（按上一版的顺序）。 */
  removedDecisions: { id: string; question: string }[];
  /** 变了的页头字段。 */
  header: HeaderField[];
}

/** 一个版本：解析结果和原文（章节按 mdast 位置从原文切片比较）。 */
export interface DiffSide {
  parsed: ParsedBriefing;
  source: string;
}

/** 有没有任何变化（章节、选择题、页头）。 */
export function hasVersionChanges(diff: VersionDiff): boolean {
  return diff.sections.length > 0 || diff.decisions.length > 0 || diff.removedDecisions.length > 0 || diff.header.length > 0;
}

/**
 * 比较上一版（prev）和这一版（cur），base 是上一版的版本号。纯函数，按内容线性：
 * 每个块的原文只切片、规整空白一次，章节、选择题都按键（标题 + 第几个、题目 id）查表配对，不做 LCS 或逐字对比。
 */
export function diffVersions(prev: DiffSide, cur: DiffSide, base: number): VersionDiff {
  return {
    base,
    sections: diffSections(sectionsOf(prev), sectionsOf(cur)),
    ...diffDecisions(prev.parsed.decisions, cur.parsed.decisions),
    header: diffHeader(prev.parsed, cur.parsed),
  };
}

/* ---------------- 章节 ---------------- */

interface SectionText {
  title: string | null;
  occurrence: number;
  /** 章节里非选择题块的原文，规整过空白。 */
  text: string;
}

/** 连续空白压成一个空格，去掉首尾空白。 */
function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 块的原文：按 mdast 位置从原文切片；没有位置信息时（不会出现）退回节点类型，至少能发现块的增删。 */
function blockSource(block: BriefingBlock, source: string): string {
  const start = block.node.position?.start.offset;
  const end = block.node.position?.end.offset;
  return start !== undefined && end !== undefined ? source.slice(start, end) : `[${block.node.type}]`;
}

/** 按二级标题切成章节；第一个二级标题之前有内容时是 title 为 null 的开头部分。选择题块不计入。 */
function sectionsOf({ parsed, source }: DiffSide): SectionText[] {
  const out: { title: string | null; occurrence: number; parts: string[] }[] = [];
  const seen = new Map<string, number>();
  let current: (typeof out)[number] | undefined;
  for (const block of parsed.blocks) {
    const node = block.node;
    if (node.type === 'heading' && node.depth === 2) {
      // 二级标题的 section 就是它自己的纯文本，和目录（toc）的文字一致
      const title = block.section ?? '';
      const occurrence = seen.get(title) ?? 0;
      seen.set(title, occurrence + 1);
      current = { title, occurrence, parts: [] };
      out.push(current);
    } else if (!current) {
      current = { title: null, occurrence: 0, parts: [] };
      out.push(current);
    }
    if (!block.decisionId) current.parts.push(blockSource(block, source));
  }
  return out.map((s) => ({ title: s.title, occurrence: s.occurrence, text: squash(s.parts.join(' ')) }));
}

const sectionKey = (s: { title: string | null; occurrence: number }) => (s.title === null ? '\u0000' : `${s.occurrence}\u0000${s.title}`);

function diffSections(prev: SectionText[], cur: SectionText[]): SectionDiff[] {
  const before = new Map(prev.map((s) => [sectionKey(s), s.text]));
  const now = new Set(cur.map(sectionKey));
  const out: SectionDiff[] = [];
  for (const s of cur) {
    const old = before.get(sectionKey(s));
    if (old === undefined) out.push({ title: s.title, occurrence: s.occurrence, change: 'added' });
    else if (old !== s.text) out.push({ title: s.title, occurrence: s.occurrence, change: 'changed' });
  }
  for (const s of prev) {
    if (!now.has(sectionKey(s))) out.push({ title: s.title, occurrence: s.occurrence, change: 'removed' });
  }
  return out;
}

/* ---------------- 选择题 ---------------- */

function optionsChanged(a: Decision, b: Decision): boolean {
  if (a.type !== b.type || a.allowOther !== b.allowOther || a.options.length !== b.options.length) return true;
  const labels = new Map(a.options.map((o) => [o.id, squash(o.label)]));
  return b.options.some((o) => labels.get(o.id) !== squash(o.label));
}

function diffDecisions(prev: Decision[], cur: Decision[]): Pick<VersionDiff, 'decisions' | 'removedDecisions'> {
  const before = new Map(prev.map((d) => [d.id, d]));
  const decisions: DecisionDiff[] = [];
  for (const d of cur) {
    const old = before.get(d.id);
    if (!old) {
      decisions.push({ id: d.id, changes: ['added'] });
      continue;
    }
    const changes: DecisionChange[] = [];
    if (squash(old.question) !== squash(d.question)) changes.push('question');
    if (optionsChanged(old, d)) changes.push('options');
    if (!sameSet(old.recommended, d.recommended)) changes.push('recommended');
    if (changes.length > 0) decisions.push({ id: d.id, changes });
  }
  const now = new Set(cur.map((d) => d.id));
  const removedDecisions = prev.filter((d) => !now.has(d.id)).map((d) => ({ id: d.id, question: d.question }));
  return { decisions, removedDecisions };
}

/* ---------------- 页头 ---------------- */

/** 页面类型按服务端的规则算：带选择题的一律按方案（见 src/server/pages/page-type.ts）。 */
function effectiveType(parsed: ParsedBriefing): PageType {
  return parsed.frontMatter?.type === 'report' && parsed.decisions.length === 0 ? 'report' : 'plan';
}

function sameStage(a: FrontMatter['stage'], b: FrontMatter['stage']): boolean {
  if (!a || !b) return a === b;
  return a.current === b.current && a.steps.length === b.steps.length && a.steps.every((s, i) => s === b.steps[i]);
}

function sameLinks(a: FrontMatter['links'], b: FrontMatter['links']): boolean {
  return a.length === b.length && a.every((l, i) => l.url === b[i]!.url && (l.label ?? null) === (b[i]!.label ?? null));
}

function diffHeader(prev: ParsedBriefing, cur: ParsedBriefing): HeaderField[] {
  const a = prev.frontMatter;
  const b = cur.frontMatter;
  const out: HeaderField[] = [];
  if ((a?.title ?? '') !== (b?.title ?? '')) out.push('title');
  if ((a?.summary ?? '') !== (b?.summary ?? '')) out.push('summary');
  if (!sameStage(a?.stage ?? null, b?.stage ?? null)) out.push('stage');
  if ((a?.recommendation ?? null) !== (b?.recommendation ?? null)) out.push('recommendation');
  if (effectiveType(prev) !== effectiveType(cur)) out.push('type');
  if ((a?.outcome ?? null) !== (b?.outcome ?? null)) out.push('outcome');
  if (!sameLinks(a?.links ?? [], b?.links ?? [])) out.push('links');
  return out;
}
