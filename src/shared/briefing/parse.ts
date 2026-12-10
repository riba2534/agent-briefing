import type { RootContent } from 'mdast';
import { toString } from 'mdast-util-to-string';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { boxKindOf, parseBoxBlock } from './box';
import { isChartCode, parseChart } from './chart';
import { isDecisionCode, parseDecision } from './decision';
import { isFlowCode, parseFlow } from './flow';
import { parseFrontMatter, reportMissingFrontMatter } from './front-matter';
import { oversizeImageNote, validateInlineImages } from './images';
import { IssueCollector, sortIssues } from './issues';
import { extractAlert, extractDetails, markNestedAlerts, sanitizeBody } from './markdown';
import { isMetricsCode, parseMetrics } from './metrics';
import { isSvgCode, parseSvgBlock } from './svg';
import { isTimelineCode, parseTimeline } from './timeline';
import { checkWriting, PLAN_OUTLINE } from './writing';
import {
  isLiveType,
  MAX_SOURCE_BYTES,
  type BriefingBlock,
  type Decision,
  type FrontMatter,
  type ParseOptions,
  type ParsedBriefing,
  type TocEntry,
} from './types';

/** 汇报推荐的章节，缺了只给一条汇总警告。二级标题包含这些字即算有。方案不再按章节提醒，见 writing.ts。 */
export const REPORT_SECTIONS = ['做了什么', '结果', '下一步'];

/** 原始 HTML 警告最多逐行列出这么多条，其余合并成一条。 */
const HTML_WARNING_LIMIT = 20;

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter, ['yaml']).freeze();

/** UTF-8 字节数（浏览器和 Node 都能用）。 */
export function utf8ByteLength(s: string): number {
  return new TextEncoder().encode(s).byteLength;
}

/**
 * 解析 Agent 提交的 Markdown（front matter + 正文 + ```decision 选择题）。
 * 纯函数，服务端和浏览器都能运行。
 */
export function parseBriefing(source: string, options: ParseOptions = {}): ParsedBriefing {
  const issues = new IssueCollector(options.docsUrl);

  const bytes = utf8ByteLength(source);
  if (bytes > MAX_SOURCE_BYTES) {
    reportTooLarge(source, bytes, issues);
    return { ok: false, frontMatter: null, blocks: [], decisions: [], toc: [], errors: issues.errors, warnings: [] };
  }

  const tree = processor.parse(source);
  let frontMatter: FrontMatter | null = null;
  const first = tree.children[0];
  if (first?.type === 'yaml') {
    frontMatter = parseFrontMatter(first.value, first.position?.start.line ?? 1, issues);
  } else {
    reportMissingFrontMatter(issues, /^\uFEFF?---[ \t]*\r?\n/.test(source));
  }

  const { nodes, report } = sanitizeBody(tree.children.filter((n) => n.type !== 'yaml'));
  reportHtml(report.htmlLines, issues);
  validateInlineImages(nodes, issues);
  for (const code of report.nestedDecisions) {
    issues.error('invalid_decision', '选择题要写在顶层，不能放在列表或引用里', 'decision', {
      line: code.position?.start.line,
      hint: '把 ```decision 代码块移到行首，前后各空一行',
    });
  }

  const blocks: BriefingBlock[] = [];
  const decisions: Decision[] = [];
  const toc: TocEntry[] = [];
  const seenIds = new Map<string, number>();
  let section: string | null = null;
  let boxes = 0;

  nodes.forEach((node: RootContent, i) => {
    const block: BriefingBlock = { id: `b${i + 1}`, node, section, line: node.position?.start.line ?? 1 };
    if (node.type === 'heading' && node.depth === 2) {
      section = toString(node).trim();
      block.section = section;
      toc.push({ blockId: block.id, text: section });
    } else if (node.type === 'blockquote') {
      const alert = extractAlert(node);
      const details = alert ? undefined : extractDetails(node);
      if (alert) block.alert = alert;
      if (details) {
        block.details = details;
        markNestedAlerts(node);
        if (node.children.length === 0) {
          issues.warn('empty_details', `折叠块「${details.title}」没有内容`, 'details', {
            line: block.line,
            hint: '在 > [!DETAILS] 标题 下面继续用 > 开头写要折叠的内容；不需要折叠就删掉这个块',
          });
        }
      }
    } else if (node.type === 'code' && isDecisionCode(node)) {
      node.lang = 'decision';
      const decision = parseDecision(node, block.id, seenIds, issues);
      if (decision) {
        block.decisionId = decision.id;
        decisions.push(decision);
      }
    } else if (node.type === 'code' && isMetricsCode(node)) {
      const metrics = parseMetrics(node, issues);
      if (metrics) block.metrics = metrics;
    } else if (node.type === 'code' && isSvgCode(node)) {
      const svg = parseSvgBlock(node, issues);
      if (svg) block.svg = svg;
    } else if (node.type === 'code' && isChartCode(node)) {
      const chart = parseChart(node, issues);
      if (chart) block.chart = chart;
    } else if (node.type === 'code' && isFlowCode(node)) {
      const flow = parseFlow(node, issues);
      if (flow) block.flow = flow;
    } else if (node.type === 'code' && isTimelineCode(node)) {
      const timeline = parseTimeline(node, issues);
      if (timeline) block.timeline = timeline;
    } else if (node.type === 'code' && boxKindOf(node)) {
      const box = parseBoxBlock(node, boxKindOf(node)!, boxes, issues);
      if (box) {
        block.box = box;
        boxes++;
      }
    }
    blocks.push(block);
  });

  const isReport = frontMatter?.type === 'report';
  if (isReport) {
    for (const d of decisions) {
      issues.error('decision_in_report', `汇报里不能放选择题（${d.id}）：汇报只给用户看，不需要他作答`, 'report', {
        line: d.line,
        field: 'type',
        hint: '需要用户拍板的事请发成方案：去掉 front matter 里的 type: report；只是汇报就把这道题改写成正文',
      });
    }
  }
  // 活页（事项、展示页）没有批阅：不能放选择题，也不按方案、汇报的章节给警告（事项的正文可以为空）
  const liveType = isLiveType(frontMatter?.type) ? frontMatter.type : null;
  if (liveType) {
    const noun = liveType === 'item' ? '事项' : '展示页';
    for (const d of decisions) {
      issues.error('decision_in_live', `${noun}里不能放选择题（${d.id}）：${noun}没有批阅，不会有人作答`, liveType, {
        line: d.line,
        field: 'type',
        hint: '需要用户拍板的事另发一份方案（不写 type），在它的 front matter 里写 item: <事项的 slug> 挂到这件事上；这里把题目改写成正文',
      });
    }
    const errors = sortIssues(issues.errors);
    return { ok: errors.length === 0, frontMatter, blocks, decisions, toc, errors, warnings: sortIssues(issues.warnings) };
  }

  // 章节和篇幅的提醒只给方案和汇报（没写 front matter 的按方案）；别的类型（事项、展示页）不查
  const pageType = frontMatter?.type ?? 'plan';
  if (pageType === 'plan' || pageType === 'report') {
    if (blocks.length === 0) {
      issues.warn('empty_body', '正文是空的', isReport ? 'report' : 'writing', {
        hint: isReport
          ? `在 front matter 后面用二级标题分节写正文，推荐顺序：${REPORT_SECTIONS.join(' → ')}`
          : `在 front matter 后面写正文，推荐顺序：${PLAN_OUTLINE}`,
      });
    } else if (isReport) {
      // 汇报还是提醒三节；方案不再因为缺章节报警告（那会把页面往长里推），改由篇幅提醒把它往短里推
      const missing = REPORT_SECTIONS.filter((name) => !toc.some((t) => t.text.includes(name)));
      if (missing.length > 0) {
        issues.warn('missing_section', `缺少推荐的章节：${missing.join('、')}`, 'report', {
          hint: `用二级标题分节，推荐顺序：${REPORT_SECTIONS.map((s) => `## ${s}`).join(' → ')}`,
        });
      }
    }
    checkWriting(pageType, blocks, decisions, issues);
  }

  const errors = sortIssues(issues.errors);
  return {
    ok: errors.length === 0,
    frontMatter,
    blocks,
    decisions,
    toc,
    errors,
    warnings: sortIssues(issues.warnings),
  };
}

/** 超过 1 MiB：不解析，只扫一遍内联图片，图片占了地方时说清楚是哪几张、给压缩和拆页的办法。 */
function reportTooLarge(source: string, bytes: number, issues: IssueCollector): void {
  const lead = `内容有 ${bytes} 字节，超过了单个版本 1 MiB 的上限`;
  const images = oversizeImageNote(source);
  if (!images) {
    issues.error('too_large', lead, 'format', { hint: '拆成多页，或把长日志换成链接' });
    return;
  }
  issues.error('too_large', `${lead}；${images.text}`, 'images', { line: images.line, hint: images.hint });
}

function reportHtml(lines: number[], issues: IssueCollector): void {
  const hint = '正文里不能直接写 HTML，改用 Markdown：加粗写 **文字**，提示框写 > [!NOTE]，表格用 GFM 表格；要带脚本的交互内容写成 ```html-box 代码块（#html-box）';
  for (const line of lines.slice(0, HTML_WARNING_LIMIT)) {
    issues.warn('raw_html_dropped', `第 ${line} 行的原始 HTML 已删除`, 'format', { line, hint });
  }
  if (lines.length > HTML_WARNING_LIMIT) {
    const rest = lines.slice(HTML_WARNING_LIMIT);
    issues.warn('raw_html_dropped', `另有 ${rest.length} 行的原始 HTML 也已删除`, 'format', { line: rest[0], hint });
  }
}
