/** 概览里的项目：现在怎样、下一步、谁在做什么、卡在哪；没动作的压成一行。 */
import { useState } from 'react';
import { Link } from 'react-router';
import { askDeadlines, blockedText, deadlinesOf, taskGroup, waitingText, type Ask, type ProjectLead, type ProjectModel } from '../../../shared/dashboard/model';
import { TASK_STATE_LABEL, type DashboardTask } from '../../../shared/dashboard/types';
import { IconCaretDown, IconCaretRight } from '../../components/icons';
import { MarkLabel } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { Block, DeadlineMark, Due, LeadMark, Nothing, Time, UnreadMark } from '../parts';
import { PartOf, TaskMark } from '../sections/task-mark';
import { askHref, askTitle, projectHref } from './ask';

/** 一个项目里最多列几行（等你定的 + 任务）。 */
const ROWS_SHOWN = 4;
/** 单栏时先列这么多个项目，其余点一下再列，不把变化挤到太下面。 */
const PROJECTS_NARROW = 5;

const LEAD_ORDER: readonly ProjectLead[] = ['needs_you', 'blocked', 'active', 'waiting', 'delivered', 'quiet'];

export function Projects() {
  const { model } = useDashboard();
  const [all, setAll] = useState(false);
  // 单栏时点开过的项目：刷新后排到后面去了也照样列着
  const [opened, setOpened] = useState<Readonly<Record<string, boolean>>>({});
  const projects = model.projects.filter((p) => p.id !== null);
  const loose = model.projects.find((p) => p.id === null);
  // 有动作的在前（等你 › 受阻 › 在做 › 在等 › 已交付），同一档照快照的顺序；没动作的每个一行
  const busy = projects.filter((p) => p.lead !== 'quiet').sort((a, b) => LEAD_ORDER.indexOf(a.lead) - LEAD_ORDER.indexOf(b.lead));
  const quiet = projects.filter((p) => p.lead === 'quiet');
  const isExtra = (p: ProjectModel, i: number) => i >= PROJECTS_NARROW && !Object.hasOwn(opened, p.id!);
  const more = [...busy, ...quiet].filter(isExtra).length;
  const looseCount = loose ? rowsOf(loose).flat().length : 0;
  return (
    <div className="db-main">
      <Block title="项目" count={projects.length > 0 ? projects.length : undefined} sections={['projects', 'tasks']} className={`db-projects${all ? ' is-all' : ''}`}>
        {projects.length === 0 ? <Nothing>还没有项目。</Nothing> : null}
        {busy.length > 0 ? (
          <div className="db-cards">
            {busy.map((p, i) => (
              <ProjectCard key={p.id} project={p} extra={isExtra(p, i)} open={opened[p.id!] === true} onToggle={() => setOpened((was) => ({ ...was, [p.id!]: was[p.id!] !== true }))} />
            ))}
          </div>
        ) : null}
        {quiet.length > 0 ? (
          <div className={`db-quiet paper${extraClass(quiet.every((p, i) => isExtra(p, busy.length + i)))}`}>
            <h3>暂无动作</h3>
            <ul>
              {quiet.map((p, i) => (
                <QuietRow key={p.id} project={p} extra={isExtra(p, busy.length + i)} />
              ))}
            </ul>
          </div>
        ) : null}
        {more > 0 ? (
          <button type="button" className="btn sm db-more-projects" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? '收起' : `还有 ${more} 个项目`}
          </button>
        ) : null}
      </Block>
      {loose && looseCount > 0 ? (
        <Block title="独立事项" count={looseCount} className="db-projects">
          <article className="db-project paper">
            <ProjectWork project={loose} />
          </article>
        </Block>
      ) : null}
    </div>
  );
}

/** extra：单栏时先不列的，点「还有 N 个项目」才出来。 */
const extraClass = (extra: boolean) => (extra ? ' is-extra' : '');

/** 单栏时收成名字、阶段、状态和一句现状（is-brief），点一下展开其余的；宽屏一直是全的。 */
function ProjectCard({ project: p, extra, open, onToggle }: { project: ProjectModel; extra: boolean; open: boolean; onToggle: () => void }) {
  const { href } = useDashboard();
  const project = p.project!;
  const last = p.events[0];
  return (
    <article className={`db-project paper${open ? ' is-open' : ''}${extraClass(extra)}`} data-lead={p.lead}>
      <header className="db-project-head">
        <h3>
          <Link to={projectHref(href, p.id)}>{p.name}</Link>
        </h3>
        {project.stage ? <span className="chip">{project.stage}</span> : null}
        <Due at={project.due_at} />
        <UnreadMark section="projects" id={project.id} />
        <LeadMark lead={p.lead} />
      </header>
      <button type="button" className="db-project-toggle" aria-expanded={open} aria-label={`下一步和手上的事：${p.name}`} onClick={onToggle}>
        <IconCaretDown />
      </button>
      <div className="db-project-now">
        {project.summary ? <p className="db-project-sum is-brief">{project.summary}</p> : null}
        {project.next ? (
          <p className={`db-project-next${project.summary ? '' : ' is-brief'}`}>
            <span className="db-k">下一步</span>
            {project.next}
          </p>
        ) : null}
        {last ? (
          <p className={`db-project-last${project.summary || project.next ? '' : ' is-brief'}`}>
            <Time at={last.at} /> {last.title}
          </p>
        ) : null}
      </div>
      <ProjectWork project={p} />
    </article>
  );
}

/** 等你定的和手上的任务，最多列 ROWS_SHOWN 行；下面一行小字是没列出来的各有几件。 */
function ProjectWork({ project: p }: { project: ProjectModel }) {
  const { href } = useDashboard();
  const { shown, hidden } = pickRows(rowsOf(p));
  const { todo, paused, delivered, closed } = p.groups;
  const rest = [
    [todo.length, '还没开始'],
    [paused.length, TASK_STATE_LABEL.paused],
    [delivered.length, TASK_STATE_LABEL.delivered],
    [closed.filter((t) => t.state === 'done').length, TASK_STATE_LABEL.done],
  ].flatMap(([n, word]) => (n ? [`${word} ${n} 件`] : []));
  return (
    <div className="db-project-work">
      <ul>{shown.map((r) => ('ask' in r ? <AskedRow key={`${r.ask.kind}:${r.ask.id}`} ask={r.ask} /> : <WorkRow key={r.task.id} task={r.task} />))}</ul>
      {hidden > 0 || rest.length > 0 ? (
        <p className="db-rest">
          {hidden > 0 ? (
            <Link className="db-go" to={projectHref(href, p.id)}>
              还有 {hidden} 件
              <IconCaretRight />
            </Link>
          ) : null}
          {rest.length > 0 ? <span>{rest.join(' · ')}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

/** 项目里等你定的事只写标题，详细的在最上面。 */
function AskedRow({ ask }: { ask: Ask }) {
  const { model, href } = useDashboard();
  const to = askHref(ask, href);
  return (
    <li className="db-work is-needs">
      <MarkLabel kind="needs" tone="pending">
        等你定
      </MarkLabel>
      <p className="db-work-title">{to ? <Link to={to}>{askTitle(ask)}</Link> : askTitle(ask)}</p>
      <span className="db-work-meta">
        {askDeadlines(ask, model.tasks)
          .slice(0, 1)
          .map((d) => (
            <DeadlineMark key={d.kind} deadline={d} />
          ))}
      </span>
    </li>
  );
}

type Row = { task: DashboardTask } | { ask: Ask };

/** 一个项目手上的事，分四类排好：等你定的（待决定、方案，再是等你的任务）› 受阻的 › 在做的 › 在等的，每件只出现一次。 */
function rowsOf(p: ProjectModel): Row[][] {
  const { blocked, active, waiting } = p.groups;
  const mine = p.asks.flatMap((a) => (a.kind === 'task' ? [a.task] : []));
  const asked: Row[] = p.asks.filter((a) => a.kind !== 'task').map((ask) => ({ ask }));
  return [[...asked, ...mine.map((task) => ({ task }))], ...[blocked, active, waiting].map((list) => list.map((task) => ({ task })))];
}

/** 最多列 ROWS_SHOWN 行：每一类先各占一行，剩下的按先后补满。等你定的再多，也看得到在做什么、卡在哪。 */
function pickRows(kinds: Row[][]): { shown: Row[]; hidden: number } {
  const take = kinds.map((k) => Math.min(1, k.length));
  let left = ROWS_SHOWN - take.reduce((n, x) => n + x, 0);
  kinds.forEach((k, i) => {
    const add = Math.min(left, k.length - take[i]!);
    take[i]! += add;
    left -= add;
  });
  const shown = kinds.flatMap((k, i) => k.slice(0, take[i]));
  return { shown, hidden: kinds.flat().length - shown.length };
}

function WorkRow({ task }: { task: DashboardTask }) {
  const { model, href } = useDashboard();
  const group = taskGroup(task, model.tasks);
  // 卡在哪、等什么；没卡着的只有返工时说一句现状
  const why = group === 'blocked' ? blockedText(task, model.tasks) : group === 'waiting' ? waitingText(task) : task.state === 'rework' ? task.summary : null;
  return (
    <li className={`db-work${group === 'needs_you' ? ' is-needs' : ''}`}>
      {group === 'blocked' ? <MarkLabel kind="conflict">受阻</MarkLabel> : <TaskMark task={task} />}
      <div className="db-work-title">
        <Link to={href({ view: 'tasks', task: task.id })}>{task.title}</Link>
        <UnreadMark section="tasks" id={task.id} />
        <PartOf task={task} className="db-work-of" />
        {why ? <p className="db-work-why">{why}</p> : null}
      </div>
      <span className="db-work-meta">
        {deadlinesOf(task)
          .slice(0, 1)
          .map((d) => (
            <DeadlineMark key={d.kind} deadline={d} />
          ))}
        {task.owner ? <span className="db-owner">{task.owner}</span> : null}
      </span>
    </li>
  );
}

/** 没动作的项目压成一行：名字、阶段、现在怎样、最近一次更新。 */
function QuietRow({ project: p, extra }: { project: ProjectModel; extra: boolean }) {
  const { href } = useDashboard();
  const { todo, paused } = p.groups;
  const rest = [p.answered.length > 0 ? '你已处理，等 Agent 更新' : null, todo.length > 0 ? `${todo.length} 件还没开始` : null, paused.length > 0 ? `${paused.length} 件已暂停` : null].filter(Boolean).join('，');
  return (
    <li className={extra ? 'is-extra' : undefined}>
      <Link to={projectHref(href, p.id)}>{p.name}</Link>
      {p.project?.stage ? <span className="chip">{p.project.stage}</span> : null}
      <span className="db-quiet-sum">{p.project?.summary ?? (rest || '没有要做的事')}</span>
      <UnreadMark section="projects" id={p.id!} />
      <Time at={p.lastAt} />
    </li>
  );
}
