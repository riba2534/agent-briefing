import type { Blockquote, Code, Definition, Image, Link, Nodes, Parents, RootContent } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { isDecisionCode } from './decision';
import type { AlertKind, BriefingBlock } from './types';

export interface SanitizeReport {
  /** 被删除的原始 HTML 所在行（去重、升序）。 */
  htmlLines: number[];
  /** 没有写在顶层的 ```decision 块（不会成为选择题）。 */
  nestedDecisions: Code[];
}

/**
 * 原地清理正文的顶层节点，返回保留下来的节点：
 * - 删除全部 html 节点（块级和行内，递归），因此变空的段落和引用也一并删除；
 * - 删除链接引用定义（definition），把引用它的 linkReference / imageReference 换成普通的 link / image，
 *   渲染端不需要再处理引用和定义。
 */
export function sanitizeBody(nodes: RootContent[]): { nodes: RootContent[]; report: SanitizeReport } {
  const definitions = new Map<string, Definition>();
  collectDefinitions(nodes, definitions);
  const htmlLines = new Set<number>();
  const nestedDecisions: Code[] = [];

  const clean = (list: RootContent[], depth: number): RootContent[] => {
    const out: RootContent[] = [];
    for (const original of list) {
      if (original.type === 'html') {
        if (original.position) htmlLines.add(original.position.start.line);
        continue;
      }
      if (original.type === 'definition') continue;
      const node = resolveReference(original, definitions);
      if (node.type === 'code' && depth > 0 && isDecisionCode(node)) nestedDecisions.push(node);
      if ('children' in node) {
        const parent = node as Parents;
        const before = parent.children.length;
        parent.children = clean(parent.children as RootContent[], depth + 1) as Parents['children'];
        if (parent.children.length < before && isEmptyAfterRemoval(parent)) continue;
      }
      out.push(node);
    }
    return out;
  };

  const kept = clean(nodes, 0);
  return { nodes: kept, report: { htmlLines: [...htmlLines].sort((a, b) => a - b), nestedDecisions } };
}

function collectDefinitions(nodes: readonly Nodes[], into: Map<string, Definition>): void {
  for (const node of nodes) {
    // 同一个标识符定义多次时以第一个为准（CommonMark 规则）
    if (node.type === 'definition' && !into.has(node.identifier)) into.set(node.identifier, node);
    if ('children' in node) collectDefinitions(node.children, into);
  }
}

function resolveReference(node: RootContent, definitions: Map<string, Definition>): RootContent {
  if (node.type === 'linkReference') {
    const def = definitions.get(node.identifier);
    if (!def) return { type: 'text', value: toString(node), position: node.position };
    const link: Link = { type: 'link', url: def.url, title: def.title ?? null, children: node.children, position: node.position };
    return link;
  }
  if (node.type === 'imageReference') {
    const def = definitions.get(node.identifier);
    if (!def) return { type: 'text', value: node.alt ?? '', position: node.position };
    const image: Image = { type: 'image', url: def.url, title: def.title ?? null, alt: node.alt ?? null, position: node.position };
    return image;
  }
  return node;
}

/** 删掉 html 后变空（或只剩空白文字）的段落和引用不再保留。 */
function isEmptyAfterRemoval(node: Parents): boolean {
  if (node.type === 'paragraph') {
    return node.children.every((c) => c.type === 'text' && c.value.trim() === '');
  }
  if (node.type === 'blockquote') return node.children.length === 0;
  return false;
}

const ALERT_RE = /^\[!(note|tip|important|warning|caution)\](?=\s|$)[ \t]*(?:\r?\n)?/i;

/**
 * GFM 提示框：引用的第一段以 [!NOTE] 等标记开头（不区分大小写）。
 * 识别到时原地删掉标记和紧跟的换行，返回类型；否则返回 undefined、不改动节点。
 * 被改动的 text 节点保留原来的 position。
 */
export function extractAlert(node: Blockquote): AlertKind | undefined {
  const paragraph = node.children[0];
  if (paragraph?.type !== 'paragraph') return undefined;
  const text = paragraph.children[0];
  if (text?.type !== 'text') return undefined;
  const m = ALERT_RE.exec(text.value);
  if (!m) return undefined;

  text.value = text.value.slice(m[0].length);
  if (text.value === '') {
    paragraph.children.shift();
    // 标记后面用行尾两个空格或反斜杠换行时，紧跟的是 break 节点
    if (paragraph.children[0]?.type === 'break') paragraph.children.shift();
  }
  if (paragraph.children.length === 0) node.children.shift();
  return m[1]!.toLowerCase() as AlertKind;
}

/** 折叠块没写标题时用的标题。 */
export const DETAILS_DEFAULT_TITLE = '详情';

const DETAILS_RE = /^\[!details\][ \t]*/i;
/** 折叠块标题最多收多少个字（再长的部分不进标题，也不留在内容里）。 */
const DETAILS_TITLE_MAX = 200;

/**
 * 折叠块：引用的第一段以 [!DETAILS] 开头（不区分大小写），同一行后面的文字是标题（纯文本，去首尾空白，没写用「详情」）。
 * 识别到时原地删掉标记和标题这一行（含紧跟的换行或 break），剩下的是折叠起来的内容；否则返回 undefined、不改动节点。
 * 标题行里有加粗、行内代码、链接等时取它们的纯文本；跨到下一行的行内格式不算标题，留在内容里。
 */
export function extractDetails(node: Blockquote): { title: string } | undefined {
  const paragraph = node.children[0];
  if (paragraph?.type !== 'paragraph') return undefined;
  const first = paragraph.children[0];
  if (first?.type !== 'text') return undefined;
  const m = DETAILS_RE.exec(first.value);
  if (!m) return undefined;

  first.value = first.value.slice(m[0].length);
  // 按下标往后走、最后一次删掉标题占的节点（逐个 shift 在行内节点很多时是 O(n²)）；标题最多收 DETAILS_TITLE_MAX 个字
  let title = '';
  const kids = paragraph.children;
  let titleChars = 0;
  const add = (text: string) => {
    // 按码点数，不会截出半个 emoji
    for (const ch of text) {
      if (titleChars >= DETAILS_TITLE_MAX) return;
      title += ch;
      titleChars++;
    }
  };
  let k = 0;
  while (k < kids.length) {
    const child = kids[k]!;
    if (child.type === 'break') {
      k++;
      break;
    }
    if (child.type === 'text') {
      const nl = child.value.indexOf('\n');
      if (nl < 0) {
        add(child.value);
        k++;
        continue;
      }
      add(child.value.slice(0, nl));
      child.value = child.value.slice(nl + 1);
      if (child.value === '') k++;
      break;
    }
    const text = toString(child);
    if (text.includes('\n')) break;
    add(text);
    k++;
  }
  kids.splice(0, k);
  if (kids.length === 0) node.children.shift();
  return { title: title.replace(/\s+/g, ' ').trim() || DETAILS_DEFAULT_TITLE };
}

/** 嵌在折叠块里的提示框：类型记在引用节点的 data 上（顶层提示框记在 BriefingBlock.alert 上）。 */
const NESTED_ALERT_KEY = 'alert';

/** 折叠块内容里直接写的提示框（> > [!NOTE]）：删掉标记，把类型记在节点上，渲染时用 nestedAlertOf 取。 */
export function markNestedAlerts(node: Blockquote): void {
  for (const child of node.children) {
    if (child.type !== 'blockquote') continue;
    const kind = extractAlert(child);
    if (kind) ((child.data ??= {}) as Record<string, unknown>)[NESTED_ALERT_KEY] = kind;
  }
}

export function nestedAlertOf(node: Blockquote): AlertKind | undefined {
  const v = (node.data as Record<string, unknown> | undefined)?.[NESTED_ALERT_KEY];
  return typeof v === 'string' && v in ALERT_KINDS ? (v as AlertKind) : undefined;
}

const ALERT_KINDS: Record<AlertKind, true> = { note: true, tip: true, important: true, warning: true, caution: true };

const NOT_ANNOTATABLE_TYPES: ReadonlySet<string> = new Set(['heading', 'thematicBreak', 'definition', 'html', 'yaml']);

/**
 * 能写整段批注的顶层块：选择题、标题、分割线和不显示的块（链接定义、原始 HTML、front matter）以外的块。
 * 网页据此给块加批注入口，服务端把整段批注带到新版本时也只找这些块。
 */
export function isAnnotatableBlock(block: BriefingBlock): boolean {
  return !block.decisionId && !NOT_ANNOTATABLE_TYPES.has(block.node.type);
}
