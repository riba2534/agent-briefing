/** 项目详情：现状、下一步、任务分解、待决定、承诺、动态和材料。 */
import { useState } from 'react';
import { Link } from 'react-router';
import { brokenSources, NO_PROJECT, type ProjectModel } from '../../../shared/dashboard/model';
import type { DashboardSection } from '../../../shared/dashboard/types';
import { IconCaretRight } from '../../components/icons';
import { pageHref } from '../../pages/lib/space-view';
import { useDashboard } from '../context';
import { Block, Due, LeadMark, Nothing, Time, UnreadMark } from '../parts';
import { useEventFeed } from './feed';
import { BREAKDOWN, findProject, projectMaterials, sortCommitments, sortTasks } from './lib';
import { AskList, ReportsLine } from './ask-rows';
import { EventDays, FeedFoot, Fold, MaterialList } from './rows';
import { AgendaList, CommitmentList } from './ScheduleView';
import { TaskList, useTaskRows, type TaskRows } from './task-rows';

/** 动态先列最近几条。 */
const EVENTS_FIRST = 8;
const EVENTS_STEP = 20;

function Head({ p }: { p: ProjectModel }) {
  const { href } = useDashboard();
  const it = p.project;
  return (
    <header className="ds-pd-head plate-soft">
      <Link className="ds-back" to={href({ view: 'overview' })}>
        <IconCaretRight />
        概览
      </Link>
      <div className="ds-pd-name">
        <h2>{p.name}</h2>
        {it ? <UnreadMark section="projects" id={it.id} /> : null}
      </div>
      <div className="ds-meta">
        <LeadMark lead={p.lead} />
        {it?.stage ? <span>阶段：{it.stage}</span> : null}
        {it?.owner ? <span>负责：{it.owner}</span> : null}
        <Due at={it?.due_at ?? null} />
        {p.lastAt ? (
          <span>
            <Time at={p.lastAt} />
            更新
          </span>
        ) : null}
        {p.page ? <Link to={pageHref(p.page.id)}>打开事项页</Link> : null}
      </div>
      {it ? (
        <div className="ds-now">
          <section aria-label="现状">
            <h3>现状</h3>
            <p>{it.summary ?? <span className="ds-quiet">没写</span>}</p>
          </section>
          <section aria-label="下一步">
            <h3>下一步</h3>
            <p>{it.next ?? <span className="ds-quiet">没写</span>}</p>
          </section>
        </div>
      ) : (
        <p className="ds-lead">不属于任何项目的事都在这里。</p>
      )}
    </header>
  );
}

/** 任务分解：在做、等你、受阻和等外部、还没开始；做完的收起。 */
function Breakdown({ p, rows }: { p: ProjectModel; rows: TaskRows }) {
  const { model, query } = useDashboard();
  // 等你的任务上面「等你定的事」已经列了，这里只说有几件，不再列一遍
  const above = new Set(p.asks.flatMap((a) => (a.kind === 'task' ? [a.id] : [])));
  const { closed } = p.groups;
  if (p.tasks.length === 0) return <Nothing>还没有拆出任务。</Nothing>;
  return (
    <>
      {BREAKDOWN.map(({ label, groups }) => {
        const tasks = sortTasks(groups.flatMap((g) => p.groups[g]), model.tasks);
        const listed = tasks.filter((t) => !above.has(t.id));
        return tasks.length > 0 ? (
          <section key={label} className="ds-group" aria-label={label}>
            <header className="ds-group-head">
              <h3>{label}</h3>
              <span className="ds-quiet">
                {tasks.length} 件{listed.length < tasks.length ? '，在上面「等你定的事」里' : ''}
              </span>
            </header>
            {listed.length > 0 ? <TaskList tasks={listed} rows={rows} /> : null}
          </section>
        ) : null;
      })}
      <Fold label="已完成、已取消" count={closed.length} open={closed.some((t) => t.id === query.task)}>
        <TaskList tasks={sortTasks(closed, model.tasks)} rows={rows} />
      </Fold>
    </>
  );
}

/** 这个项目的动态：先列最近几条，再点从接口翻更早的。 */
function Events({ project }: { project: string }) {
  const feed = useEventFeed({ project, kind: null, q: '' });
  const [shown, setShown] = useState(EVENTS_FIRST);
  const rest = feed.events.length - shown;
  if (feed.events.length === 0 && feed.complete) return <Nothing>还没有动态。</Nothing>;
  return (
    <>
      <EventDays events={feed.events.slice(0, shown)} refs={feed.refs} showProject={false} />
      {rest > 0 ? (
        <button type="button" className="btn sm ds-more" onClick={() => setShown(shown + EVENTS_STEP)}>
          看更早的
        </button>
      ) : (
        <FeedFoot
          feed={{
            ...feed,
            loadMore: () => {
              setShown(shown + EVENTS_STEP);
              feed.loadMore();
            },
          }}
        />
      )}
    </>
  );
}

export function ProjectDetail() {
  const { state, model, query, href } = useDashboard();
  const rows = useTaskRows();
  const key = query.project ?? NO_PROJECT;
  const p = findProject(model, key);
  if (!p) {
    return (
      <Block title="项目" sections={['projects']} className="ds-view">
        <Nothing>
          {key === NO_PROJECT ? '现在没有独立事项。' : '没有找到这个项目，可能已经从清单里去掉了。'}
          <Link to={href({ view: 'overview' })}>回到概览</Link>
        </Nothing>
      </Block>
    );
  }
  const materials = projectMaterials(p, state.data, model, state.refs);
  // 没有内容的块不占地方；来源取不到时留着，说明在标题下面
  const show = (n: number, s: DashboardSection) => n > 0 || brokenSources(state.data, s).length > 0;
  return (
    <div className="ds-view ds-pd">
      <Head p={p} />
      <div className="ds-split">
        <div className="ds-stack">
          <Block title="等你定的事" count={p.asks.length} sections={['decisions']}>
            {p.asks.length > 0 ? <AskList asks={p.asks} rows={rows} /> : <Nothing>没有等你定的事。</Nothing>}
            <ReportsLine reports={p.reports} />
            <Fold label="你已处理，等 Agent 更新" count={p.answered.length}>
              <AskList asks={p.answered} rows={rows} />
            </Fold>
          </Block>
          <Block title="任务" count={p.tasks.length} sections={['tasks']}>
            <Breakdown p={p} rows={rows} />
          </Block>
          {show(p.commitments.length, 'commitments') ? (
            <Block title="本人承诺" count={sortCommitments(p.commitments).open.length} sections={['commitments']}>
              <CommitmentList list={p.commitments} showProject={false} />
            </Block>
          ) : null}
          {show(p.agenda.length, 'agenda') ? (
            <Block title="日程" sections={['agenda']}>
              {p.agenda.length > 0 ? <AgendaList list={p.agenda} showProject={false} /> : <Nothing>没有相关日程。</Nothing>}
            </Block>
          ) : null}
        </div>
        <div className="ds-stack">
          <Block title="动态" sections={['events']} action={<Link className="ds-all" to={href({ view: 'timeline', project: key })}>筛选和搜索</Link>}>
            <Events key={key} project={key} />
          </Block>
          {materials.length > 0 ? (
            <Block title="资料" count={materials.length}>
              <MaterialList materials={materials} />
            </Block>
          ) : null}
        </div>
      </div>
    </div>
  );
}
