/**
 * 看板卡片、活页页头、批阅页事项条共用的小部件：事项状态、紧凑的阶段条、截止、多久前更新和可能过时的记号。
 * 琥珀色只给「等你」（需要你处理）；截止临近、逾期只用文字颜色；Agent 新写的进展用强调色「新」。
 */
import { ITEM_STATE_LABEL, type ItemState, type StageInfo } from '../../shared/briefing/types';
import { dueText } from '../../shared/live';
import type { LiveCardDTO } from '../../shared/web-api';
import { IconClock } from '../components/icons';
import { formatDateTime, formatRelative } from '../ui/format';
import { MarkLabel, StatusMark, type MarkKind } from '../ui/StatusChip';

/** 事项状态的记号：等你=琥珀点（需要你处理），Agent 在做=光环，等外部=空心圈，先放着=暂停，已完结=对勾。 */
export const STATE_MARK: Record<ItemState, MarkKind> = {
  needs_you: 'needs',
  working: 'halo',
  waiting: 'idle',
  on_hold: 'hold',
  done: 'done',
};

/** 事项状态：记号 + 文字。等你的文字用墨色加重（同待批阅）。 */
export function StateLabel({ state }: { state: ItemState }) {
  return (
    <MarkLabel kind={STATE_MARK[state]} tone={state === 'needs_you' ? 'pending' : undefined}>
      {ITEM_STATE_LABEL[state]}
    </MarkLabel>
  );
}

/** 阶段的一句话：「第 2/4 步 · 出方案」；还没开始时「共 4 步，还没开始」。 */
export function stageText(stage: StageInfo): string {
  const i = stage.current === null ? -1 : stage.steps.indexOf(stage.current);
  return i < 0 ? `共 ${stage.steps.length} 步，还没开始` : `第 ${i + 1}/${stage.steps.length} 步 · ${stage.current}`;
}

/**
 * 紧凑的阶段条：一排小格（做完的和当前的填满）加一句「第 n/m 步 · 当前步名」。窄屏只留那句话（见 board.css）。
 * 小格只是示意，读屏读那句话。
 */
export function StageMini({ stage }: { stage: StageInfo }) {
  const cur = stage.current === null ? -1 : stage.steps.indexOf(stage.current);
  return (
    <div className="lv-stage">
      <span className="lv-steps" aria-hidden="true">
        {stage.steps.map((s, i) => (
          <span key={i} className={`lv-step${i < cur ? ' done' : i === cur ? ' cur' : ''}`} title={s} />
        ))}
      </span>
      <span className="lv-stage-text">{stageText(stage)}</span>
    </div>
  );
}

/** 截止：「截止 12-20 · 还有 3 天」；3 天内、逾期用警示色（逾期更重），已完结的不警示。 */
export function DueLine({ due, state, now }: { due: string; state: ItemState | null; now?: Date }) {
  const info = dueText(due, now ?? new Date(), state);
  if (!info) return null;
  const overdue = info.text.startsWith('已逾期');
  return (
    <span className={`lv-due${info.soon ? (overdue ? ' over' : ' soon') : ''}`}>
      截止 {due.slice(5)} · {info.text}
    </span>
  );
}

/** 「可能过时」：Agent 超过预期的时间没更新。中性的时钟记号，不用琥珀色。 */
export function StaleMark() {
  return (
    <span className="lv-stale" title="超过了预期的更新时间，Agent 可能没在跟进">
      <IconClock />
      可能过时
    </span>
  );
}

/** 多久前更新（最近更新 = 当前版本发布和最近一条进展里较晚的），后面跟可能过时的记号。 */
export function UpdatedLine({ card, now }: { card: Pick<LiveCardDTO, 'lastUpdate' | 'stale'>; now?: Date }) {
  return (
    <span className="lv-updated">
      <span title={formatDateTime(card.lastUpdate)}>{formatRelative(card.lastUpdate, now)}更新</span>
      {card.stale ? <StaleMark /> : null}
    </span>
  );
}

/** Agent 新写的回复和进展还没看过：强调色「新」。 */
export function UnseenNotes({ card }: { card: Pick<LiveCardDTO, 'notes'> }) {
  const unseen = card.notes?.unseen ?? 0;
  if (unseen <= 0) return null;
  return (
    <span className="lv-new" title={card.notes?.latest.excerpt}>
      {unseen} 条新进展
    </span>
  );
}

/** 「展示」「事项」类型的记号（页面列表、页头）：和汇报的「汇报」小标签同一个样子。 */
export function LiveTag({ type }: { type: 'item' | 'display' }) {
  return <span className="chip type-tag">{type === 'item' ? '事项' : '展示'}</span>;
}

/** 状态记号不带文字（窄处用）。 */
export function StateMark({ state }: { state: ItemState }) {
  return <StatusMark kind={STATE_MARK[state]} />;
}
