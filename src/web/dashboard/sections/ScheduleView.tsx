/** 日程、本人承诺、等外部。 */
import { bjDay, bjDayLabel } from '../../../shared/dashboard/time';
import type { DashboardEntry } from '../../../shared/dashboard/types';
import { useDashboard } from '../context';
import { Block, Nothing } from '../parts';
import { dayDate, sortCommitments, sortWaiting, splitAgenda } from './lib';
import { AgendaRow, CommitmentRow, Fold, More, TaskList, useTaskRows } from './rows';

/** 日程：今天在最前，往后按天；没写时间的在后，过去的收起。 */
export function AgendaList({ list, showProject = true }: { list: readonly DashboardEntry[]; showProject?: boolean }) {
  const { now } = useDashboard();
  const { days, undated, past } = splitAgenda(list, now);
  const today = bjDay(now.toISOString());
  return (
    <div className="ds-agenda">
      {days[0]?.day === today ? null : <Nothing>今天没有日程。</Nothing>}
      {days.map(({ day, slots }) => {
        const label = bjDayLabel(day, now);
        return (
          <section key={day} aria-label={label}>
            <h3 className={`ds-day-name${day === today ? ' is-today' : ''}`}>
              {label}
              {label.includes('月') ? null : <span className="ds-quiet">{dayDate(day)}</span>}
            </h3>
            <ul className="ds-list">
              {slots.map((s) => (
                <AgendaRow key={s.entry.id} slot={s} showProject={showProject} />
              ))}
            </ul>
          </section>
        );
      })}
      {undated.length > 0 ? (
        <section aria-label="没写时间">
          <h3 className="ds-day-name">没写时间</h3>
          <ul className="ds-list">
            {undated.map((s) => (
              <AgendaRow key={s.entry.id} slot={s} showProject={showProject} />
            ))}
          </ul>
        </section>
      ) : null}
      <Fold label="过去的" count={past.length}>
        <More items={past} first={20}>
          {(shown) => (
            <ul className="ds-list">
              {shown.map((s) => (
                <AgendaRow key={s.entry.id} slot={s} showProject={showProject} withDay />
              ))}
            </ul>
          )}
        </More>
      </Fold>
    </div>
  );
}

/** 承诺：逾期和快到期的在前，已了结的收起。 */
export function CommitmentList({ list, showProject = true }: { list: readonly DashboardEntry[]; showProject?: boolean }) {
  const { open, closed } = sortCommitments(list);
  return (
    <>
      {open.length > 0 ? (
        <ul className="ds-list">
          {open.map((c) => (
            <CommitmentRow key={c.id} entry={c} showProject={showProject} />
          ))}
        </ul>
      ) : (
        <Nothing>没有还没兑现的承诺。</Nothing>
      )}
      <Fold label="已了结的" count={closed.length}>
        <More items={closed} first={20}>
          {(shown) => (
            <ul className="ds-list">
              {shown.map((c) => (
                <CommitmentRow key={c.id} entry={c} showProject={showProject} />
              ))}
            </ul>
          )}
        </More>
      </Fold>
    </>
  );
}

export function ScheduleView() {
  const { state, model } = useDashboard();
  const rows = useTaskRows();
  const waiting = sortWaiting(state.data.tasks.filter((t) => t.state === 'waiting'));
  const { agenda, commitments } = state.data;
  return (
    <div className="ds-view ds-cols">
      <Block title="日程" sections={['agenda']}>
        {agenda.length > 0 ? <AgendaList list={agenda} /> : <Nothing>没有日程。</Nothing>}
      </Block>
      <Block title="本人承诺" count={sortCommitments(commitments).open.length} sections={['commitments']}>
        <CommitmentList list={commitments} />
      </Block>
      <Block title="等外部" count={model.totals.waiting} sections={['tasks']}>
        {waiting.length > 0 ? <TaskList tasks={waiting} rows={rows} showProject /> : <Nothing>没有在等外部的事。</Nothing>}
      </Block>
    </div>
  );
}
