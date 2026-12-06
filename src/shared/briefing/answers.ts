import { charCount } from './issues';
import { OTHER_OPTION_ID, type BriefingIssue, type Decision, type DecisionAnswer, type ReviewAnswers } from './types';

/** 答案里 note / other / text 各自的长度上限（字）。 */
export const ANSWER_TEXT_MAX_CHARS = 4000;

/** 只取 answers 自己的属性，避免 constructor 一类的键读到原型上的东西。 */
function answerOf(answers: ReviewAnswers, id: string): DecisionAnswer | undefined {
  return Object.hasOwn(answers, id) ? answers[id] : undefined;
}

function hasText(s: unknown): boolean {
  return typeof s === 'string' && s.trim() !== '';
}

/**
 * 这道题算不算已作答：
 * single/multi：selected 非空，且选了 OTHER_OPTION_ID 时 other 去掉空白后非空；
 * text：text 去掉空白后非空。
 */
export function isDecisionAnswered(decision: Decision, answer: DecisionAnswer | undefined): boolean {
  if (!answer || typeof answer !== 'object') return false;
  if (decision.type === 'text') return hasText(answer.text);
  const selected = Array.isArray(answer.selected) ? answer.selected : [];
  if (selected.length === 0) return false;
  return !selected.includes(OTHER_OPTION_ID) || hasText(answer.other);
}

/** 必答题的数量和已答数量（界面上的「必答 x/y」）。 */
export function countRequired(decisions: Decision[], answers: ReviewAnswers): { answered: number; total: number } {
  let answered = 0;
  let total = 0;
  for (const d of decisions) {
    if (!d.required) continue;
    total++;
    if (isDecisionAnswered(d, answerOf(answers, d.id))) answered++;
  }
  return { answered, total };
}

/** 按文档顺序列出没答的必答题。 */
export function unansweredRequired(decisions: Decision[], answers: ReviewAnswers): Decision[] {
  return decisions.filter((d) => d.required && !isDecisionAnswered(d, answerOf(answers, d.id)));
}

export interface ValidateAnswersOptions {
  /**
   * 草稿模式：不检查多选的 min（用户可能还在逐个勾选）。其余检查不变。
   * 提交批阅时不要开。
   */
  draft?: boolean;
}

/**
 * 校验答案的结构是否合法（不检查必答题是否答完）：
 * 引用了不存在的题或选项、single 选了多个、multi 超出 min/max、没开 allow_other 却选了其他、
 * text 题带了 selected、字段超长（note/other/text 各 4000 字）、carriedFrom 不是正整数等。返回全部问题，field 写 answers.<题目id>。
 * answers 来自请求体，运行时类型也一并检查。
 */
export function validateAnswers(
  decisions: Decision[],
  answers: ReviewAnswers,
  options: ValidateAnswersOptions = {},
): BriefingIssue[] {
  const issues: BriefingIssue[] = [];
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return [{ code: 'invalid_answers', message: 'answers 要是以题目 id 为键的对象', field: 'answers' }];
  }
  const byId = new Map(decisions.map((d) => [d.id, d]));

  for (const key of Object.keys(answers)) {
    const field = `answers.${key}`;
    const add = (message: string): void => {
      issues.push({ code: 'invalid_answers', message, field });
    };
    const decision = byId.get(key);
    if (!decision) {
      add(`没有 id 为「${key}」的选择题`);
      continue;
    }
    const answer: unknown = answers[key];
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
      add(`选择题 ${key} 的答案要是对象`);
      continue;
    }
    const a = answer as Partial<Record<keyof DecisionAnswer, unknown>>;

    const carriedFrom = a.carriedFrom;
    if (carriedFrom !== undefined && carriedFrom !== null && !(Number.isInteger(carriedFrom) && (carriedFrom as number) >= 1)) {
      add(`选择题 ${key} 的 carriedFrom 要是正整数或 null`);
    }

    for (const name of ['other', 'text', 'note'] as const) {
      const v = a[name];
      if (v === undefined || v === null) continue;
      if (typeof v !== 'string') add(`选择题 ${key} 的 ${name} 要是字符串或 null`);
      else if (charCount(v) > ANSWER_TEXT_MAX_CHARS) {
        add(`选择题 ${key} 的 ${name} 超过 ${ANSWER_TEXT_MAX_CHARS} 字`);
      }
    }

    const selected = a.selected ?? [];
    if (!Array.isArray(selected) || selected.some((s) => typeof s !== 'string')) {
      add(`选择题 ${key} 的 selected 要是字符串数组`);
      continue;
    }
    if (decision.type === 'text') {
      if (selected.length > 0) add(`选择题 ${key} 是自由填写题，不能带 selected`);
      continue;
    }

    const optionIds = new Set(decision.options.map((o) => o.id));
    const unknown = selected.filter((s) => s !== OTHER_OPTION_ID && !optionIds.has(s));
    if (unknown.length > 0) {
      add(`选择题 ${key} 没有选项「${unknown.slice(0, 5).join('」「')}」${unknown.length > 5 ? ' 等' : ''}`);
    }
    if (selected.includes(OTHER_OPTION_ID) && !decision.allowOther) {
      add(`选择题 ${key} 没有开放「其他」，不能选 ${OTHER_OPTION_ID}`);
    }
    if (new Set(selected).size !== selected.length) add(`选择题 ${key} 的 selected 有重复项`);
    if (decision.type === 'single' && selected.length > 1) {
      add(`选择题 ${key} 是单选题，最多选 1 项`);
    }
    if (decision.type === 'multi' && selected.length > 0) {
      if (decision.max !== null && selected.length > decision.max) {
        add(`选择题 ${key} 最多选 ${decision.max} 项，现在选了 ${selected.length} 项`);
      }
      if (!options.draft && decision.min !== null && selected.length < decision.min) {
        add(`选择题 ${key} 至少选 ${decision.min} 项，现在选了 ${selected.length} 项`);
      }
    }
  }
  return issues;
}
