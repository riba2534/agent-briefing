/**
 * 前后端共用的文字小工具：比较前规整空白、按码点截断。几处判断（沿用答案、改动标记、摘要）要用同一套规则。
 */

/** 连续空白压成一个空格，去掉首尾空白。 */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 按码点截到 max 个字，截了的去掉末尾空白再加「…」（「…」不计入 max）。遇到第 max+1 个字就停，不把整段拆开。 */
export function clipText(text: string, max: number): { text: string; clipped: boolean } {
  let i = 0;
  let n = 0;
  for (const ch of text) {
    if (n === max) return { text: `${text.slice(0, i).trimEnd()}…`, clipped: true };
    i += ch.length;
    n += 1;
  }
  return { text, clipped: false };
}
