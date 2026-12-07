/** 批阅结论、批注类型的中文名和批注长度上限：网页和给 Agent 的结果摘要共用。 */
import type { AnnotationKind, Verdict } from './briefing/types';

export const VERDICT_LABEL: Record<Verdict, string> = {
  approve: '同意',
  revise: '要求修改',
  reject: '否决',
  not_mine: '不归我管，别跟了',
  on_hold: '先放着',
};

/** 汇报的结论只有一种：已阅。库里存 approve，给 Agent 的结果里是 acknowledged。 */
export const ACKNOWLEDGED_LABEL = '已阅';

export const ANNOTATION_KIND_LABEL: Record<AnnotationKind, string> = {
  comment: '评论',
  change_request: '要求修改',
  question: '疑问',
};

/** 批注内容的长度上限（字）。 */
export const ANNOTATION_BODY_MAX = 4000;
