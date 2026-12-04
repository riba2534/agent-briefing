import type { BriefingIssue } from './types';

/** 说明文档（agent-guide.md）里的小节锚点。format：front matter 和正文格式；decision：选择题。 */
export type DocsAnchor = 'format' | 'decision';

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
