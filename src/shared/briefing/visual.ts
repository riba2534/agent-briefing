/**
 * 「算不算图」：篇幅提醒（正文很长却一张图都没有）和各处要数图的地方共用这一处判断。
 * 算图的：校验通过的内联图片；写对了的关键数字、SVG、图表、链路图、时间线这些围栏块，
 * 以及写对了的盒子（```html-box、```mermaid、```echarts，block.box）。表格不算：表格还是要逐格读的文字。
 */
import { INLINE_IMAGE_KEY, type BriefingBlock } from './types';

/**
 * 渲染成图的围栏代码块的语言名。这种块写对了，解析器在 BriefingBlock 上设一个同名字段
 * （block.metrics、block.svg、block.chart、block.flow、block.timeline）；写错的不设，按普通代码块显示，也不算图。
 */
export const VISUAL_CODE_LANGS = ['metrics', 'svg', 'chart', 'flow', 'timeline'] as const;
export type VisualCodeLang = (typeof VISUAL_CODE_LANGS)[number];

/** 这个顶层块是不是图（或者里面有图）。 */
export function isVisualBlock(block: BriefingBlock): boolean {
  const fields = block as unknown as Record<string, unknown>;
  if (VISUAL_CODE_LANGS.some((lang) => fields[lang] != null)) return true;
  // 三种盒子的语言名不同，写对了都设 block.box
  if (block.box != null) return true;
  return hasInlineImage(block.node);
}

function hasInlineImage(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const n = node as { type?: string; data?: Record<string, unknown>; children?: unknown[] };
  if (n.type === 'image' && n.data?.[INLINE_IMAGE_KEY] != null) return true;
  return Array.isArray(n.children) && n.children.some(hasInlineImage);
}
