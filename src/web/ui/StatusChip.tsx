import type { PageStatusDTO } from '../../shared/web-api';
import type { Verdict } from '../../shared/briefing/types';

export const STATUS_LABEL: Record<PageStatusDTO, string> = {
  pending: '待批阅',
  reviewed: '已批阅',
  collected: '已被取走',
  archived: '已归档',
};

export const VERDICT_LABEL: Record<Verdict, string> = {
  approve: '同意',
  revise: '要求修改',
  reject: '否决',
};

export function StatusChip({ status }: { status: PageStatusDTO }) {
  return <span className={`chip ${status}`}>{STATUS_LABEL[status]}</span>;
}

export function VerdictChip({ verdict }: { verdict: Verdict }) {
  const cls = verdict === 'approve' ? 'reviewed' : verdict === 'revise' ? 'revise' : 'reject';
  return <span className={`chip ${cls}`}>{VERDICT_LABEL[verdict]}</span>;
}
