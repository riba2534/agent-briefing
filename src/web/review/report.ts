/**
 * 汇报（这一版 front matter 的 type 是 report）的界面文案：「已阅」按钮、提交后的提示、只读状态。纯函数。
 * 汇报没有选择题：机主看完点一下「已阅」就提交（按 approve 存），这一版的批注和总评随它一起交给 Agent。
 */

/** 随「已阅」一起交给 Agent 的东西：这一版的批注条数（含从更早版本带过来的，和确认框的条数算法一致）、总评写了没有。 */
export interface ReportFeedback {
  annotations: number;
  comment: boolean;
}

/** 「2 条批注」「总评」「2 条批注和总评」；都没有时为 null。 */
export function feedbackText({ annotations, comment }: ReportFeedback): string | null {
  const notes = annotations > 0 ? `${annotations} 条批注` : null;
  if (notes && comment) return `${notes}和总评`;
  return notes ?? (comment ? '总评' : null);
}

/** 动词接宾语：宾语以数字开头时中间空一格（「提交 2 条批注」「提交总评」）。 */
export function verbObject(verb: string, what: string): string {
  return /^\d/.test(what) ? `${verb} ${what}` : `${verb}${what}`;
}

/** 「已阅」按钮的阶段：没点、正在提交、提交成功后正在找下一份。 */
export type AckPhase = 'idle' | 'submitting' | 'advancing';

/**
 * 提交栏里「已阅」按钮的文字。long 是完整说法（也是读屏名称）；short 是手机窄屏上和「批注」「总评」挤在一行时的说法。
 */
export function ackButtonLabel(feedback: ReportFeedback, phase: AckPhase = 'idle'): { long: string; short: string } {
  if (phase === 'submitting') return { long: '正在提交…', short: '正在提交…' };
  if (phase === 'advancing') return { long: '已阅，正在找下一份…', short: '正在找下一份…' };
  const what = feedbackText(feedback);
  if (!what) return { long: '已阅', short: '已阅' };
  return { long: `已阅，${verbObject('提交', what)}`, short: `已阅 · ${what}` };
}

/** 提交后的说法接在「已阅」后面：「，提交了 2 条批注」；没有批注和总评时为空。 */
export function ackSuffix(feedback: ReportFeedback): string {
  const what = feedbackText(feedback);
  return what ? `，${verbObject('提交了', what)}` : '';
}

/** 留在本页时的轻提示。 */
export function ackToast(feedback: ReportFeedback): string {
  return `已阅${ackSuffix(feedback)}`;
}
