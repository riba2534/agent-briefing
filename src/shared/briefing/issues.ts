import type { BriefingIssue } from './types';

/**
 * 说明文档（agent-guide.md）里的小节锚点。format：front matter 和正文格式；decision：选择题；
 * report：汇报；metrics：关键数字；details：折叠块；images：图片；replies：front matter 的 replies（回复批注和总评）；
 * writing：怎么写才看得懂（篇幅提醒）。
 * item：事项；display：展示页；board：看板（GET /api/v1/board）。
 * project：事项的项目信息（front matter 的 project）；approval：方案的审批信息（front matter 的 approval）。
 * svg、chart、flow、timeline：四种图块。
 * html-box、mermaid、echarts：三种盒子（在隔离的小窗口里运行的内容）。
 */
export type DocsAnchor =
  | 'format'
  | 'decision'
  | 'report'
  | 'metrics'
  | 'details'
  | 'images'
  | 'replies'
  | 'writing'
  | 'item'
  | 'display'
  | 'board'
  | 'project'
  | 'approval'
  | 'svg'
  | 'chart'
  | 'flow'
  | 'timeline'
  | 'html-box'
  | 'mermaid'
  | 'echarts';

export interface IssueInput {
  line?: number;
  field?: string;
  hint?: string;
}

/** 收集解析时的错误和警告，统一补上 docs 链接，最后按行号排序。 */
export class IssueCollector {
  readonly errors: BriefingIssue[] = [];
  readonly warnings: BriefingIssue[] = [];

  constructor(private readonly docsUrl: string | undefined) {}

  error(code: string, message: string, anchor: DocsAnchor, extra: IssueInput = {}): void {
    this.errors.push(this.make(code, message, anchor, extra));
  }

  warn(code: string, message: string, anchor: DocsAnchor, extra: IssueInput = {}): void {
    this.warnings.push(this.make(code, message, anchor, extra));
  }

  private make(code: string, message: string, anchor: DocsAnchor, extra: IssueInput): BriefingIssue {
    const issue: BriefingIssue = { code, message };
    if (extra.line !== undefined) issue.line = extra.line;
    if (extra.field !== undefined) issue.field = extra.field;
    if (extra.hint !== undefined) issue.hint = extra.hint;
    if (this.docsUrl) issue.docs = `${this.docsUrl}#${anchor}`;
    return issue;
  }
}

/** 按行号稳定排序；没有行号的排在最后。 */
export function sortIssues(issues: BriefingIssue[]): BriefingIssue[] {
  return issues
    .map((issue, index) => ({ issue, index }))
    .sort((a, b) => {
      const la = a.issue.line ?? Number.POSITIVE_INFINITY;
      const lb = b.issue.line ?? Number.POSITIVE_INFINITY;
      return la === lb ? a.index - b.index : la - lb;
    })
    .map((x) => x.issue);
}

/** 按 Unicode 码点计数（界面和说明里的「字」）。 */
export function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** 单行文字（标题、题目、选项等）不允许的字符：C0、DEL、C1 控制字符，以及双向文本控制字符。 */
const SINGLE_LINE_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
/** 多行文字（摘要、说明等）另外允许换行（\n）和制表符（\t）。 */
const MULTI_LINE_FORBIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

const CHAR_NAMES: Record<number, string> = { 0x09: '制表符', 0x0a: '换行', 0x0d: '回车', 0x1b: 'ESC', 0x00: 'NUL' };

/**
 * 找出文字里第一个不允许的字符，返回给人看的说明（例如「U+000A（换行）」）；没有返回 null。
 * 这些字符拼进「复制给 Agent 的提示」等纯文本时可以伪造出额外的行或反转显示顺序。
 */
export function forbiddenChar(s: string, multiline: boolean): string | null {
  const m = (multiline ? MULTI_LINE_FORBIDDEN : SINGLE_LINE_FORBIDDEN).exec(s);
  if (!m) return null;
  const code = m[0].charCodeAt(0);
  const hex = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
  const name = CHAR_NAMES[code] ?? (code >= 0x202a ? '双向文本控制字符' : '控制字符');
  return `${hex}（${name}）`;
}
