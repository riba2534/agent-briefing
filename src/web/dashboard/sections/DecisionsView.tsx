/** 待决定：按项目合并，写明建议和影响，去原页面处理。 */
import { Link } from 'react-router';
import { entryWord, isOpenEntry } from '../../../shared/dashboard/types';
import { useDashboard } from '../context';
import { Block, Links, Nothing, Time } from '../parts';
import { askCount, ownerProject, pendingReports, projectKey } from './lib';
import { AskList, Fold, More, ProjectName, ReportsLine, useTaskRows } from './rows';

export function DecisionsView() {
  const { state, model, href } = useDashboard();
  const rows = useTaskRows();
  const asking = model.projects.filter((p) => askCount(p) > 0);
  // 没有别的事要定的项目，它们的汇报合起来在最后写一句
  const otherReports = model.projects.filter((p) => askCount(p) === 0).flatMap(pendingReports);
  const closed = state.data.decisions.filter((d) => !isOpenEntry(d)).sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? 1 : -1));

  return (
    <Block title="等你定的事" count={model.totals.needsYou} sections={['decisions', 'tasks']} className="ds-view">
      <p className="ds-lead">这里只列出来，批阅在原来的页面做；在这里看过不算同意。</p>
      {asking.length === 0 ? <Nothing>现在没有等你定的事。</Nothing> : null}
      {asking.map((p) => (
        <section key={projectKey(p.id)} className="ds-group" aria-label={p.name}>
          <header className="ds-group-head">
            <h3>
              <Link to={href({ project: projectKey(p.id) })}>{p.name}</Link>
            </h3>
            <span className="ds-quiet">{askCount(p)} 件</span>
          </header>
          <AskList project={p} rows={rows} />
          <ReportsLine reports={pendingReports(p)} />
        </section>
      ))}
      <ReportsLine reports={otherReports} />
      <Fold label="已了结的" count={closed.length}>
        <More items={closed} first={20}>
          {(shown) => (
            <ul className="ds-list">
              {shown.map((d) => (
                <li key={d.id} className="ds-slot is-over" data-closed={d.id}>
                  <p className="ds-slot-when">
                    <span className="chip">{entryWord(d.state!)}</span>
                  </p>
                  <div className="ds-main">
                    <p className="ds-title">{d.title}</p>
                    {d.summary ? <p className="ds-text">{d.summary}</p> : null}
                    <div className="ds-meta">
                      <ProjectName id={ownerProject(d, model)} />
                      <Links links={[...d.evidence, ...d.links]} />
                      <Time at={d.at} />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </More>
      </Fold>
    </Block>
  );
}
