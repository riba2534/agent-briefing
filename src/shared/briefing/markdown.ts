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

const NOT_ANNOTATABLE_TYPES: ReadonlySet<string> = new Set(['heading', 'thematicBreak', 'definition', 'html', 'yaml']);

/**
 * 能写整段批注的顶层块：选择题、标题、分割线和不显示的块（链接定义、原始 HTML、front matter）以外的块。
 * 网页据此给块加批注入口，服务端把整段批注带到新版本时也只找这些块。
 */
export function isAnnotatableBlock(block: BriefingBlock): boolean {
  return !block.decisionId && !NOT_ANNOTATABLE_TYPES.has(block.node.type);
}
