/**
 * 正文块的纯文本与选区、高亮之间的换算（浏览器里用）。
 * 高亮用 CSS Custom Highlight API（CSS.highlights + Range），不改 React 管理的 DOM。
 */
import { locateOffset } from './quote';

/** 不计入引文的界面元素（整段批注按钮、链接旁的域名、代码块的语言标签等）带这个属性。 */
export const NO_QUOTE_ATTR = 'data-nq';

/** 展开到元素上的 NO_QUOTE_ATTR（{...NO_QUOTE}）。 */
export const NO_QUOTE = { [NO_QUOTE_ATTR]: '' };

interface BlockText {
  text: string;
  nodes: Text[];
  lengths: number[];
}

/** 块里参与引文计算的文本节点，以及拼起来的纯文本。 */
export function blockText(root: Element): BlockText {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (parent && parent !== root && parent.closest(`[${NO_QUOTE_ATTR}]`)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  const lengths: number[] = [];
  let text = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    nodes.push(t);
    lengths.push(t.data.length);
    text += t.data;
  }
  return { text, nodes, lengths };
}

/** 选区在块纯文本里的起止位置；选区和块没有交集时返回 null。 */
export function selectionOffsets(root: Element, range: Range): { text: string; start: number; end: number } | null {
  const { text, nodes, lengths } = blockText(root);
  let acc = 0;
  let start = -1;
  let end = -1;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const len = lengths[i]!;
    if (range.intersectsNode(node)) {
      const s = node === range.startContainer ? range.startOffset : 0;
      const e = node === range.endContainer ? range.endOffset : len;
      if (start < 0) start = acc + s;
      end = acc + e;
    }
    acc += len;
  }
  if (start < 0 || end <= start) return null;
  return { text, start, end };
}

/** 由块纯文本里的起止位置还原成 DOM Range。 */
export function rangeFromOffsets(root: Element, start: number, end: number): Range | null {
  const { nodes, lengths } = blockText(root);
  const s = locateOffset(lengths, start, true);
  const e = locateOffset(lengths, end, false);
  if (!s || !e) return null;
  const range = root.ownerDocument.createRange();
  try {
    range.setStart(nodes[s.index]!, s.offset);
    range.setEnd(nodes[e.index]!, e.offset);
  } catch {
    return null;
  }
  return range.collapsed ? null : range;
}

export function highlightSupported(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight === 'function';
}

/** 设置一组命名高亮（对应 review.css 里的 ::highlight(name)）；ranges 为空时清掉。 */
export function setHighlight(name: string, ranges: Range[]): void {
  if (!highlightSupported()) return;
  if (ranges.length === 0) CSS.highlights.delete(name);
  else CSS.highlights.set(name, new Highlight(...ranges));
}
