/** 等你定的几种行：待决定、还没批的方案、等你的任务，以及待阅的汇报。 */
import { Link } from 'react-router';
import type { Ask } from '../../../shared/dashboard/model';
import type { DashboardPendingPage } from '../../../shared/dashboard/web';
import { IconSparkle } from '../../components/icons';
import { ApprovalChips } from '../../live/project';
import { pageHref, spaceHref } from '../../pages/lib/space-view';
import { MarkLabel } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { Due, Links, UnreadMark } from '../parts';
import { AskWhere } from './ask-where';
import { Fact } from './rows';
import { TaskRow, type TaskRows } from './task-rows';

/** 一条待决定：要定什么、建议、影响、依据、截止，去哪里处理。 */
function DecisionRow({ ask: { entry: d, target } }: { ask: Extract<Ask, { kind: 'decision' }> }) {
  const { model, href } = useDashboard();
  const task = d.task_id === null ? undefined : model.tasks.get(d.task_id);
  return (
    <li className="ds-row ds-ask" data-ask={d.id}>
      <span className="ds-state">
        {target?.answered ? (
          <MarkLabel kind="done">已处理</MarkLabel>
        ) : (
          <MarkLabel kind="needs" tone="pending">
            等你定
          </MarkLabel>
        )}
      </span>
      <div className="ds-main">
        <h4 className="ds-title">
          {d.title}
          <UnreadMark section="decisions" id={d.id} />
        </h4>
        {d.summary ? <p className="ds-text">{d.summary}</p> : null}
        {d.recommendation ? (
          <p className="ds-rec">
            <span className="db-rec-k">
              <IconSparkle />
              建议
            </span>
            {d.recommendation}
          </p>
        ) : null}
      </div>
      <dl className="ds-facts">
        <Fact label="影响">{d.impact}</Fact>
        {task ? (
          <Fact label="任务">
            <Link to={href({ view: 'tasks', task: task.id })}>{task.title}</Link>
          </Fact>
        ) : null}
        {d.evidence.length + d.links.length > 0 ? (
          <Fact label="依据">
            <Links links={[...d.evidence, ...d.links]} />
          </Fact>
        ) : null}
      </dl>
      <div className="ds-side">
        <Due at={d.due_at} />
        <AskWhere target={target} />
      </div>
    </li>
  );
}

/** 一份还没批的方案，快照里没有对应的待决定。 */
function PlanRow({ plan }: { plan: DashboardPendingPage }) {
  return (
    <li className="ds-row ds-ask" data-ask={plan.id}>
      <span className="ds-state">
        <MarkLabel kind="needs" tone="pending">
          待批方案
        </MarkLabel>
      </span>
      <div className="ds-main">
        <h4 className="ds-title">{plan.title}</h4>
        {plan.approval ? <ApprovalChips approval={plan.approval} /> : null}
        {plan.approval?.target ? <p className="ds-text">{plan.approval.target}</p> : null}
      </div>
      <div className="ds-side">
        <AskWhere target={{ id: plan.id, answered: false }} />
      </div>
    </li>
  );
}

/** 待阅的汇报：看过就行，不算等你定的。 */
export function ReportsLine({ reports }: { reports: readonly DashboardPendingPage[] }) {
  const { spaceId } = useDashboard();
  if (reports.length === 0) return null;
  const to = reports.length === 1 ? pageHref(reports[0]!.id) : spaceHref(spaceId, { kind: 'all' }, 'pending', 'report');
  return (
    <p className="ds-reports">
      还有 {reports.length} 份汇报待阅
      <Link to={to}>去看</Link>
    </p>
  );
}

/** 几件等你定的事：待决定、待批的方案、等你的任务，各用各的行。 */
export function AskList({ asks, rows }: { asks: readonly Ask[]; rows: TaskRows }) {
  return (
    <ul className="ds-list">
      {asks.map((a) => {
        const key = `${a.kind}:${a.id}`;
        if (a.kind === 'decision') return <DecisionRow key={key} ask={a} />;
        return a.kind === 'plan' ? <PlanRow key={key} plan={a.plan} /> : <TaskRow key={key} task={a.task} rows={rows} />;
      })}
    </ul>
  );
}
