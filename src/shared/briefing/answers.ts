import type { BriefingIssue, Decision, DecisionAnswer, ReviewAnswers } from './types';

/**
 * 这道题算不算已作答：
 * single/multi：selected 非空，且选了 OTHER_OPTION_ID 时 other 去掉空白后非空；
 * text：text 去掉空白后非空。
 * 由子项 P 实现。
 */
export function isDecisionAnswered(decision: Decision, answer: DecisionAnswer | undefined): boolean {
  void decision;
  void answer;
  throw new Error('isDecisionAnswered: 尚未实现（子项 P）');
}

/** 必答题的数量和已答数量（界面上的「必答 x/y」）。 */
export function countRequired(decisions: Decision[], answers: ReviewAnswers): { answered: number; total: number } {
  void decisions;
  void answers;
  throw new Error('countRequired: 尚未实现（子项 P）');
}

/**
 * 校验答案的结构是否合法（不检查必答题是否答完）：
 * 引用了不存在的题或选项、single 选了多个、multi 超出 min/max、没开 allow_other 却选了其他、
 * text 题带了 selected、字段超长（note/other/text 各 4000 字）等。返回全部问题，field 写 answers.<题目id>。
 * 由子项 P 实现。
 */
export function validateAnswers(decisions: Decision[], answers: ReviewAnswers): BriefingIssue[] {
  void decisions;
  void answers;
  throw new Error('validateAnswers: 尚未实现（子项 P）');
}
