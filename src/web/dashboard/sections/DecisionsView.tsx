/** 待决定：全部等你定的排成一列，先后和概览一样；可以只看重点、有截止、没有建议的，或者一个项目的。去原页面处理。 */
import { useEffect, useRef, useState } from 'react';
import { askDeadlines, askKey, byAtDesc, decisionTitle, homeProject, projectKey, type Ask, type DashboardModel } from '../../../shared/dashboard/model';
import { entryWord, isOpenEntry, type DashboardEntry } from '../../../shared/dashboard/types';
import { useDashboard } from '../context';
import { Block, Links, Nothing, Time } from '../parts';
import { AskItem, ReportsLine } from './ask-rows';
import { findProject } from './lib';
import { Choices, Fold, More, NoMatch, Pick, ProjectName } from './rows';
import { useTaskRows, type TaskRows } from './task-rows';

/** 先列这么多件，点「再看」接着列这么多。 */
const PAGE = 20;

/** 地址里 kind 的几种写法；别的值按全部显示。没有建议只说待决定：方案的建议在它自己那一页，任务本来就不带建议。 */
const KINDS: readonly { value: string; label: string; is: (a: Ask, model: DashboardModel) => boolean }[] = [
  { value: 'focus', label: '本期重点', is: (a) => a.kind === 'decision' && a.entry.is_focus === true },
  { value: 'due', label: '有截止', is: (a, model) => askDeadlines(a, model.tasks).length > 0 },
  { value: 'no-advice', label: '没有建议', is: (a) => a.kind === 'decision' && !a.entry.recommendation },
];

function ClosedRow({ decision: d }: { decision: DashboardEntry }) {
  const { model } = useDashboard();
  return (
    <li className="ds-slot is-over" data-closed={d.id}>
      <p className="ds-slot-when">
        <span className="chip">{entryWord(d.state!)}</span>
      </p>
      <div className="ds-main">
        <p className="ds-title">{decisionTitle(d)}</p>
        {d.summary ? <p className="ds-text">{d.summary}</p> : null}
        <div className="ds-meta">
          <ProjectName id={homeProject(d, model)} />
          <Links links={[...d.evidence, ...d.links]} />
          <Time at={d.at} />
        </div>
      </div>
    </li>
  );
}

/** 一列等你定的，多的分几次列。接着列以后焦点落在新列出来的第一件上，用键盘的人不用从头再走一遍。 */
function AskPages({ asks, rows }: { asks: DashboardModel['asks']; rows: TaskRows }) {
  const [shown, setShown] = useState(PAGE);
  const list = useRef<HTMLUListElement>(null);
  const next = useRef<number | null>(null);
  useEffect(() => {
    if (next.current === null) return;
    const item = list.current?.children[next.current] as HTMLElement | undefined;
    next.current = null;
    item?.querySelector<HTMLElement>('a[href], button')?.focus({ preventScroll: true });
  }, [shown]);
  const rest = asks.length - shown;
  return (
    <>
      <ul className="ds-list" ref={list}>
        {asks.slice(0, shown).map(({ ask, project }) => (
          <AskItem key={askKey(ask)} ask={ask} project={project} rows={rows} />
        ))}
      </ul>
      {rest > 0 ? (
        <p className="ds-foot ds-quiet">
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              next.current = shown;
              setShown(shown + PAGE);
            }}
          >
            再看 {Math.min(PAGE, rest)} 件
          </button>
          一共 {asks.length} 件，列了 {shown} 件
        </p>
      ) : null}
    </>
  );
}

export function DecisionsView() {
  const { state, model, query, setQuery } = useDashboard();
  const rows = useTaskRows();
  const { project } = query;
  const kind = KINDS.find((k) => k.value === query.kind) ?? null;
  const inProject = (id: string | null) => project === null || projectKey(id) === project;
  const projects = model.projects.filter((p) => inProject(p.id));
  const mine = model.asks.filter((x) => inProject(x.project.id));
  const asks = kind ? mine.filter((x) => kind.is(x.ask, model)) : mine;
  const answered = projects.flatMap((p) => p.answered.map((ask) => ({ ask, project: p })));
  const closed = state.data.decisions.filter((d) => !isOpenEntry(d) && inProject(homeProject(d, model))).sort(byAtDesc);

  // view 一起写上，不然只剩 project 时会变成项目详情
  const set = (patch: { kind?: string | null; project?: string | null }) => setQuery({ view: 'decisions', ...patch });
  const counts = KINDS.map((k) => ({ value: k.value, label: k.label, count: mine.filter((x) => k.is(x.ask, model)).length }));
  // 正选着的项目这会儿没有等你定的了，也留在选项里
  const options = model.projects.filter((p) => p.asks.length > 0 || projectKey(p.id) === project).map((p) => ({ value: projectKey(p.id), label: p.name }));
  return (
    <Block title="等你定的事" count={model.totals.needsYou} sections={['decisions', 'tasks']} className="ds-view">
      <p className="ds-lead">这里只列出来，批阅在原来的页面做；在这里看过不算同意。</p>
      {model.asks.length > 0 || kind || project ? (
        <div className="ds-filter ds-ask-filter">
          <Choices
            label="筛选等你定的"
            value={kind?.value ?? null}
            options={[{ value: null, label: '全部', count: mine.length }, ...counts.filter((c) => c.count > 0 || c.value === kind?.value)]}
            onChange={(v) => set({ kind: v })}
          />
          <Pick label="按项目筛选" all="全部项目" value={project} options={options} onChange={(v) => set({ project: v })} />
        </div>
      ) : null}
      {asks.length > 0 ? (
        <AskPages key={`${kind?.value} ${project}`} asks={asks} rows={rows} />
      ) : kind || project ? (
        <NoMatch
          what="等你定的事"
          by={[kind && `只看${kind.label}的`, project && `项目是${findProject(model, project)?.name ?? project}`]}
          onClear={() => set({ kind: null, project: null })}
        />
      ) : (
        <Nothing>现在没有等你定的事。</Nothing>
      )}
      <ReportsLine reports={projects.flatMap((p) => p.reports)} />
      <Fold label="你已处理，等 Agent 更新" count={answered.length}>
        <ul className="ds-list">
          {answered.map(({ ask, project: p }) => (
            <AskItem key={askKey(ask)} ask={ask} project={p} rows={rows} />
          ))}
        </ul>
      </Fold>
      <Fold label="已了结的" count={closed.length}>
        <More items={closed} first={20} row={(d) => <ClosedRow key={d.id} decision={d} />} />
      </Fold>
    </Block>
  );
}
