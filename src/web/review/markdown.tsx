/**
 * 把 parseBriefing() 给出的 mdast 顶层块映射成 React 元素（方案 §2.2、§4.4）。
 * 全程只生成 React 元素，不经过 innerHTML；原始 HTML 节点直接丢弃；
 * 链接只放行 http(s) / mailto，外链图片不加载，显示成「图片：alt（域名）」的链接。
 * 引用式链接和图片已由解析器换成普通的 link / image，定义节点也已删除。
 */
import { createElement, Fragment, memo, useMemo, useState, type ReactNode } from 'react';
import type { Code, ListItem, Nodes, PhrasingContent, Table } from 'mdast';
import { toString } from 'mdast-util-to-string';
import type { AlertKind, BriefingBlock } from '../../shared/briefing/types';
import { IconCheck, IconPencil } from '../components/icons';
import { appPath, needsDestinationLabel, safeImage, safeLink } from './links';
import { NO_QUOTE_ATTR } from './dom-text';

/** 代码块超过这个行数默认折叠。 */
export const CODE_FOLD_LINES = 40;

export const ALERT_LABEL: Record<AlertKind, string> = {
  note: '说明',
  tip: '提示',
  important: '重要',
  warning: '注意',
  caution: '警告',
};

/** 二级标题的锚点 id（右侧「本页」目录跳转用）。 */
export function headingAnchorId(blockId: string): string {
  return `h-${blockId}`;
}

interface Ctx {
  /** 已经在链接里：里面的链接和图片不再生成 <a>。 */
  inLink: boolean;
  /** 当前页面的来源（location.origin）：指向本站应用页面的链接在应用里打开，见 appPath。 */
  origin: string | null;
}

const nq = { [NO_QUOTE_ATTR]: '' };

/** 正文里指向本站应用页面的链接带这个属性（值为空），点击时由批阅视图在应用内跳转。 */
export const IN_APP_ATTR = 'data-in-app';

/* ---------------- 行内 ---------------- */

function renderInlines(nodes: PhrasingContent[] | Nodes[], ctx: Ctx): ReactNode[] {
  return (nodes as Nodes[]).map((n, i) => renderInline(n, ctx, i));
}

function renderLink(url: string, title: string | null | undefined, children: Nodes[], ctx: Ctx, key: number): ReactNode {
  const link = ctx.inLink ? null : safeLink(url);
  const inner = renderInlines(children, { ...ctx, inLink: true });
  if (!link) {
    // 不允许的协议、带用户名密码的地址：只留文字。
    return (
      <span key={key} className="link-plain">
        {inner}
      </span>
    );
  }
  const text = children.map((c) => toString(c)).join('');
  // 本站的应用页面：同一个窗口里打开（批阅视图拦下点击在应用内跳转），独立窗口里不会跳出应用
  const inApp = link.kind === 'web' ? appPath(link.href, ctx.origin) : null;
  return (
    <Fragment key={key}>
      {inApp ? (
        <a href={inApp} title={title ?? undefined} {...{ [IN_APP_ATTR]: '' }}>
          {inner}
        </a>
      ) : (
        <a href={link.href} target="_blank" rel="noopener noreferrer" title={title ?? undefined}>
          {inner}
        </a>
      )}
      {needsDestinationLabel(text, link) ? (
        <span className="link-domain" {...nq}>
          （{link.kind === 'mail' ? `邮件：${link.display}` : link.display}）
        </span>
      ) : null}
    </Fragment>
  );
}

function renderImage(url: string, alt: string | null | undefined, ctx: Ctx, key: number): ReactNode {
  const img = safeImage(url);
  const label = `图片：${alt?.trim() || '未命名'}`;
  if (!img || ctx.inLink) {
    return (
      <span key={key} className="img-link plain" {...nq}>
        {label}
        {img ? `（${img.display}）` : null}
      </span>
    );
  }
  return (
    <a key={key} className="img-link" href={img.href} target="_blank" rel="noopener noreferrer" title="外链图片不在页面里加载，点击在新标签页打开" {...nq}>
      <ImageIcon />
      {label}
      <span className="link-domain">（{img.display}）</span>
    </a>
  );
}

function renderInline(node: Nodes, ctx: Ctx, key: number): ReactNode {
  switch (node.type) {
    case 'text':
      return node.value;
    case 'strong':
      return <strong key={key}>{renderInlines(node.children, ctx)}</strong>;
    case 'emphasis':
      return <em key={key}>{renderInlines(node.children, ctx)}</em>;
    case 'delete':
      return <del key={key}>{renderInlines(node.children, ctx)}</del>;
    case 'inlineCode':
      return <code key={key}>{node.value}</code>;
    case 'break':
      return <br key={key} />;
    case 'link':
      return renderLink(node.url, node.title, node.children, ctx, key);
    case 'image':
      return renderImage(node.url, node.alt, ctx, key);
    case 'footnoteReference':
      return (
        <sup key={key} className="fn-ref">
          [{node.label ?? node.identifier}]
        </sup>
      );
    case 'html':
      // 原始 HTML 一律不渲染（解析器已经删掉，这里再兜一层）。
      return null;
    default:
      // 未知的行内节点按纯文本兜底。
      return toString(node) || null;
  }
}

/* ---------------- 块级 ---------------- */

function renderFlow(nodes: Nodes[], ctx: Ctx, tight: boolean): ReactNode[] {
  return nodes.map((n, i) => {
    if (tight && n.type === 'paragraph') return <Fragment key={i}>{renderInlines(n.children, ctx)}</Fragment>;
    return <Fragment key={i}>{renderBlockNode(n, ctx)}</Fragment>;
  });
}

function renderListItem(item: ListItem, ctx: Ctx, tight: boolean, key: number): ReactNode {
  const body = renderFlow(item.children, ctx, tight);
  if (item.checked === true || item.checked === false) {
    return (
      <li key={key} className="task">
        <span className={`tick${item.checked ? ' on' : ''}`} role="img" aria-label={item.checked ? '已完成' : '未完成'} {...nq}>
          {item.checked ? <IconCheck /> : null}
        </span>
        <div className="li-body">{body}</div>
      </li>
    );
  }
  return <li key={key}>{body}</li>;
}

const ALIGN_CLASS: Record<string, string> = { left: 'ta-l', center: 'ta-c', right: 'ta-r' };

function renderTable(node: Table, ctx: Ctx): ReactNode {
  const [head, ...rows] = node.children;
  const cls = (i: number) => {
    const a = node.align?.[i];
    return a ? ALIGN_CLASS[a] : undefined;
  };
  return (
    <div className="tbl">
      <table>
        {head ? (
          <thead>
            <tr>
              {head.children.map((c, i) => (
                <th key={i} className={cls(i)}>
                  {renderInlines(c.children, ctx)}
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.children.map((c, i) => (
                <td key={i} className={cls(i)}>
                  {renderInlines(c.children, ctx)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function diffLineClass(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---')) return 'dl meta';
  if (line.startsWith('@@')) return 'dl hunk';
  if (line.startsWith('+')) return 'dl add';
  if (line.startsWith('-')) return 'dl del';
  return 'dl';
}

/** 代码块：超过 40 行默认折叠（内容仍在 DOM 里，选区和高亮照常工作）；lang 为 diff 时按 +/- 行着色。 */
export function CodeBlock({ node }: { node: Code }) {
  const lines = useMemo(() => node.value.split('\n'), [node.value]);
  const long = lines.length > CODE_FOLD_LINES;
  const [open, setOpen] = useState(false);
  const lang = node.lang?.trim() || null;
  const isDiff = lang?.toLowerCase() === 'diff';
  return (
    <div className={`code${long && !open ? ' folded' : ''}`}>
      {lang ? (
        <span className="code-lang" {...nq}>
          {lang}
        </span>
      ) : null}
      <pre>
        <code>
          {isDiff
            ? lines.map((line, i) => (
                <Fragment key={i}>
                  <span className={diffLineClass(line)}>{line}</span>
                  {i < lines.length - 1 ? '\n' : null}
                </Fragment>
              ))
            : node.value}
        </code>
      </pre>
      {long ? (
        <button type="button" className="code-toggle" onClick={() => setOpen((v) => !v)} {...nq}>
          {open ? '收起' : `展开全部 ${lines.length} 行`}
        </button>
      ) : null}
    </div>
  );
}

function renderBlockNode(node: Nodes, ctx: Ctx, alert?: AlertKind): ReactNode {
  switch (node.type) {
    case 'paragraph':
      return <p>{renderInlines(node.children, ctx)}</p>;
    case 'heading':
      return createElement(`h${Math.min(6, Math.max(1, node.depth))}`, null, renderInlines(node.children, ctx));
    case 'blockquote':
      if (alert) {
        return (
          <div className={`alert alert-${alert}`} role="note">
            <div className="at" {...nq}>
              <AlertIcon kind={alert} />
              {ALERT_LABEL[alert]}
            </div>
            {renderFlow(node.children, ctx, false)}
          </div>
        );
      }
      return <blockquote>{renderFlow(node.children, ctx, false)}</blockquote>;
    case 'list': {
      const tight = !node.spread && !node.children.some((c) => c.spread);
      const isTasks = node.children.some((c) => c.checked === true || c.checked === false);
      const items = node.children.map((c, i) => renderListItem(c, ctx, tight, i));
      if (node.ordered) {
        return (
          <ol className={isTasks ? 'tasks' : undefined} start={node.start != null && node.start !== 1 ? node.start : undefined}>
            {items}
          </ol>
        );
      }
      return <ul className={isTasks ? 'tasks' : undefined}>{items}</ul>;
    }
    case 'listItem':
      return <ul>{renderListItem(node, ctx, false, 0)}</ul>;
    case 'table':
      return renderTable(node, ctx);
    case 'code':
      return <CodeBlock node={node} />;
    case 'thematicBreak':
      return <hr />;
    case 'html':
    case 'definition':
    case 'yaml':
      return null;
    case 'footnoteDefinition':
      return (
        <div className="footnote">
          <sup {...nq}>[{node.label ?? node.identifier}]</sup> {renderFlow(node.children, ctx, true)}
        </div>
      );
    default: {
      // 未知的块：有行内子节点就按段落渲染，否则按纯文本兜底。
      const text = toString(node);
      return text ? <p>{text}</p> : null;
    }
  }
}

/* ---------------- 顶层块 ---------------- */

interface BlockProps {
  block: BriefingBlock;
  /** 可以写整段批注（显示悬停按钮）。 */
  annotatable: boolean;
  /** 这一段有整段批注（淡黄底）。 */
  annotated: boolean;
  flash: boolean;
  /** 触屏上点了这一段，准备给它写整段批注（淡淡标出）。 */
  picked: boolean;
  origin: string | null;
  onAnnotate?: (block: BriefingBlock, el: HTMLElement) => void;
}

const MarkdownBlock = memo(function MarkdownBlock({ block, annotatable, annotated, flash, picked, origin, onAnnotate }: BlockProps) {
  const ctx: Ctx = { inLink: false, origin };
  const node = block.node;
  if (node.type === 'definition' || node.type === 'html' || node.type === 'yaml') return null;
  if (node.type === 'heading') {
    return createElement(
      `h${Math.min(6, Math.max(1, node.depth))}`,
      { 'data-block': block.id, id: headingAnchorId(block.id), className: flash ? 'flash' : undefined },
      renderInlines(node.children, ctx),
    );
  }
  if (node.type === 'thematicBreak') return <hr data-block={block.id} />;
  const cls = ['blk'];
  if (annotated) cls.push('anno-block');
  if (flash) cls.push('flash');
  if (picked) cls.push('blk-picked');
  return (
    <div className={cls.join(' ')} data-block={block.id}>
      {renderBlockNode(node, ctx, block.alert)}
      {annotatable && onAnnotate ? (
        <button
          type="button"
          className="blk-add"
          title="给这一段写批注"
          aria-label="给这一段写批注"
          onClick={(e) => onAnnotate(block, e.currentTarget.parentElement as HTMLElement)}
          {...nq}
        >
          <IconPencil />
        </button>
      ) : null}
    </div>
  );
});

export interface BriefingDocumentProps {
  blocks: BriefingBlock[];
  /** 选择题块（block.decisionId 非空）由调用方渲染成题目卡片。 */
  renderDecision: (block: BriefingBlock) => ReactNode;
  /** 传了才显示整段批注按钮。 */
  onBlockAnnotate?: (block: BriefingBlock, el: HTMLElement) => void;
  /** 有整段批注的块 id。 */
  annotatedBlocks?: ReadonlySet<string>;
  /** 正在闪烁高亮的块 id。 */
  flashBlock?: string | null;
  /** 触屏上点选、准备写整段批注的块 id。 */
  pickedBlock?: string | null;
  /** 当前页面的来源（location.origin），用来认出指向本站应用页面的链接；不传时所有链接都在新标签页打开。 */
  origin?: string | null;
}

const NOT_ANNOTATABLE_TYPES: ReadonlySet<string> = new Set(['heading', 'thematicBreak', 'definition', 'html', 'yaml']);

/** 能写整段批注的顶层块：选择题、标题、分割线和不显示的块（链接定义、原始 HTML、front matter）以外的块。 */
export function isAnnotatableBlock(block: BriefingBlock): boolean {
  return !block.decisionId && !NOT_ANNOTATABLE_TYPES.has(block.node.type);
}

/** 正文：逐个顶层块渲染，每个块的 DOM 上带 data-block。 */
export function BriefingDocument({ blocks, renderDecision, onBlockAnnotate, annotatedBlocks, flashBlock, pickedBlock, origin = null }: BriefingDocumentProps) {
  return (
    <>
      {blocks.map((b) => {
        if (b.decisionId) {
          return (
            <div key={b.id} data-block={b.id} className="dec-slot">
              {renderDecision(b)}
            </div>
          );
        }
        return (
          <MarkdownBlock
            key={b.id}
            block={b}
            annotatable={!!onBlockAnnotate && isAnnotatableBlock(b)}
            annotated={annotatedBlocks?.has(b.id) ?? false}
            flash={flashBlock === b.id}
            picked={pickedBlock === b.id}
            origin={origin}
            onAnnotate={onBlockAnnotate}
          />
        );
      })}
    </>
  );
}

/** 块的纯文本摘要（侧栏里整段批注的引文）。 */
export function blockSnippet(block: BriefingBlock | undefined, max = 60): string {
  if (!block) return '';
  const text = toString(block.node).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/* ---------------- 图标（内联 SVG 元素） ---------------- */

function Svg({ children, size = 14 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

function ImageIcon() {
  return (
    <Svg size={13}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M2.5 11.5l3.5-3.5 3 3 2-2 2.5 2.5" />
    </Svg>
  );
}

/** 五种提示框各用一个记号：说明=圆圈 i，提示=灯泡，重要=对话框里的叹号，注意=三角，警告=八边形。 */
function AlertIcon({ kind }: { kind: AlertKind }) {
  switch (kind) {
    case 'tip':
      return (
        <Svg size={14}>
          <path d="M8 1.9a4.1 4.1 0 0 0-2.5 7.4c.5.4.8.9.8 1.5v.5h3.4v-.5c0-.6.3-1.1.8-1.5A4.1 4.1 0 0 0 8 1.9z" />
          <path d="M6.6 13.9h2.8" />
        </Svg>
      );
    case 'important':
      return (
        <Svg size={14}>
          <path d="M2.6 3h10.8v7.6H8.2L5 13.3v-2.7H2.6z" />
          <path d="M8 5.2v2.4" />
          <path d="M8 9.1v.1" />
        </Svg>
      );
    case 'warning':
      return (
        <Svg size={14}>
          <path d="M8 2l6.5 11.5h-13z" />
          <path d="M8 6.5v3" />
          <path d="M8 11.6v.1" />
        </Svg>
      );
    case 'caution':
      return (
        <Svg size={14}>
          <path d="M5.6 1.9h4.8l3.7 3.7v4.8l-3.7 3.7H5.6l-3.7-3.7V5.6z" />
          <path d="M8 5v3.4" />
          <path d="M8 10.9v.1" />
        </Svg>
      );
    default:
      return (
        <Svg size={14}>
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 7.2v4" />
          <path d="M8 4.8v.1" />
        </Svg>
      );
  }
}
