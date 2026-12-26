/** 项目详情：现状、下一步、任务分解、待决定、效果验证、承诺、动态和材料，以及别的项目里和它有关的。 */
import { useState } from 'react';
import { Link } from 'react-router';
import { askDeadlines, brokenSources, deadlinesOf, NO_PROJECT, projectKey, taskGroup, type Ask, type ProjectModel } from '../../../shared/dashboard/model';
import type { DashboardSection, DashboardTask } from '../../../shared/dashboard/types';
import { IconCaretRight } from '../../components/icons';
import { pageHref } from '../../pages/lib/space-view';
import { MarkLabel } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { askTitle } from '../overview/ask';
import { Block, Due, LeadMark, Nothing, Time, UnreadMark } from '../parts';
import { useEventFeed } from './feed';
import { BREAKDOWN, entriesHave, entrySize, findProject, homeProject, nestTasks, projectMaterials, sortCommitments, sortTasks, sortVerifications, splitEntries } from './lib';
import { AskList, ReportsLine } from './ask-rows';
import { EventDays, FeedFoot, Fold, MaterialList, ProjectName } from './rows';
import { AgendaList, CommitmentList } from './ScheduleView';
import { DeadlineMarks, PartOf, TaskMark } from './task-mark';
import { TaskEntries, useTaskRows, type TaskRows } from './task-rows';
import { VerificationList } from './verify-rows';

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

/** 任务分解：分成几份的整件列在最前，其余按在做、等你、受阻和在等、还没开始；做完的收起。 */
function Breakdown({ p, rows }: { p: ProjectModel; rows: TaskRows }) {
  const { model, query } = useDashboard();
  // 等你的任务上面「等你定的事」已经列了，这里只说有几件，不再列一遍
  const above = new Set(p.asks.flatMap((a) => (a.kind === 'task' ? [a.id] : [])));
  if (p.tasks.length === 0) return <Nothing>还没有拆出任务。</Nothing>;
  const { live, closed } = splitEntries(nestTasks(sortTasks(p.tasks, model.tasks), model, true), model.headings);
  const families = live.filter((e) => e.parts.length > 0);
  const single = live.filter((e) => e.parts.length === 0);
  const within = families.flatMap((e) => e.parts);
  return (
    <>
      {families.length > 0 ? (
        <section className="ds-group" aria-label="分几份交付的">
          <header className="ds-group-head">
            <h3>分几份交付的</h3>
            <span className="ds-quiet">
              {families.length} 件事，共 {families.reduce((n, e) => n + e.parts.length + e.finished.length, 0)} 份
            </span>
          </header>
          <TaskEntries entries={families} rows={rows} above={above} />
        </section>
      ) : null}
      {BREAKDOWN.map(({ label, groups }) => {
        const inGroup = (t: DashboardTask) => groups.includes(taskGroup(t, model.tasks));
        const entries = single.filter((e) => inGroup(e.task));
        const listed = entries.filter((e) => !above.has(e.task.id));
        const more = within.filter(inGroup).length;
        return entries.length > 0 ? (
          <section key={label} className="ds-group" aria-label={label}>
            <header className="ds-group-head">
              <h3>{label}</h3>
              <span className="ds-quiet">
                {entries.length} 件{listed.length < entries.length ? '，在上面「等你定的事」里' : ''}
                {more > 0 ? `，另有 ${more} 份在「分几份交付的」里` : ''}
              </span>
            </header>
            {listed.length > 0 ? <TaskEntries entries={listed} rows={rows} /> : null}
          </section>
        ) : null;
      })}
      <Fold label="已完成、已取消" count={entrySize(closed)} open={entriesHave(closed, query.task)}>
        <TaskEntries entries={closed} rows={rows} />
      </Fold>
    </>
  );
}

/** 归在别的项目、写明和这个项目有关的：等你定的在前。同一件任务只列一次。 */
function Related({ p }: { p: ProjectModel }) {
  const { model, href } = useDashboard();
  const { asks, tasks } = p.related;
  const homeOf = (a: Ask) => model.asks.find((x) => x.ask.kind === a.kind && x.ask.id === a.id)?.project.id ?? null;
  return (
    <ul className="ds-list">
      {asks.map((a) => {
        const home = homeOf(a);
        return (
          <li key={`${a.kind}:${a.id}`} className="ds-ref" data-related={a.id}>
            <MarkLabel kind="needs" tone="pending">
              等你定
            </MarkLabel>
            <span className="ds-ref-main">
              <Link to={a.kind === 'task' ? href({ view: 'tasks', task: a.id }) : href({ view: 'decisions', project: projectKey(home) })}>{askTitle(a)}</Link>
              <DeadlineMarks deadlines={askDeadlines(a, model.tasks)} />
            </span>
            <ProjectName id={home} />
          </li>
        );
      })}
      {tasks
        .filter((t) => !asks.some((a) => a.kind === 'task' && a.id === t.id))
        .map((t) => (
          <li key={`task:${t.id}`} className="ds-ref" data-related={t.id}>
            <TaskMark task={t} />
            <span className="ds-ref-main">
              <Link to={href({ view: 'tasks', task: t.id })}>{t.title}</Link>
              <PartOf task={t} className="ds-part-of" />
              <DeadlineMarks deadlines={deadlinesOf(t)} />
            </span>
            <ProjectName id={homeProject(t, model)} />
          </li>
        ))}
    </ul>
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
          <Block title="任务" count={p.tasks.filter((t) => !model.headings.has(t.id)).length} sections={['tasks']}>
            <Breakdown p={p} rows={rows} />
          </Block>
          {show(p.verifications.length, 'verifications') ? (
            <Block title="效果验证" count={sortVerifications(p.verifications).open.length} sections={['verifications']}>
              <VerificationList list={p.verifications} showProject={false} />
            </Block>
          ) : null}
          {p.related.tasks.length + p.related.asks.length > 0 ? (
            <Block title="在别的项目里、和这个项目有关">
              <p className="ds-lead">算在它们自己的项目里，不计入这个项目的件数。</p>
              <Related p={p} />
            </Block>
          ) : null}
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
