import type { ReactNode } from 'react';
import type { PageStatusDTO } from '../../shared/web-api';
import type { Verdict } from '../../shared/briefing/types';
import { VERDICT_LABEL } from '../../shared/review';
import { IconCheck, IconClose, IconPencil } from '../components/icons';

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

export function StatusMark({ kind, spin = false }: { kind: MarkKind; spin?: boolean }) {
  const cls = ['mark', kind === 'ok' ? 'done ok' : kind];
  if (spin && kind === 'halo') cls.push('spin');
  let glyph = null;
  if (kind === 'done' || kind === 'ok') glyph = <IconCheck />;
  else if (kind === 'revise') glyph = <IconPencil />;
  else if (kind === 'reject') glyph = <IconClose />;
  return (
    <span className={cls.join(' ')} aria-hidden="true">
      {glyph}
    </span>
  );
}

/** 文字颜色档：页面状态，或 conflict（有新版本，橙字）。不传就是默认的次要墨色。 */
export type MarkTone = PageStatusDTO | 'conflict';

/** 状态 = 记号 + 文字（.status）。 */
export function MarkLabel({ kind, tone, spin = false, children }: { kind: MarkKind; tone?: MarkTone; spin?: boolean; children: ReactNode }) {
  return (
    <span className={tone ? `status is-${tone}` : 'status'}>
      <StatusMark kind={kind} spin={spin} />
      {children}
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
    <MarkLabel kind={STATUS_MARK[status]} tone={status} spin={spin}>
      {STATUS_LABEL[status]}
    </MarkLabel>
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
