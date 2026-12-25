/** 项目详情：现状、下一步、任务分解、待决定、承诺、动态和材料。 */
import { useState } from 'react';
import { Link } from 'react-router';
import { brokenSources, PROJECT_LEAD_LABEL, type ProjectLead, type ProjectModel } from '../../../shared/dashboard/model';
import type { DashboardSection } from '../../../shared/dashboard/types';
import { IconCaretRight } from '../../components/icons';
import { pageHref } from '../../pages/lib/space-view';
import { MarkLabel, type MarkKind } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { Block, Due, Nothing, Time, UnreadMark } from '../parts';
import { useEventFeed } from './feed';
import { askCount, NONE, pendingReports, projectKey, projectMaterials, sortCommitments, sortTasks, TASK_GROUPS, TASK_GROUP_LABEL, taskGroup } from './lib';
import { AskList, EventDays, FeedFoot, Fold, MaterialList, ReportsLine, TaskList, useTaskRows, type TaskRows } from './rows';
import { AgendaList, CommitmentList } from './ScheduleView';

const LEAD_MARK: Record<ProjectLead, MarkKind> = { needs_you: 'needs', blocked: 'conflict', active: 'halo', waiting: 'idle', quiet: 'hold' };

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
        <MarkLabel kind={LEAD_MARK[p.lead]} tone={p.lead === 'needs_you' ? 'pending' : undefined}>
          {PROJECT_LEAD_LABEL[p.lead]}
        </MarkLabel>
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
  const sorted = sortTasks(p.tasks, model.tasks);
  // 等你的任务上面「等你定的事」已经列了，这里只说有几件，不再列一遍
  const above = new Set(p.needsYou.map((t) => t.id));
  const groups = TASK_GROUPS.map((g) => ({ g, tasks: sorted.filter((t) => taskGroup(t, model.tasks) === g) }));
  if (p.tasks.length === 0) return <Nothing>还没有拆出任务。</Nothing>;
  return (
    <>
      {groups.map(({ g, tasks }) =>
        g === 'finished' ? (
          <Fold key={g} label="已完成、已取消" count={tasks.length} open={tasks.some((t) => t.id === query.task)}>
            <TaskList tasks={tasks} rows={rows} />
          </Fold>
        ) : tasks.length > 0 ? (
          <section key={g} className="ds-group" aria-label={TASK_GROUP_LABEL[g]}>
            <header className="ds-group-head">
              <h3>{TASK_GROUP_LABEL[g]}</h3>
              <span className="ds-quiet">
                {tasks.length} 件{tasks.some((t) => above.has(t.id)) ? '，在上面「等你定的事」里' : ''}
              </span>
            </header>
            {tasks.every((t) => above.has(t.id)) ? null : <TaskList tasks={tasks.filter((t) => !above.has(t.id))} rows={rows} />}
          </section>
        ) : null,
      )}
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
  const key = query.project ?? NONE;
  const p = model.projects.find((x) => projectKey(x.id) === key);
  if (!p) {
    return (
      <Block title="项目" sections={['projects']} className="ds-view">
        <Nothing>
          {key === NONE ? '现在没有独立事项。' : '没有找到这个项目，可能已经从清单里去掉了。'}
          <Link to={href({ view: 'overview' })}>回到概览</Link>
        </Nothing>
      </Block>
    );
  }
  const materials = projectMaterials(p, state.data, model, state.refs);
  const reports = pendingReports(p);
  // 没有内容的块不占地方；来源取不到时留着，说明在标题下面
  const show = (n: number, s: DashboardSection) => n > 0 || brokenSources(state.data, s).length > 0;
  return (
    <div className="ds-view ds-pd">
      <Head p={p} />
      <div className="ds-split">
        <div className="ds-stack">
          <Block title="等你定的事" count={askCount(p)} sections={['decisions']}>
            {askCount(p) > 0 ? <AskList project={p} rows={rows} /> : <Nothing>没有等你定的事。</Nothing>}
            <ReportsLine reports={reports} />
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
