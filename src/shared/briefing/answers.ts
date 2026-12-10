import { normalizeText } from '../text';
import { charCount } from './issues';
import { OTHER_OPTION_ID, type BriefingIssue, type Decision, type DecisionAnswer, type ReviewAnswers } from './types';

/** 答案里 note / other / text 各自的长度上限（字）。 */
export const ANSWER_TEXT_MAX_CHARS = 4000;

/** 只取 answers 自己的属性，避免 constructor 一类的键读到原型上的东西。 */
export function answerOf(answers: ReviewAnswers, id: string): DecisionAnswer | undefined {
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

/** 细项（选择题写了 minor: true）：不要求作答，不展开就按推荐办。手写的 Decision 没有这个字段时不是细项。 */
export function isMinor(decision: Pick<Decision, 'minor'>): boolean {
  return decision.minor === true;
}

/**
 * 细项没作答、也没写备注：按推荐办（单选、多选的细项一定有推荐）。填空题的细项没有推荐，不答就是不答，为 false。
 * 机主作答过、或者只写了备注的细项和普通题一样，为 false。
 */
export function byRecommendation(decision: Decision, answer: DecisionAnswer | undefined): boolean {
  return isMinor(decision) && decision.recommended.length > 0 && !canHandOver(decision, answer);
}

/** 合法的 carriedFrom（正整数）原样返回，其余（没写、null、0、小数、字符串）返回 null。 */
export function validCarriedFrom(x: unknown): number | null {
  return typeof x === 'number' && Number.isInteger(x) && x > 0 ? x : null;
}

/** 两个选项 id 列表作为集合是否相同（不看顺序）。 */
export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

/**
 * 答案有没有采纳推荐（批阅结果的 followed_recommendation，网页上的「推荐已改」「未采纳推荐」也按它）：
 * 单选看选中的是否在推荐里，多选看集合相同。没有推荐、没作答或填空题为 null。
 */
export function followsRecommendation(d: Decision, a: DecisionAnswer | undefined): boolean | null {
  if (d.type === 'text' || d.recommended.length === 0 || !isDecisionAnswered(d, a)) return null;
  const selected = a!.selected;
  return d.type === 'single' ? d.recommended.includes(selected[0]!) : sameSet(selected, d.recommended);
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

    if (a.carriedFrom !== undefined && a.carriedFrom !== null && validCarriedFrom(a.carriedFrom) === null) {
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

/**
 * 按题提交时这道题能不能交给 Agent：答了（见 isDecisionAnswered），或者没选、只写了备注（「这一题我有话说」）。
 * 选了「其他」并填了内容本来就算答了。
 */
export function canHandOver(decision: Decision, answer: DecisionAnswer | undefined): boolean {
  return isDecisionAnswered(decision, answer) || hasText(answer?.note);
}

/**
 * 交给 Agent 的一题，到了下一版还算不算同一道题（「已交（第 N 版）」，不用再答）：
 * 题型、题干没变，答案里选的每个选项在新版里都还在、文字没变，选了「其他」时新版仍允许「其他」，答案在新题目下仍然合法。
 * 和网页上「题目和上一版不同时不沿用答案」是同一个标准：推荐、推荐理由、选项的补充说明变了都不算。
 */
export function sameDecisionFor(before: Decision, now: Decision, answer: DecisionAnswer): boolean {
  if (before.type !== now.type || normalizeText(before.question) !== normalizeText(now.question)) return false;
  for (const id of answer.selected) {
    if (id === OTHER_OPTION_ID) {
      if (!now.allowOther) return false;
      continue;
    }
    const was = before.options.find((o) => o.id === id);
    const is = now.options.find((o) => o.id === id);
    if (!was || !is || normalizeText(was.label) !== normalizeText(is.label)) return false;
  }
  return validateAnswers([now], { [now.id]: answer }).length === 0;
}
