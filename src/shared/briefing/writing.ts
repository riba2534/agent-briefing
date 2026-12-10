/**
 * 篇幅提醒（说明文档「怎么写才看得懂」一节，锚点 writing）：方案、汇报写得太长、铺垫太长、主要的题太多、该用图没用图时给警告，
 * 把 Agent 往「短、先说要定什么、用图」的方向推。只是警告，不影响发布。事项、展示页这些活页不查。
 */
import { toString } from 'mdast-util-to-string';
import { normalizeText } from '../text';
import { isMinor } from './answers';
import { charCount, type IssueCollector } from './issues';
import { PAGE_TYPE_NOUN, type BriefingBlock, type Decision } from './types';
import { isVisualBlock } from './visual';

/** 机主要读的正文上限（字）：方案。 */
export const PLAN_BODY_MAX = 2500;
/** 机主要读的正文上限（字）：汇报。汇报不用作答，可以比方案长一些。 */
export const REPORT_BODY_MAX = 4000;
/** 方案里第一道题之前要读的正文上限（字）。 */
export const LEAD_MAX = 1000;
/** 一页主要的题（不是细项）最多几道。 */
export const MAIN_DECISIONS_MAX = 4;
/** 一道主要的题（题干 + 各选项的 label 和 detail + reason）最多几个字。 */
export const DECISION_MAX = 300;
/** 要读的正文超过这么多字、又没有一张图时提醒用图。 */
export const NO_VISUAL_AFTER = 1200;

/** 方案推荐的写法顺序（说明文档 #sections、空正文的提示里用）。 */
export const PLAN_OUTLINE = '开头一两句话说要他定什么 → 一张图 → ## 需要你决定（两三道主要的题，细节标 minor）→ 依据放进折叠块';

/**
 * 一个顶层块里机主要读的字数：纯文本按码点数，连续空白算一个。
 * 不算：选择题和别的代码块（metrics、svg、chart、flow、timeline 这些围栏图块也是代码块，整块不算）、折叠块（> [!DETAILS]，默认收起）。
 * 段落、列表、表格里嵌了内联图片的，只不算图片自己的说明文字，其余的字照算。
 */
export function readingChars(block: BriefingBlock): number {
  if (block.decisionId || block.node.type === 'code' || block.details) return 0;
  return plainChars(toString(block.node, { includeImageAlt: false }));
}

/** 码点数，连续空白算一个；null 为 0。 */
function plainChars(s: string | null): number {
  return s ? charCount(normalizeText(s)) : 0;
}

/** 一道题机主要读的字：题干、各选项的 label 和 detail、推荐理由（不算 placeholder 和「其他」）。 */
export function decisionChars(d: Decision): { total: number; question: number; options: number; reason: number } {
  const question = plainChars(d.question);
  const options = d.options.reduce((n, o) => n + plainChars(o.label) + plainChars(o.detail), 0);
  const reason = plainChars(d.reason);
  return { total: question + options + reason, question, options, reason };
}

/** 页面的篇幅数字：要读的字数、第一道题之前的字数、主要的题有几道、有没有图。 */
export interface WritingStats {
  /** 机主要读的正文字数（见 readingChars）。 */
  body: number;
  /** 第一道题之前要读的字数；没有题时为 null。 */
  lead: number | null;
  /** 第一道题所在行；没有题时为 null。 */
  leadLine: number | null;
  /** 主要的题（不是细项）。 */
  main: Decision[];
  /** 有没有一张图。 */
  visual: boolean;
}

export function writingStats(blocks: BriefingBlock[], decisions: Decision[]): WritingStats {
  let body = 0;
  let lead: number | null = null;
  let leadLine: number | null = null;
  for (const b of blocks) {
    if (b.decisionId && lead === null) {
      lead = body;
      leadLine = b.line;
    }
    body += readingChars(b);
  }
  return { body, lead, leadLine, main: decisions.filter((d) => !isMinor(d)), visual: blocks.some(isVisualBlock) };
}

/**
 * 方案（plan）和汇报（report）的篇幅提醒：long_page、long_lead、many_decisions、long_decision、no_visual。
 * long_lead、many_decisions、long_decision 只给方案（汇报里不能有选择题）；long_lead 只在方案有题时查；
 * long_decision 只查主要的题（细项收成一行，机主不展开就不读）。
 */
export function checkWriting(type: 'plan' | 'report', blocks: BriefingBlock[], decisions: Decision[], issues: IssueCollector): void {
  const s = writingStats(blocks, decisions);
  const isPlan = type === 'plan';
  const kind = PAGE_TYPE_NOUN[type];
  const bodyMax = isPlan ? PLAN_BODY_MAX : REPORT_BODY_MAX;

  if (s.body > bodyMax) {
    issues.warn('long_page', `正文有 ${s.body} 字要读，${kind}建议不超过 ${bodyMax} 字（不算选择题、代码块、折叠块和图）`, 'writing', {
      hint:
        `删到 ${bodyMax} 字以内：背景和现状写进事项页（type: item），这一页的 front matter 用 item: <事项的 slug> 挂上去，不要每页重复；` +
        '过程、日志、逐条核对放进折叠块（> [!DETAILS] 标题）；互不相关的事拆成几页',
    });
  }
  if (isPlan && s.lead !== null && s.lead > LEAD_MAX) {
    issues.warn('long_lead', `第一道题之前有 ${s.lead} 字要读，建议不超过 ${LEAD_MAX} 字`, 'writing', {
      line: s.leadLine ?? undefined,
      hint: '开头先用一两句话说要他定什么，接着放一张图，然后出题；背景挪进事项页或折叠块，题目的理由写在题目的 reason 里',
    });
  }
  if (isPlan && s.main.length > MAIN_DECISIONS_MAX) {
    const over = s.main[MAIN_DECISIONS_MAX]!;
    issues.warn('many_decisions', `有 ${s.main.length} 道主要的题，建议一页最多 ${MAIN_DECISIONS_MAX} 道`, 'writing', {
      line: over.line,
      hint: `机主只做顶层决定：细节题加 minor: true（收成一行，不展开就按推荐办），把主要的题减到 ${MAIN_DECISIONS_MAX} 道以内；互不相关的事拆成几页`,
    });
  }
  if (isPlan) {
    for (const d of s.main) {
      const c = decisionChars(d);
      if (c.total <= DECISION_MAX) continue;
      issues.warn(
        'long_decision',
        `选择题 ${d.id} 有 ${c.total} 字要读（题干 ${c.question}、选项 ${c.options}、理由 ${c.reason}），建议一道题不超过 ${DECISION_MAX} 字`,
        'writing',
        {
          line: d.line,
          hint:
            '题干一句话问清楚要定什么；每个选项的 detail 只写选了会怎样，保持现状的那一项写不处理的后果；理由一两句；' +
            '更多依据放进折叠块（> [!DETAILS] 标题）或事项页',
        },
      );
    }
  }
  if (s.body > NO_VISUAL_AFTER && !s.visual) {
    issues.warn('no_visual', `正文有 ${s.body} 字要读，没有一张图（超过 ${NO_VISUAL_AFTER} 字建议至少放一张）`, 'writing', {
      hint: '用图把链路、对比、先后画出来：```flow 画链路，```chart 画对比，```timeline 画先后，```metrics 放关键数字，也可以用 ```svg 或内联图片',
    });
  }
}
