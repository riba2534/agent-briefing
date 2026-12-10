/**
 * 图块排版用的小工具：估算文字宽度、折行和截断（SVG 里的文字没有自动折行，排版时又不能先渲染再量），
 * 数字的格式，以及量容器宽度的 hook。估算偏宽一点：宁可多留空，不让文字压线。
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** 一个字符大约占几个字号宽。中日韩文字和全角符号 1 个字号，ASCII 按字形粗分几档。 */
function charWidth(code: number): number {
  if (code >= 0x1100) return 1;
  if (code === 0x20) return 0.3;
  if (code >= 0x30 && code <= 0x39) return 0.6;
  if (code >= 0x41 && code <= 0x5a) return 0.68;
  if (code >= 0x61 && code <= 0x7a) return 0.56;
  if (code < 0x80) return 0.4;
  return 0.62;
}

/** 估算一段文字在 fontSize 下的宽度（像素）。 */
export function textWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += charWidth(ch.codePointAt(0)!);
  return w * fontSize;
}

/** 截断到 maxWidth 以内，截掉的部分用「…」代替。 */
export function truncate(text: string, maxWidth: number, fontSize: number): string {
  if (textWidth(text, fontSize) <= maxWidth) return text;
  const ell = fontSize;
  let w = 0;
  let out = '';
  for (const ch of text) {
    const cw = charWidth(ch.codePointAt(0)!) * fontSize;
    if (w + cw + ell > maxWidth) break;
    out += ch;
    w += cw;
  }
  return `${out.trimEnd()}…`;
}

/**
 * 按 maxWidth 折行，最多 maxLines 行（超出的最后一行截断）。在空格处和中日韩文字之间断开，
 * 一个英文单词比一行还宽时在单词中间断开。
 */
export function wrapText(text: string, maxWidth: number, fontSize: number, maxLines = 3): string[] {
  const lines: string[] = [];
  let line = '';
  let w = 0;
  // 按「可以在它后面断开」的片段走：空格前的英文单词连在一起，中日韩文字一个字一段
  const pieces = text.match(/[\u1100-\uFFFF]|[^\s\u1100-\uFFFF]+\s*|\s+/gu) ?? [];
  const push = () => {
    lines.push(line.trimEnd());
    line = '';
    w = 0;
  };
  for (const piece of pieces) {
    const pw = textWidth(piece.trimEnd(), fontSize);
    if (w > 0 && w + pw > maxWidth) push();
    if (pw > maxWidth) {
      // 单词比一行还宽：逐字放
      for (const ch of piece) {
        const cw = charWidth(ch.codePointAt(0)!) * fontSize;
        if (w > 0 && w + cw > maxWidth) push();
        line += ch;
        w += cw;
      }
      continue;
    }
    if (w === 0 && !piece.trim()) continue;
    line += piece;
    w += textWidth(piece, fontSize);
  }
  if (line.trim()) push();
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = truncate(`${kept[maxLines - 1]}${lines[maxLines]}`, maxWidth, fontSize);
  return kept;
}

/* ---------------- 数字 ---------------- */

const fmtCache = new Map<number, Intl.NumberFormat>();
function fmt(digits: number): Intl.NumberFormat {
  let f = fmtCache.get(digits);
  if (!f) {
    f = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
    fmtCache.set(digits, f);
  }
  return f;
}

/** 数值按原样显示（千分位，最多 3 位小数）。 */
export function formatValue(v: number): string {
  return fmt(3).format(v);
}

/** 带单位：% 和中文单位紧贴数字，英文单位隔一个空格。 */
export function withUnit(text: string, unit: string | null): string {
  if (!unit) return text;
  return /^[%\u2030\u00B0\u1100-\uFFFF]/u.test(unit) ? `${text}${unit}` : `${text} ${unit}`;
}

/** 紧凑写法（柱子上的数值标注）：一万以上用「万」「亿」。 */
export function formatCompact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e8) return `${fmt(2).format(v / 1e8)}亿`;
  if (a >= 1e4) return `${fmt(2).format(v / 1e4)}万`;
  return fmt(a >= 100 ? 0 : 2).format(v);
}

/**
 * 刻度的写法：按刻度间隔定小数位，整组刻度用同一个量级（一万以上用「万」，一亿以上用「亿」）。
 */
export function tickFormatter(step: number, maxAbs: number): (v: number) => string {
  const [div, suffix] = maxAbs >= 1e8 ? [1e8, '亿'] : maxAbs >= 1e4 ? [1e4, '万'] : [1, ''];
  // 小数位数取刻度间隔本身的小数位（0.25 是两位），刻度都是间隔的整数倍
  const s = String(Number((step / div).toPrecision(12)));
  const dot = s.indexOf('.');
  const digits = s.includes('e') ? 6 : dot < 0 ? 0 : Math.min(6, s.length - dot - 1);
  return (v) => (v === 0 ? '0' : `${fmt(digits).format(v / div)}${suffix}`);
}

/* ---------------- 容器宽度 ---------------- */

const useIsoLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;

/**
 * 量元素的内容宽度（取整），元素变宽变窄时跟着变。第一次渲染（还没量到、服务端渲染、测试）用 fallback。
 * 图按实际像素宽度排版，字号在手机和电脑上一样大，不随缩放变小。
 */
export function useWidth<T extends HTMLElement>(fallback: number): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 0) setWidth((prev) => (Math.abs(prev - w) >= 1 ? w : prev));
    };
    read();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/** 系统设了「减少动态效果」。 */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
