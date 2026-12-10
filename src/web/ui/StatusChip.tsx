import type { ReactNode } from 'react';
import type { PageStatusDTO } from '../../shared/web-api';
import type { PageType, Verdict } from '../../shared/briefing/types';
import { ACKNOWLEDGED_LABEL, VERDICT_LABEL } from '../../shared/review';
import { IconCheck, IconClose, IconMinus, IconPause, IconPencil } from '../components/icons';

export const STATUS_LABEL: Record<PageStatusDTO, string> = {
  pending: '待批阅',
  reviewed: '已批阅',
  collected: '已被取走',
  archived: '已归档',
};

/** 汇报的状态文字：待阅 / 已阅（等 Agent 取走）/ 已被取走 / 已归档。 */
export const REPORT_STATUS_LABEL: Record<PageStatusDTO, string> = {
  pending: '待阅',
  reviewed: '已阅',
  collected: '已被取走',
  archived: '已归档',
};

/** 按页面类型取状态文字；type 不传（旧服务端）按方案。 */
export function statusLabel(status: PageStatusDTO, type?: PageType): string {
  return (type === 'report' ? REPORT_STATUS_LABEL : STATUS_LABEL)[status];
}

/**
 * 状态记号（设计系统 §状态）：
 * needs 需要你处理（琥珀圆点）、halo 进行中/等 Agent（光环）、done 完成（墨色对勾）、idle 归档（空心圈），
 * 结论 ok / revise / reject / drop（不归我管，别跟了）/ hold（先放着），以及 conflict 有新版本（橙点）。spin 只给光环加转动，列表里不转。
 */
export type MarkKind = 'needs' | 'halo' | 'done' | 'idle' | 'ok' | 'revise' | 'reject' | 'drop' | 'hold' | 'conflict';

/** 记号里画的图形（圆点、光环、空心圈是纯 CSS，没有图形）。提交后横幅左边的图标也用它。 */
export const MARK_GLYPH: Partial<Record<MarkKind, ReactNode>> = {
  done: <IconCheck />,
  ok: <IconCheck />,
  revise: <IconPencil />,
  reject: <IconClose />,
  drop: <IconMinus />,
  hold: <IconPause />,
};

export function StatusMark({ kind, spin = false }: { kind: MarkKind; spin?: boolean }) {
  const cls = ['mark', kind === 'ok' ? 'done ok' : kind];
  if (spin && kind === 'halo') cls.push('spin');
  return (
    <span className={cls.join(' ')} aria-hidden="true">
      {MARK_GLYPH[kind] ?? null}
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

/**
 * 页面状态：记号 + 文字。待批阅=需要你，已批阅=等 Agent 取走，已被取走=完成，已归档=空心圈。
 * 汇报（type=report）记号相同，文字是待阅 / 已阅。
 */
export function StatusChip({ status, type, spin = false }: { status: PageStatusDTO; type?: PageType; spin?: boolean }) {
  return (
    <MarkLabel kind={STATUS_MARK[status]} tone={status} spin={spin}>
      {statusLabel(status, type)}
    </MarkLabel>
  );
}

export const VERDICT_MARK: Record<Verdict, MarkKind> = { approve: 'ok', revise: 'revise', reject: 'reject', not_mine: 'drop', on_hold: 'hold' };

/** 批阅结论：彩色记号 + 同色文字。汇报（type=report）只有「已阅」：墨色对勾 + 墨色文字。 */
export function VerdictChip({ verdict, type }: { verdict: Verdict; type?: PageType }) {
  if (type === 'report') {
    return (
      <span className="verdict v-ack">
        <StatusMark kind="done" />
        {ACKNOWLEDGED_LABEL}
      </span>
    );
  }
  return (
    <span className={`verdict v-${verdict}`}>
      <StatusMark kind={VERDICT_MARK[verdict]} />
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

const TYPE_TAG: Partial<Record<PageType, string>> = { report: '汇报', item: '事项', display: '展示' };

/** 页面类型记号：汇报「汇报」、事项「事项」、展示页「展示」小标签；方案不显示（现有页面的样子不变）。 */
export function TypeTag({ type }: { type?: PageType }) {
  const label = type ? TYPE_TAG[type] : undefined;
  return label ? <span className="chip type-tag">{label}</span> : null;
}
