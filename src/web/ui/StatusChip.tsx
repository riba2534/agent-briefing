import type { PageStatusDTO } from '../../shared/web-api';
import type { Verdict } from '../../shared/briefing/types';
import { VERDICT_LABEL } from '../../shared/review';

export const STATUS_LABEL: Record<PageStatusDTO, string> = {
  pending: '待批阅',
  reviewed: '已批阅',
  collected: '已被取走',
  archived: '已归档',
};

/**
 * 状态记号（设计系统 §状态）：
 * needs 需要你处理（琥珀圆点）、halo 进行中/等 Agent（光环）、done 完成（墨色对勾）、idle 归档（空心圈），
 * 三种结论 ok / revise / reject，以及 conflict 有新版本（橙点）。spin 只给光环加转动，列表里不转。
 */
export type MarkKind = 'needs' | 'halo' | 'done' | 'idle' | 'ok' | 'revise' | 'reject' | 'conflict';

export function StatusMark({ kind, spin = false, className }: { kind: MarkKind; spin?: boolean; className?: string }) {
  const cls = ['mark', kind === 'ok' ? 'done ok' : kind];
  if (spin && kind === 'halo') cls.push('spin');
  if (className) cls.push(className);
  let glyph = null;
  if (kind === 'done' || kind === 'ok') glyph = <path d="M3.2 8.4l2.9 2.9 6.7-6.7" />;
  else if (kind === 'revise') glyph = <path d="M4 12.2l1-3.2 6-6 2.2 2.2-6 6-3.2 1z" />;
  else if (kind === 'reject') glyph = <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />;
  return (
    <span className={cls.join(' ')} aria-hidden="true">
      {glyph ? (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" focusable="false">
          {glyph}
        </svg>
      ) : null}
    </span>
  );
}

const STATUS_MARK: Record<PageStatusDTO, MarkKind> = {
  pending: 'needs',
  reviewed: 'halo',
  collected: 'done',
  archived: 'idle',
};

/** 页面状态：记号 + 文字。待批阅=需要你，已批阅=等 Agent 取走，已被取走=完成，已归档=空心圈。 */
export function StatusChip({ status, spin = false }: { status: PageStatusDTO; spin?: boolean }) {
  return (
    <span className={`status is-${status}`}>
      <StatusMark kind={STATUS_MARK[status]} spin={spin} />
      {STATUS_LABEL[status]}
    </span>
  );
}

const VERDICT_MARK: Record<Verdict, MarkKind> = { approve: 'ok', revise: 'revise', reject: 'reject' };

/** 批阅结论：彩色记号 + 同色文字。 */
export function VerdictChip({ verdict }: { verdict: Verdict }) {
  return (
    <span className={`verdict v-${verdict}`}>
      <StatusMark kind={VERDICT_MARK[verdict]} />
      {VERDICT_LABEL[verdict]}
    </span>
  );
}
