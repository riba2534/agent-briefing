/**
 * 提交前校验、答案的文字摘要、「复制给 Agent 的提示」。纯函数。
 */
import { isDecisionAnswered, unansweredRequired, validateAnswers } from '../../shared/briefing';
import { OTHER_OPTION_ID, type Decision, type DecisionAnswer, type ReviewAnswers, type Verdict } from '../../shared/briefing/types';
import { VERDICT_LABEL } from '../../shared/review';
import { issueDecisionId } from './draft';

/** 总评的长度上限，与服务端 src/server/pages/review.ts 的 COMMENT_MAX_CHARS 一致（按 UTF-16 码元计，和输入框 maxLength 相同）。 */
export const COMMENT_MAX_CHARS = 10_000;

export type SubmitCheck =
  | { ok: true }
  | {
      ok: false;
      code: 'required_unanswered' | 'comment_required' | 'comment_too_long' | 'revise_needs_feedback' | 'invalid_answers';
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

/**
 * 提交前校验，规则与服务端一致（CONTRACT.md 第 3 节 B2）：
 * 同意：必答题都要答完；否决：总评必填；要求修改：至少一条本版批注或总评。
 * 另外三种结论都先检查总评长度和答案结构（例如多选少于下限）。
 */
export function checkSubmit(input: SubmitInput): SubmitCheck {
  const { verdict, decisions, answers, comment, annotationCount } = input;
  if (comment.length > COMMENT_MAX_CHARS) {
    return { ok: false, code: 'comment_too_long', message: `总评最多 ${COMMENT_MAX_CHARS} 字，现在有 ${comment.length} 字，请删减后再提交` };
  }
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

/**
 * 拼进提示前整理一行文字（纵深防御，防止标题伪造出额外的行）：
 * 所有空白（含 \r \n \t、U+0085、U+2028/U+2029）折叠成一个空格，去掉其余控制字符和双向文本控制字符。
 */
export function promptSafeText(s: string): string {
  return s
    .replace(/[\s\u0085]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** 「复制给 Agent 的提示」，文本见 CONTRACT.md 第 5 节。 */
export function agentPrompt(input: { publicUrl: string; title: string; version: number; verdict: Verdict; ref: string }): string {
  const base = input.publicUrl.replace(/\/+$/, '');
  return [
    `我已经在 Agent Briefing 上批阅了「${promptSafeText(input.title)}」第 ${input.version} 版，结论：${VERDICT_LABEL[input.verdict]}。`,
    `请取回批阅结果：curl -sS "${base}/api/v1/pages/${input.ref}/review" -H "Authorization: Bearer $BRIEFING_KEY"`,
  ].join('\n');
}
