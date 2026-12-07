/**
 * 批阅结论在库里怎么存。reviews.verdict 有 CHECK 约束，只允许 approve / revise / reject，不改库：
 * - 同意、要求修改、否决照旧存在 verdict 列；
 * - 「不归我管，别跟了」（not_mine）、「先放着」（on_hold）的 verdict 列存 reject（回滚到旧程序时按否决处理：不执行、先问用户），
 *   真实的结论记在同一行 answers JSON 的保留键 VERDICT_KEY 上。题目 id 只能用字母、数字、_ 和 -（DECISION_ID_RE），
 *   不会和它撞上；读答案的地方都经过 parseAnswersJson，会把它去掉。
 * 只认「verdict 列是 reject、answers 里记的是这两种之一」：旧程序改写过的行（撤回后重新提交会整份重写 answers）不会被误认。
 */
import type { ReviewRow } from '../auth/rows';
import { isQuickVerdict, type BaseVerdict, type ReviewAnswers, type Verdict } from '../../shared/briefing/types';

/** answers JSON 里记真实结论的保留键。 */
export const VERDICT_KEY = '$verdict';

/** 这一行批阅的结论（五种之一）；草稿为 null。 */
export function reviewVerdict(row: Pick<ReviewRow, 'verdict' | 'answers'>): Verdict | null {
  if (row.verdict !== 'reject') return row.verdict;
  try {
    const v = JSON.parse(row.answers) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, VERDICT_KEY)) {
      const exact = (v as Record<string, unknown>)[VERDICT_KEY];
      if (isQuickVerdict(exact)) return exact;
    }
  } catch {
    /* 损坏的数据按 verdict 列 */
  }
  return 'reject';
}

/** 提交时写进 verdict 列和 answers 列的值。 */
export function storedVerdict(verdict: Verdict, answers: ReviewAnswers): { verdict: BaseVerdict; answers: string } {
  if (isQuickVerdict(verdict)) return { verdict: 'reject', answers: JSON.stringify({ ...answers, [VERDICT_KEY]: verdict }) };
  return { verdict, answers: JSON.stringify(answers) };
}
