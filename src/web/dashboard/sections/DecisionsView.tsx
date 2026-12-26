/** 待决定：按项目合并，写明建议和影响，去原页面处理。 */
import { byAtDesc, ownerProject, projectKey } from '../../../shared/dashboard/model';
import { entryWord, isOpenEntry, type DashboardEntry } from '../../../shared/dashboard/types';
import { useDashboard } from '../context';
import { Block, Links, Nothing, Time } from '../parts';
import { AskList, ReportsLine } from './ask-rows';
import { Fold, More, ProjectGroup, ProjectName } from './rows';
import { useTaskRows } from './task-rows';

function ClosedRow({ decision: d }: { decision: DashboardEntry }) {
  const { model } = useDashboard();
  return (
    <li className="ds-slot is-over" data-closed={d.id}>
      <p className="ds-slot-when">
        <span className="chip">{entryWord(d.state!)}</span>
      </p>
      <div className="ds-main">
        <p className="ds-title">{d.title}</p>
        {d.summary ? <p className="ds-text">{d.summary}</p> : null}
        <div className="ds-meta">
          <ProjectName id={ownerProject(d, model.byId)} />
          <Links links={[...d.evidence, ...d.links]} />
          <Time at={d.at} />
        </div>
      </div>
    </li>
  );
}

export function DecisionsView() {
  const { state, model } = useDashboard();
  const rows = useTaskRows();
  const asking = model.projects.filter((p) => p.asks.length > 0);
  const answered = model.projects.flatMap((p) => p.answered);
  // 没有别的事要定的项目，它们的汇报合起来在最后写一句
  const otherReports = model.projects.filter((p) => p.asks.length === 0).flatMap((p) => p.reports);
  const closed = state.data.decisions.filter((d) => !isOpenEntry(d)).sort(byAtDesc);

  return (
    <Block title="等你定的事" count={model.totals.needsYou} sections={['decisions', 'tasks']} className="ds-view">
      <p className="ds-lead">这里只列出来，批阅在原来的页面做；在这里看过不算同意。</p>
      {asking.length === 0 ? <Nothing>现在没有等你定的事。</Nothing> : null}
      {asking.map((p) => (
        <ProjectGroup key={projectKey(p.id)} project={p} count={`${p.asks.length} 件`}>
          <AskList asks={p.asks} rows={rows} />
          <ReportsLine reports={p.reports} />
        </ProjectGroup>
      ))}
      <ReportsLine reports={otherReports} />
      <Fold label="你已处理，等 Agent 更新" count={answered.length}>
        <AskList asks={answered} rows={rows} />
      </Fold>
      <Fold label="已了结的" count={closed.length}>
        <More items={closed} first={20} row={(d) => <ClosedRow key={d.id} decision={d} />} />
      </Fold>
    </Block>
  );
}
