/**
 * 图块（```metrics、```chart、```flow、```timeline）共用的 YAML 字段读取。写错只给警告（不拒收），这一块按普通代码块显示；
 * 不认识的字段给 unknown_field 警告、照常显示。
 *
 * 一个块里的警告最多逐条列 BLOCK_WARNINGS_MAX 条，再多合成一条「另有 N 处」；YAML 超过 YAML_BLOCK_MAX_BYTES 不解析。
 * 两条一起保证：误把上万行日志贴进图块时，发布请求不会卡住几秒、也不会返回几 MB 的警告。
 */
import type { Code } from 'mdast';
import { charCount, forbiddenChar, type DocsAnchor, type IssueCollector } from './issues';
import type { BriefingIssue } from './types';
import { isEmptyValue, parseYaml, type YMap, type YValue } from './yaml';

/** 一个图块最多逐条列几条警告。 */
export const BLOCK_WARNINGS_MAX = 20;
/** 写 YAML 的图块最多多少字节（UTF-8）：合法的图表、链路图、时间线都远小于它。 */
export const YAML_BLOCK_MAX_BYTES = 64 * 1024;

/** 记一条这一块写错了的警告。field 是出错的字段，hint 是改法。 */
export type BlockFail = (message: string, line: number, field?: string, hint?: string) => void;

/** 只记警告的那部分 IssueCollector（图块里的 unknown_field、ignored_field 也走它，一起算条数）。 */
export type BlockWarn = IssueCollector['warn'];

/**
 * 有条数上限的警告：前 BLOCK_WARNINGS_MAX 条照常记，之后只记一条「另有 N 处」并随数量更新，行号是第一处被省略的问题。
 */
export function cappedWarn(issues: IssueCollector): BlockWarn {
  let count = 0;
  let summary: BriefingIssue | null = null;
  return (code, message, anchor, extra = {}) => {
    count++;
    if (count <= BLOCK_WARNINGS_MAX) {
      issues.warn(code, message, anchor, extra);
      return;
    }
    const more = count - BLOCK_WARNINGS_MAX;
    const text = `这一块另有 ${more} 处问题没有逐条列出（每块最多列 ${BLOCK_WARNINGS_MAX} 条）`;
    if (summary) {
      summary.message = text;
      return;
    }
    issues.warn(code, text, anchor, { line: extra.line, hint: '先按前面几条改，改完再发一次会看到剩下的' });
    summary = issues.warnings[issues.warnings.length - 1]!;
  };
}

/** 这一块的警告收集器：fail() 记成 code 警告（信息末尾统一加「按普通代码块显示」），failed() 表示有没有记过。warn 记不拦显示的警告。 */
export function blockFailer(issues: IssueCollector, code: string, anchor: DocsAnchor): { fail: BlockFail; failed: () => boolean; warn: BlockWarn } {
  let failed = false;
  const warn = cappedWarn(issues);
  return {
    fail(message, line, field, hint) {
      failed = true;
      warn(code, `${message}，按普通代码块显示`, anchor, { line, field, hint });
    },
    failed: () => failed,
    warn,
  };
}

/**
 * 图块的开头：解析 YAML。写法有误时记「{noun}的 YAML 写法有误」，内容是空的时记「第 N 行的{noun}是空的」，都返回 null；
 * 根节点该是 map 还是列表由各块自己查。quoteHint 是 YAML 写错时 hint 的前半句。
 */
export function openYamlBlock(
  code: Code,
  issues: IssueCollector,
  warnCode: string,
  anchor: DocsAnchor,
  noun: string,
  shapeHint: string,
  quoteHint = '值里有「: 」「#」时用引号包起来',
): { root: YValue; fenceLine: number; fail: BlockFail; failed: () => boolean; warn: BlockWarn } | null {
  const fenceLine = code.position?.start.line ?? 1;
  const { fail, failed, warn } = blockFailer(issues, warnCode, anchor);
  // 先看大小再解析：上万行的内容不进 YAML 解析器
  const bytes = new TextEncoder().encode(code.value).byteLength;
  if (bytes > YAML_BLOCK_MAX_BYTES) {
    fail(`${noun}有 ${Math.ceil(bytes / 1024)} KB，超过了 ${YAML_BLOCK_MAX_BYTES / 1024} KB`, fenceLine, undefined, `${noun}只写要画的数据；长的原始数据（日志、CSV）放进折叠块或换成链接，先汇总再画`);
    return null;
  }
  const parsed = parseYaml(code.value, fenceLine + 1);
  if (!parsed.ok) {
    fail(`${noun}的 YAML 写法有误：${parsed.message}`, parsed.line, undefined, `${quoteHint}。${shapeHint}`);
    return null;
  }
  if (parsed.root === null) {
    fail(`第 ${fenceLine} 行的${noun}是空的`, fenceLine, undefined, shapeHint);
    return null;
  }
  return { root: parsed.root, fenceLine, fail, failed, warn };
}

/** 不认识的字段：给 unknown_field 警告，忽略。where 是「图表」「链路图的第 2 个节点」这样的说法。warn 用这一块的 warn（一起算条数）。 */
export function warnUnknownFields(map: YMap, known: readonly string[], where: string, anchor: DocsAnchor, warn: BlockWarn): void {
  for (const e of map.entries) {
    if (known.includes(e.key)) continue;
    warn('unknown_field', `${where}的字段 ${e.key} 不认识，已忽略`, anchor, {
      line: e.line,
      field: e.key,
      hint: `${where}支持的字段：${known.join('、')}`,
    });
  }
}

/**
 * 一段纯文本（标量按原文转成字符串，去掉首尾空白）：非空、不超长、没有控制字符（单行时也不能有换行）。
 * 没写（undefined、空值）时返回 null，不报错；写了但不合格时报错并返回 undefined。
 */
export function readText(
  value: YValue | undefined,
  what: string,
  field: string,
  max: number,
  fail: BlockFail,
  opts: { multiline?: boolean; hint?: string } = {},
): string | null | undefined {
  if (value === undefined || isEmptyValue(value)) return null;
  if (value.kind !== 'scalar') {
    fail(`${what}要写成一段文字`, value.line, field, opts.hint ?? '值里有冒号或以 [、{ 开头时用引号包起来');
    return undefined;
  }
  const text = value.text.trim();
  if (!text) return null;
  const bad = forbiddenChar(text, opts.multiline ?? false);
  if (bad !== null) {
    fail(`${what}含有不允许的字符 ${bad}`, value.line, field, opts.multiline ? '去掉控制字符' : '只能写一行可见文字，去掉换行和控制字符');
    return undefined;
  }
  const n = charCount(text);
  if (n > max) {
    fail(`${what}有 ${n} 个字，超过了 ${max} 字`, value.line, field, `${field} 最多 ${max} 字，写短一些；长的说明放进正文`);
    return undefined;
  }
  return text;
}

/** true / false；没写返回 fallback，写了别的报错并返回 undefined。 */
export function readBool(value: YValue | undefined, what: string, field: string, fallback: boolean, fail: BlockFail): boolean | undefined {
  if (value === undefined || isEmptyValue(value)) return fallback;
  if (value.kind === 'scalar' && typeof value.value === 'boolean') return value.value;
  fail(`${what}只能写 true 或 false`, value.line, field);
  return undefined;
}

/** 几个固定取值之一（不区分大小写）；没写返回 null，写了别的报错并返回 undefined。 */
export function readEnum<T extends string>(value: YValue | undefined, allowed: readonly T[], what: string, field: string, fail: BlockFail): T | null | undefined {
  if (value === undefined || isEmptyValue(value)) return null;
  const text = value.kind === 'scalar' ? value.text.trim().toLowerCase() : '';
  const hit = allowed.find((a) => a === text);
  if (hit) return hit;
  fail(`${what}只能是 ${allowed.join(' / ')}`, value.line, field, `${field} 写成 ${allowed.join('、')} 之一`);
  return undefined;
}

/** 错误信息里引用一段用户写的文字时最多 20 个字，控制字符换成空格。 */
export function shortText(s: string): string {
  const chars = [...s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()];
  return chars.length > 20 ? `${chars.slice(0, 20).join('')}…` : chars.join('');
}
