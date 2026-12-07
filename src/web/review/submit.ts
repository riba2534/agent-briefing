/**
 * 提交前校验、答案的文字摘要、「复制给 Agent 的提示」。纯函数。
 */
import { isDecisionAnswered, unansweredRequired, validateAnswers } from '../../shared/briefing';
import { isQuickVerdict, OTHER_OPTION_ID, type Decision, type DecisionAnswer, type PageType, type ReviewAnswers, type Verdict } from '../../shared/briefing/types';
import { VERDICT_LABEL } from '../../shared/review';
import { issueDecisionId } from './draft';
import { feedbackText, verbObject, type ReportFeedback } from './report';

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
  /** 已经交给 Agent 的题（按题提交）：算答了，只写了备注、没选的也是。 */
  settled?: ReadonlySet<string>;
}

/**
 * 提交前校验，规则与服务端一致（CONTRACT.md 第 3 节 B2）：
 * 同意：必答题都要答完；否决：总评必填；要求修改：至少一条本版批注或总评；
 * 不归我管，别跟了、先放着：不要求作答、总评和批注。
 * 都先检查总评长度和答案结构（例如多选少于下限；后两种按草稿的规则，不查多选下限）。
 */
export function checkSubmit(input: SubmitInput): SubmitCheck {
  const { verdict, decisions, answers, comment, annotationCount } = input;
  if (comment.length > COMMENT_MAX_CHARS) {
    return { ok: false, code: 'comment_too_long', message: `总评最多 ${COMMENT_MAX_CHARS} 字，现在有 ${comment.length} 字，请删减后再提交` };
  }
  const issues = validateAnswers(decisions, answers, { draft: isQuickVerdict(verdict) });
  if (issues.length > 0) {
    const first = issues[0]!;
    return { ok: false, code: 'invalid_answers', message: first.message, decisionId: issueDecisionId(first.field) ?? undefined };
  }
  const hasComment = comment.trim().length > 0;
  if (verdict === 'approve') {
    const missing = unansweredRequired(decisions, answers).filter((d) => !input.settled?.has(d.id));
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
  } else if (verdict === 'revise' && !hasComment && annotationCount === 0) {
    return { ok: false, code: 'revise_needs_feedback', message: '要求修改时，请至少写一条批注或总评' };
  }
  return { ok: true };
}

/** 点了提交按钮之后怎么做。 */
export type SubmitStep =
  /** 校验没过：提示并带到出问题的地方，不提交。 */
  | { kind: 'invalid'; check: Extract<SubmitCheck, { ok: false }> }
  /** 没联网：只提示（草稿已经在本机），不打开确认框。 */
  | { kind: 'offline' }
  /** 方案的同意、要求修改、否决：打开确认框，确认后才提交。 */
  | { kind: 'confirm'; verdict: Verdict }
  /** 汇报的「已阅」（按 approve 存），方案的「不归我管，别跟了」「先放着」：点一下就提交，不弹确认框。 */
  | { kind: 'submit'; verdict: Verdict };

/** 点一下就提交、不弹确认框：汇报的「已阅」和方案的「不归我管，别跟了」「先放着」（Agent 取走之前都能撤回）。 */
export function isOneTap(type: PageType, verdict: Verdict): boolean {
  return type === 'report' || isQuickVerdict(verdict);
}

/**
 * 点了提交按钮（方案的各种结论，或汇报的「已阅」）之后的下一步。
 * 方案：先校验（checkSubmit），再看有没有联网；同意、要求修改、否决再弹确认框，不归我管、先放着直接提交。
 * 汇报：一律按 approve 提交（服务端不检查必答、总评、批注），只检查总评长度和有没有联网，不弹确认框。
 */
export function submitStep(input: SubmitInput & { type: PageType; online: boolean }): SubmitStep {
  const report = input.type === 'report';
  const verdict: Verdict = report ? 'approve' : input.verdict;
  const check = checkSubmit({ ...input, verdict });
  if (!check.ok) return { kind: 'invalid', check };
  if (!input.online) return { kind: 'offline' };
  return isOneTap(input.type, verdict) ? { kind: 'submit', verdict } : { kind: 'confirm', verdict };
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

/**
 * 「复制给 Agent 的提示」，文本见 CONTRACT.md 第 5 节。
 * report：这一版是汇报时传随「已阅」交出去的批注和总评，说法改成「我已阅…」。
 */
export function agentPrompt(input: { publicUrl: string; title: string; version: number; verdict: Verdict; ref: string; report?: ReportFeedback }): string {
  const base = input.publicUrl.replace(/\/+$/, '');
  if (input.report) {
    const what = feedbackText(input.report);
    const said = what ? verbObject('留了', what) : '没有批注和总评';
    return [
      `我已阅 Agent Briefing 上的汇报「${promptSafeText(input.title)}」第 ${input.version} 版，${said}。`,
      `请取回结果：curl -sS "${base}/api/v1/pages/${input.ref}/review" -H "Authorization: Bearer $BRIEFING_KEY"`,
    ].join('\n');
  }
  return [
    `我已经在 Agent Briefing 上批阅了「${promptSafeText(input.title)}」第 ${input.version} 版，结论：${VERDICT_LABEL[input.verdict]}。`,
    `请取回批阅结果：curl -sS "${base}/api/v1/pages/${input.ref}/review" -H "Authorization: Bearer $BRIEFING_KEY"`,
  ].join('\n');
}
