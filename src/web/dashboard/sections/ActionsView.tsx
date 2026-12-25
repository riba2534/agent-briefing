/** 自动代办：按类型列出对象、依据和证据。 */
import { entryWord, isOpenEntry, type DashboardEntry } from '../../../shared/dashboard/types';
import { useDashboard } from '../context';
import { Block, Links, Nothing, Time, UnreadMark } from '../parts';
import { groupActions, ownerProject } from './lib';
import { Choices, Fact, More, NoMatch, ProjectName } from './rows';

function ActionRow({ action: a }: { action: DashboardEntry }) {
  const { model } = useDashboard();
  const project = ownerProject(a, model);
  return (
    <li className="ds-action" data-action={a.id}>
      <div className="ds-main">
        <p className="ds-title">
          {a.title}
          {a.state && (isOpenEntry(a) || entryWord(a.state) !== '已完成') ? <span className="chip">{entryWord(a.state)}</span> : null}
          <UnreadMark section="actions" id={a.id} />
        </p>
        {a.summary ? <p className="ds-text">{a.summary}</p> : null}
        <div className="ds-meta">
          <Time at={a.at} />
          {project === null ? null : <ProjectName id={project} />}
          {a.actor ? <span>{a.actor}</span> : null}
        </div>
      </div>
      <dl className="ds-facts">
        <Fact label="对象">{a.object}</Fact>
        <Fact label="依据">{a.authority ?? <span className="ds-late">没写依据</span>}</Fact>
        {a.evidence.length + a.links.length > 0 ? (
          <Fact label="证据">
            <Links links={[...a.evidence, ...a.links]} />
          </Fact>
        ) : null}
      </dl>
    </li>
  );
}

export function ActionsView() {
  const { state, query, setQuery } = useDashboard();
  const { actions } = state.data;
  const groups = groupActions(actions);
  const shown = query.kind ? groups.filter((g) => g.kind === query.kind) : groups;
  const set = (kind: string | null) => setQuery({ view: 'actions', kind });
  const options = [{ value: null, label: '全部', count: actions.length }, ...groups.map((g) => ({ value: g.kind, label: g.kind, count: g.items.length }))];
  const noAuthority = actions.filter((a) => a.authority === null).length;

  if (actions.length === 0) {
    return (
      <Block title="自动代办" sections={['actions']} className="ds-view">
        <Nothing>Agent 还没有替你做过什么。</Nothing>
      </Block>
    );
  }
  return (
    <Block title="自动代办" count={actions.length} sections={['actions']} className="ds-view">
      <p className="ds-lead">
        Agent 没有逐件问你、自己办了的事，每件都该写明依据。{noAuthority > 0 ? `其中 ${noAuthority} 件没写。` : null}
      </p>
      {groups.length > 1 || query.kind ? (
        <div className="ds-filter">
          <Choices label="按类型筛选" value={query.kind} options={options} onChange={set} />
        </div>
      ) : null}
      {shown.length === 0 ? <NoMatch what="自动代办" by={[`类型是${query.kind}`]} onClear={() => set(null)} /> : null}
      {shown.map((g) => (
        <section key={g.kind} className="ds-group" aria-label={g.kind}>
          <header className="ds-group-head">
            <h3>{g.kind}</h3>
            <span className="ds-quiet">{g.items.length} 件</span>
          </header>
          <More items={g.items} first={20}>
            {(items) => (
              <ul className="ds-list">
                {items.map((a) => (
                  <ActionRow key={a.id} action={a} />
                ))}
              </ul>
            )}
          </More>
        </section>
      ))}
    </Block>
  );
}
