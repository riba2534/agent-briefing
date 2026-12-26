/** 日程、本人承诺、在等的、交付以后有没有效果。 */
import { brokenSources, waitingLabel } from '../../../shared/dashboard/model';
import { bjDay, bjDayLabel } from '../../../shared/dashboard/time';
import type { DashboardEntry, DashboardTask } from '../../../shared/dashboard/types';
import { useDashboard } from '../context';
import { Block, Nothing } from '../parts';
import { groupWaiting, sortCommitments, sortVerifications, splitAgenda } from './lib';
import { AgendaRow, CommitmentRow, DayName, Fold, More } from './rows';
import { TaskList, useTaskRows, type TaskRows } from './task-rows';
import { VerificationList } from './verify-rows';

/** 日程：今天在最前，往后按天；没写时间的在后，过去的收起。 */
export function AgendaList({ list, showProject = true }: { list: readonly DashboardEntry[]; showProject?: boolean }) {
  const { now } = useDashboard();
  const { days, undated, past } = splitAgenda(list, now);
  const today = bjDay(now.toISOString());
  return (
    <div className="ds-agenda">
      {days[0]?.day === today ? null : <Nothing>今天没有日程。</Nothing>}
      {days.map(({ day, slots }) => {
        return (
          <section key={day} aria-label={bjDayLabel(day, now)}>
            <h3 className={`ds-day-name${day === today ? ' is-today' : ''}`}>
              <DayName day={day} />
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
        <More items={past} first={20} row={(s) => <AgendaRow key={s.entry.id} slot={s} showProject={showProject} withDay />} />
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
        <More items={closed} first={20} row={(c) => <CommitmentRow key={c.id} entry={c} showProject={showProject} />} />
      </Fold>
    </>
  );
}

/** 在等的，按等谁分开。都没写等谁时（旧快照）不分，直接列。 */
export function WaitingList({ list, rows }: { list: readonly DashboardTask[]; rows: TaskRows }) {
  const groups = groupWaiting(list);
  if (groups.length === 0) return <Nothing>没有在等的事。</Nothing>;
  if (groups.length === 1 && groups[0]!.kind === null) return <TaskList tasks={groups[0]!.tasks} rows={rows} showProject />;
  return groups.map(({ kind, tasks }) => {
    const label = kind === null ? '没写等谁' : waitingLabel(kind);
    return (
      <section key={kind ?? ''} className="ds-group" aria-label={label}>
        <header className="ds-group-head">
          <h3>{label}</h3>
          <span className="ds-quiet">{tasks.length} 件</span>
        </header>
        <TaskList tasks={tasks} rows={rows} showProject />
      </section>
    );
  });
}

export function ScheduleView() {
  const { state, model } = useDashboard();
  const rows = useTaskRows();
  const { agenda, commitments, verifications } = state.data;
  const plans = (
    <>
      <Block title="日程" sections={['agenda']}>
        {agenda.length > 0 ? <AgendaList list={agenda} /> : <Nothing>没有日程。</Nothing>}
      </Block>
      <Block title="本人承诺" count={sortCommitments(commitments).open.length} sections={['commitments']}>
        <CommitmentList list={commitments} />
      </Block>
    </>
  );
  const waiting = (
    <Block title="在等" count={model.totals.waiting} sections={['tasks']}>
      <WaitingList list={model.projects.flatMap((p) => p.groups.waiting)} rows={rows} />
    </Block>
  );
  // 没有效果验证（旧快照）时还是三栏；有了以后日程和承诺排在一栏里，不把哪一块挤到第二行
  const verify = verifications.length > 0 || brokenSources(state.data, 'verifications').length > 0;
  return (
    <div className="ds-view ds-cols">
      {verify ? <div className="ds-stack">{plans}</div> : plans}
      {waiting}
      {verify ? (
        <Block title="效果验证" count={sortVerifications(verifications).open.length} sections={['verifications']}>
          <VerificationList list={verifications} />
        </Block>
      ) : null}
    </div>
  );
}
