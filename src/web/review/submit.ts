/**
 * 提交前校验、答案的文字摘要、「复制给 Agent 的提示」。纯函数。
 */
import { isDecisionAnswered, validateAnswers } from '../../shared/briefing';
import { issueDecisionId } from './draft';
import { OTHER_OPTION_ID, type Decision, type DecisionAnswer, type ReviewAnswers, type Verdict } from '../../shared/briefing/types';

export const VERDICT_TEXT: Record<Verdict, string> = {
  approve: '同意',
  revise: '要求修改',
  reject: '否决',
};

export type SubmitCheck =
  | { ok: true }
  | {
      ok: false;
      code: 'required_unanswered' | 'comment_required' | 'revise_needs_feedback' | 'invalid_answers';
      message: string;
      /** 需要滚动过去的题目 id（第一道没答的必答题，或第一道答案不合法的题）。 */
      decisionId?: string;
      /** 没答的必答题（按文档顺序）。 */
      missing?: string[];
    };

export interface SubmitInput {
  verdict: Verdict;
  decisions: Decision[];
  answers: ReviewAnswers;
  comment: string;
  /** 本版批注条数。 */
  annotationCount: number;
}

/** 按文档顺序列出没答的必答题。 */
export function unansweredRequired(decisions: Decision[], answers: ReviewAnswers): Decision[] {
  return decisions.filter((d) => d.required && !isDecisionAnswered(d, answers[d.id]));
}

/**
 * 提交前校验，规则与服务端一致（CONTRACT.md 第 3 节 B2）：
 * 同意：必答题都要答完；否决：总评必填；要求修改：至少一条本版批注或总评。
 * 另外三种结论都先检查答案结构（例如多选少于下限）。
 */
export function checkSubmit(input: SubmitInput): SubmitCheck {
  const { verdict, decisions, answers, comment, annotationCount } = input;
  const issues = validateAnswers(decisions, answers);
  if (issues.length > 0) {
    const first = issues[0]!;
    return { ok: false, code: 'invalid_answers', message: first.message, decisionId: issueDecisionId(first.field) ?? undefined };
  }
  const hasComment = comment.trim().length > 0;
  if (verdict === 'approve') {
    const missing = unansweredRequired(decisions, answers);
    if (missing.length > 0) {
      return {
        ok: false,
        code: 'required_unanswered',
        message: `还有 ${missing.length} 道必答题没答`,
        decisionId: missing[0]!.id,
        missing: missing.map((d) => d.id),
      };
    }
  } else if (verdict === 'reject') {
    if (!hasComment) return { ok: false, code: 'comment_required', message: '否决时请在总评里写一句原因' };
  } else if (!hasComment && annotationCount === 0) {
    return { ok: false, code: 'revise_needs_feedback', message: '要求修改时，请至少写一条批注或总评' };
  }
  return { ok: true };
}

/**
 * 一道题答案的文字摘要：选项用「、」连接，其他写成「其他：…」，填空题加书名号。
 * 没作答返回 null。maxText 用于概要卡里截断长文本。
 */
export function answerSummary(decision: Decision, answer: DecisionAnswer | undefined, maxText = 0): string | null {
  if (!answer || !isDecisionAnswered(decision, answer)) return null;
  const cut = (s: string) => (maxText > 0 && s.length > maxText ? `${s.slice(0, maxText)}…` : s);
  if (decision.type === 'text') return `「${cut((answer.text ?? '').trim())}」`;
  return answer.selected
    .map((id) => {
      if (id === OTHER_OPTION_ID) return `其他：${cut((answer.other ?? '').trim())}`;
      return decision.options.find((o) => o.id === id)?.label ?? id;
    })
    .join('、');
}

export function optionLabels(decision: Decision, ids: string[]): string {
  return ids.map((id) => decision.options.find((o) => o.id === id)?.label ?? id).join('、');
}

/** 「复制给 Agent 的提示」，文本见 CONTRACT.md 第 5 节。 */
export function agentPrompt(input: { publicUrl: string; title: string; version: number; verdict: Verdict; ref: string }): string {
  const base = input.publicUrl.replace(/\/+$/, '');
  return [
    `我已经在 Agent Briefing 上批阅了「${input.title}」第 ${input.version} 版，结论：${VERDICT_TEXT[input.verdict]}。`,
    `请取回批阅结果：curl -sS "${base}/api/v1/pages/${input.ref}/review" -H "Authorization: Bearer $BRIEFING_KEY"`,
  ].join('\n');
}
