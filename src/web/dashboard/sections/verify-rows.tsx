/** 交付以后有没有效果：每条的结论、怎么算有效、什么时候看、证据和关联的任务。只照快照写的说，没有验证记录的任务什么都不写。 */
import { Link } from 'react-router';
import { deadlinesOf, homeProject } from '../../../shared/dashboard/model';
import { bjDay, bjDayLabel, deadlineEnd } from '../../../shared/dashboard/time';
import type { DashboardEntry } from '../../../shared/dashboard/types';
import { MarkLabel, type MarkKind } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { Links, Nothing, Time, UnreadMark } from '../parts';
import { sortVerifications, taskName, verificationLabel } from './lib';
import { Fold, More, ProjectName } from './rows';

/** 记号各不相同，也和「已交付」的墨色对勾分得开。 */
const VERIFICATION_MARK: Record<string, MarkKind> = { due: 'conflict', not_effective: 'reject', unknown: 'idle', no_standard: 'drop', not_due: 'hold', effective: 'ok' };

export function VerificationMark({ state }: { state: string | null }) {
  const kind = state !== null && Object.hasOwn(VERIFICATION_MARK, state) ? VERIFICATION_MARK[state]! : 'idle';
  return <MarkLabel kind={kind}>{verificationLabel(state)}</MarkLabel>;
}

/** 已经有结论的：看的时间过去了，要紧的是有没有证据。 */
const isConcluded = (v: DashboardEntry): boolean => v.state === 'effective' || v.state === 'not_effective';

/** 什么时候看。时候过了还没有结论的标出来，但不替它改结论。 */
function LookAt({ entry: v }: { entry: DashboardEntry }) {
  const { now } = useDashboard();
  if (isConcluded(v)) return null;
  const due = deadlinesOf(v).find((d) => d.kind === 'due');
  if (!due) return <span>没写什么时候看</span>;
  const late = deadlineEnd(due) < now.getTime();
  return (
    <span className={late ? 'ds-late' : undefined}>
      {late ? '原定 ' : '到 '}
      {due.day ? bjDayLabel(bjDay(due.at), now) : <Time at={due.at} />} 看{late ? '，已经过了' : ''}
    </span>
  );
}

function VerificationRow({ entry: v, showProject }: { entry: DashboardEntry; showProject: boolean }) {
  const { model, href } = useDashboard();
  const task = v.task_id === null ? undefined : model.tasks.get(v.task_id);
  const links = [...v.evidence, ...v.links];
  // 只重复一遍结论的不算写了怎么算有效
  const how = v.summary === verificationLabel(v.state) ? null : v.summary;
  return (
    <li className="ds-slot ds-verify" data-verification={v.id}>
      <p className="ds-slot-when">
        <VerificationMark state={v.state} />
      </p>
      <div className="ds-main">
        <p className="ds-title">
          {v.title}
          <UnreadMark section="verifications" id={v.id} />
        </p>
        {how ? <p className="ds-text">{how}</p> : v.state === 'no_standard' ? null : (
          <p className="ds-text">
            <span className="ds-quiet">没写怎么算有效</span>
          </p>
        )}
        {v.next && v.state !== 'effective' ? (
          <p className="ds-text">
            <span className="db-k">下一步</span>
            {v.next}
          </p>
        ) : null}
        <div className="ds-meta">
          <LookAt entry={v} />
          {links.length > 0 ? <Links links={links} /> : isConcluded(v) ? <span>没附证据</span> : null}
          {task ? (
            <span>
              <span className="db-k">任务</span>
              <Link className="ds-of" to={href({ view: 'tasks', task: task.id })}>
                {taskName(task, model)}
              </Link>
            </span>
          ) : null}
          {showProject ? <ProjectName id={homeProject(v, model)} /> : null}
          {v.at ? (
            <span>
              <Time at={v.at} /> 记录
            </span>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** 该看的在前；有效的收起。 */
export function VerificationList({ list, showProject = true }: { list: readonly DashboardEntry[]; showProject?: boolean }) {
  const { open, closed } = sortVerifications(list);
  const row = (v: DashboardEntry) => <VerificationRow key={v.id} entry={v} showProject={showProject} />;
  return (
    <>
      {open.length > 0 ? <More items={open} first={20} row={row} /> : <Nothing>没有还要看效果的。</Nothing>}
      <Fold label={closed.every((v) => v.state === 'effective') ? '有效' : '有效、不用再看的'} count={closed.length}>
        <More items={closed} first={20} row={row} />
      </Fold>
    </>
  );
}
