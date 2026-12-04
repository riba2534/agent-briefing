/**
 * 批注锚点里 quote 的计算与回找。只处理纯文本和偏移量，不碰 DOM，方便测试。
 * text 是所属块的纯文本（见 dom-text.ts 的 blockText），偏移量按 UTF-16 码元计。
 */

export const QUOTE_CONTEXT_CHARS = 32;

export interface Quote {
  exact: string;
  prefix: string;
  suffix: string;
}

/**
 * 由选区在块纯文本里的起止位置算出 quote。去掉选区首尾的空白；
 * prefix / suffix 各取最多 32 个字符，不把代理对（emoji 等）切成两半。
 * 去掉空白后为空时返回 null。
 */
export function buildQuote(text: string, start: number, end: number): { quote: Quote; start: number; end: number } | null {
  let s = Math.max(0, Math.min(start, end, text.length));
  let e = Math.min(text.length, Math.max(start, end));
  while (s < e && /\s/.test(text[s]!)) s++;
  while (e > s && /\s/.test(text[e - 1]!)) e--;
  if (s >= e) return null;
  let prefix = text.slice(Math.max(0, s - QUOTE_CONTEXT_CHARS), s);
  let suffix = text.slice(e, e + QUOTE_CONTEXT_CHARS);
  if (prefix.length > 0 && isLowSurrogate(prefix.charCodeAt(0))) prefix = prefix.slice(1);
  if (suffix.length > 0 && isHighSurrogate(suffix.charCodeAt(suffix.length - 1))) suffix = suffix.slice(0, -1);
  return { quote: { exact: text.slice(s, e), prefix, suffix }, start: s, end: e };
}

/**
 * 在块纯文本里找回 quote 的位置：exact 出现多次时，挑前后文吻合得最多的那一处。
 * 找不到返回 null。
 */
export function locateQuote(text: string, quote: Quote): { start: number; end: number } | null {
  if (!quote.exact) return null;
  let best: { start: number; score: number } | null = null;
  let from = 0;
  for (;;) {
    const i = text.indexOf(quote.exact, from);
    if (i < 0) break;
    const score =
      commonSuffixLength(text.slice(Math.max(0, i - quote.prefix.length), i), quote.prefix) +
      commonPrefixLength(text.slice(i + quote.exact.length, i + quote.exact.length + quote.suffix.length), quote.suffix);
    if (!best || score > best.score) best = { start: i, score };
    from = i + 1;
  }
  return best ? { start: best.start, end: best.start + quote.exact.length } : null;
}

function commonSuffixLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefixLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** 把块内的字符偏移映射到第几个文本片段的第几个字符（片段长度依次为 lengths）。 */
export function locateOffset(lengths: number[], offset: number, preferNext: boolean): { index: number; offset: number } | null {
  let acc = 0;
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i]!;
    // 落在两个片段交界处时：起点放到后一个片段开头，终点留在前一个片段末尾。
    if (offset < acc + len || (offset === acc + len && !preferNext)) {
      return { index: i, offset: offset - acc };
    }
    acc += len;
  }
  if (offset === acc && lengths.length > 0) return { index: lengths.length - 1, offset: lengths[lengths.length - 1]! };
  return null;
}
