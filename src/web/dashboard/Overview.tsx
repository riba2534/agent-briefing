/**
 * 概览：十秒内看懂现在怎样。从上到下是「几件等你定、几件在做、几件受阻」一句话和等你定的事 ›
 * 每个项目现在怎样、下一步、谁在做什么、卡在哪（没动作的压成一行）› 独立事项；宽屏右边一栏是最近的变化。
 * 说法都来自快照，不算百分比；等你定的事只给去原页面的链接，这里没有批准按钮。
 */
import { Fragment } from 'react';
import { Link } from 'react-router';
import { blockedText, brokenSources, ownerProject, projectKey, taskGroup, waitingText, type Ask, type ProjectLead, type ProjectModel } from '../../shared/dashboard/model';
import { TASK_STATE_LABEL, type DashboardTask } from '../../shared/dashboard/types';
import { IconCaretRight, IconDashboard, IconSparkle } from '../components/icons';
import { EmptyState } from '../components/EmptyState';
import { ApprovalChips } from '../live/project';
import { pageHref } from '../pages/lib/space-view';
import { MarkLabel, StatusMark } from '../ui/StatusChip';
import { eventChange, foldChanges, type Change } from './changes';
import { useDashboard, type DashboardContextValue } from './context';
import { Block, Due, LeadMark, Nothing, TaskStateMark, Time, UnreadMark } from './parts';
import '../styles/board.css';
import '../styles/dashboard.css';

/** 「最近的变化」这一块的 id：点新变化提示时滚到这里。 */
export const CHANGES_ID = 'changes';

const NEEDS_SHOWN = 5;
/** 一个项目里最多列几行（等你定的 + 任务）。 */
const ROWS_SHOWN = 4;
const CHANGES_SHOWN = 8;
/** 变化排在项目前面的窄屏上只列这么多条，不把项目挤下去（dashboard.css 按同一个数收起）。 */
const CHANGES_NARROW = 3;

export function Overview() {
  const { state } = useDashboard();
  if (state.revision === 0) {
    return (
      <EmptyState compact icon={<IconDashboard />} title="还没有快照">
        Agent 发来第一份快照后，项目、任务和等你定的事会出现在这里。
      </EmptyState>
    );
  }
  return (
    <div className="db-overview">
      <Lead />
      <Changes />
      <Projects />
    </div>
  );
}

/* ---------------- 一句话和等你定的事 ---------------- */

/** 几件等你定、几件在做、几件受阻。为 0 的不强调：前两样说一句「没有」，后两样不提。 */
function Lead() {
  const { state, model, href } = useDashboard();
  const { needsYou, active, blocked, waiting } = model.totals;
  // 快到期的在前，没写截止的照快照的顺序
  const needs = model.projects.flatMap((p) => p.asks.map((ask) => ({ ask, project: p }))).sort((a, b) => (askDue(a.ask) ?? '9999').localeCompare(askDue(b.ask) ?? '9999'));
  const unsure = brokenSources(state.data, 'decisions').length > 0 || state.fallback.decisions !== undefined;
  const say = (n: number, text: string, view: 'decisions' | 'tasks' | 'schedule') => (
    <Link to={href({ view })} className="db-say">
      <b>{n}</b> 件{text}
    </Link>
  );
  const parts = [
    needsYou > 0 ? (
      <span className="db-say-needs">
        <StatusMark kind="needs" />
        {say(needsYou, '等你定', 'decisions')}
      </span>
    ) : (
      <span className="db-say-none">没有等你定的事</span>
    ),
    active > 0 ? say(active, '在做', 'tasks') : <span className="db-say-none">没有正在做的</span>,
    blocked > 0 ? say(blocked, '受阻', 'tasks') : null,
    waiting > 0 ? say(waiting, '等外部', 'schedule') : null,
  ].filter((x) => x !== null);
  return (
    <section className="db-lead plate-soft" aria-label="现在怎样">
      <p className="db-says">
        {parts.map((x, i) => (
          <Fragment key={i}>
            {i > 0 ? <span className="db-say-sep">，</span> : null}
            {x}
          </Fragment>
        ))}
      </p>
      {needs.length > 0 || unsure ? (
        <Block title="等你定的事" sections={['decisions']} className="db-needs">
          {needs.length > 0 ? (
            <ul className="paper">
              {needs.slice(0, NEEDS_SHOWN).map(({ ask, project }) => (
                <NeedRow key={`${ask.kind}:${ask.id}`} ask={ask} project={project} />
              ))}
              {needs.length > NEEDS_SHOWN ? (
                <li className="db-more">
                  <Link to={href({ view: 'decisions' })}>还有 {needs.length - NEEDS_SHOWN} 件等你定，看全部</Link>
                </li>
              ) : null}
            </ul>
          ) : (
            <Nothing>目前没有看到等你定的事。</Nothing>
          )}
        </Block>
      ) : null}
    </section>
  );
}

function askDue(a: Ask): string | null {
  return a.kind === 'decision' ? a.entry.due_at : a.kind === 'task' ? a.task.due_at : null;
}

function askTitle(a: Ask): string {
  return a.kind === 'decision' ? a.entry.title : a.kind === 'task' ? a.task.title : a.plan.title;
}

const projectHref = (href: DashboardContextValue['href'], id: string | null) => href({ project: projectKey(id) });

/** 这件事去哪里处理：批阅页；没有页面的任务去看任务；都没有为 null。 */
function askHref(a: Ask, href: DashboardContextValue['href']): string | null {
  if (a.target) return pageHref(a.target.id);
  return a.kind === 'task' ? href({ view: 'tasks', task: a.id }) : null;
}

/** 等你定的一件事：待决定、等你的任务、还没批的方案三种来源，样子一样。 */
function NeedRow({ ask, project }: { ask: Ask; project: ProjectModel }) {
  const { href } = useDashboard();
  const to = askHref(ask, href);
  const entry = ask.kind === 'decision' ? ask.entry : null;
  const summary = entry ? entry.summary : ask.kind === 'task' ? (ask.task.summary ?? ask.task.next) : null;
  return (
    <li className="db-need">
      <div>
        <p className="db-need-from">
          <Link to={projectHref(href, project.id)}>{project.name}</Link>
          <Due at={askDue(ask)} />
          {ask.kind === 'plan' ? null : <UnreadMark section={ask.kind === 'decision' ? 'decisions' : 'tasks'} id={ask.id} />}
        </p>
        <h3>{askTitle(ask)}</h3>
        {summary ? <p className="db-need-sum">{summary}</p> : null}
      </div>
      <div className="db-need-advice">
        {entry?.recommendation ? (
          <p className="db-need-rec">
            <span className="db-rec-k">
              <IconSparkle />
              建议
            </span>
            {entry.recommendation}
          </p>
        ) : null}
        {entry?.impact ? (
          <p className="db-need-impact">
            <span className="db-k">影响</span>
            {entry.impact}
          </p>
        ) : null}
        {ask.kind === 'plan' && ask.plan.approval ? <ApprovalChips approval={ask.plan.approval} /> : null}
      </div>
      <div className="db-need-go">
        {to ? (
          <Link className={ask.target ? 'btn sm primary' : 'btn sm'} to={to}>
            {ask.target ? '去处理' : '看这件事'}
          </Link>
        ) : (
          <span className="faint">在和 Agent 的对话里告诉它</span>
        )}
      </div>
    </li>
  );
}

/* ---------------- 最近的变化 ---------------- */

function Changes() {
  const { state, href } = useDashboard();
  const fresh = foldChanges(state.data, state.unread);
  const seen = new Set(state.unread.events);
  const older = [...state.data.events].filter((e) => !seen.has(e.id)).slice(0, Math.max(0, CHANGES_SHOWN - fresh.length)).map(eventChange);
  const row = (c: Change, isNew: boolean) => <ChangeRow key={`${c.section}:${c.id}`} change={c} isNew={isNew} />;
  return (
    <Block
      id={CHANGES_ID}
      title={fresh.length > 0 ? '上次看过之后' : '最近的变化'}
      count={fresh.length > 0 ? fresh.length : undefined}
      sections={['events']}
      className="db-changes"
      action={
        <Link to={href({ view: 'timeline' })} className="db-go">
          全部动态
          <IconCaretRight />
        </Link>
      }
    >
      {fresh.length + older.length === 0 ? (
        <Nothing>还没有动态。</Nothing>
      ) : (
        <ol className="paper db-change-list">
          {fresh.slice(0, CHANGES_SHOWN).map((c) => row(c, true))}
          {fresh.length > CHANGES_SHOWN ? (
            <li className="db-more">
              <Link to={href({ view: 'timeline' })}>还有 {fresh.length - CHANGES_SHOWN} 处</Link>
            </li>
          ) : null}
          {state.read && fresh.length > 0 && older.length > 0 ? (
            <li className="db-seen">
              <span>
                上次看到这里 · <Time at={state.read.at} />
              </span>
            </li>
          ) : null}
          {older.map((c) => row(c, false))}
          {fresh.length + older.length > CHANGES_NARROW ? (
            <li className="db-more db-more-narrow">
              <Link to={href({ view: 'timeline' })}>看全部动态</Link>
            </li>
          ) : null}
        </ol>
      )}
    </Block>
  );
}

/**
 * 一处变化点了去哪：有任务的去看任务，等你定的、日程、代办去各自的那一块，其余去项目。
 * 动态是历史，提到的任务、项目可能已经从清单里去掉了：任务不在就去项目，项目也不在就去独立事项。
 */
function changeHref(c: Change, { model, href }: DashboardContextValue): string {
  if (c.section === 'decisions') return href({ view: 'decisions' });
  if (c.taskId !== null && model.tasks.has(c.taskId)) return href({ view: 'tasks', task: c.taskId });
  if (c.section === 'commitments' || c.section === 'agenda') return href({ view: 'schedule' });
  if (c.section === 'actions') return href({ view: 'actions' });
  return projectHref(href, ownerProject({ project_id: c.projectId }, model.byId));
}

function ChangeRow({ change: c, isNew }: { change: Change; isNew: boolean }) {
  const ctx = useDashboard();
  const { model } = ctx;
  const project = c.projectId !== null && c.section !== 'projects' ? model.byId.get(c.projectId) : undefined;
  return (
    <li className={`db-change${isNew ? ' is-new' : ''}`}>
      <p className="db-change-top">
        <span className="db-change-word">{c.word}</span>
        {project ? <span className="db-change-from">{project.name}</span> : null}
        <Time at={c.at} className="db-change-at" />
      </p>
      <p className="db-change-title">
        <Link to={changeHref(c, ctx)}>{c.title}</Link>
      </p>
      {c.detail ? <p className="db-change-detail">{c.detail}</p> : null}
    </li>
  );
}

/* ---------------- 项目 ---------------- */

const LEAD_ORDER: readonly ProjectLead[] = ['needs_you', 'blocked', 'active', 'waiting', 'delivered', 'quiet'];

function Projects() {
  const { model } = useDashboard();
  const projects = model.projects.filter((p) => p.id !== null);
  const loose = model.projects.find((p) => p.id === null);
  // 有动作的在前（等你 › 受阻 › 在做 › 等外部 › 已交付），同一档照快照的顺序；没动作的每个一行
  const busy = projects.filter((p) => p.lead !== 'quiet').sort((a, b) => LEAD_ORDER.indexOf(a.lead) - LEAD_ORDER.indexOf(b.lead));
  const quiet = projects.filter((p) => p.lead === 'quiet');
  const looseRows = loose ? rowsOf(loose) : [];
  return (
    <div className="db-main">
      <Block title="项目" count={projects.length > 0 ? projects.length : undefined} sections={['projects', 'tasks']} className="db-projects">
        {projects.length === 0 ? <Nothing>还没有项目。</Nothing> : null}
        {busy.map((p) => (
          <ProjectCard key={p.id} project={p} />
        ))}
        {quiet.length > 0 ? (
          <div className="db-quiet paper">
            <h3>暂无动作</h3>
            <ul>
              {quiet.map((p) => (
                <QuietRow key={p.id} project={p} />
              ))}
            </ul>
          </div>
        ) : null}
      </Block>
      {loose && looseRows.length > 0 ? (
        <Block title="独立事项" count={looseRows.length} className="db-projects">
          <article className="db-project paper">
            <ProjectWork project={loose} rows={looseRows} />
          </article>
        </Block>
      ) : null}
    </div>
  );
}

function ProjectCard({ project: p }: { project: ProjectModel }) {
  const { href } = useDashboard();
  const project = p.project!;
  const last = p.events[0];
  return (
    <article className="db-project paper" data-lead={p.lead}>
      <header className="db-project-head">
        <h3>
          <Link to={projectHref(href, p.id)}>{p.name}</Link>
        </h3>
        {project.stage ? <span className="chip">{project.stage}</span> : null}
        <Due at={project.due_at} />
        <UnreadMark section="projects" id={project.id} />
        <LeadMark lead={p.lead} />
      </header>
      <div>
        {project.summary ? <p className="db-project-sum">{project.summary}</p> : null}
        {project.next ? (
          <p className="db-project-next">
            <span className="db-k">下一步</span>
            {project.next}
          </p>
        ) : null}
        {last ? (
          <p className="db-project-last">
            <Time at={last.at} /> {last.title}
          </p>
        ) : null}
      </div>
      <ProjectWork project={p} rows={rowsOf(p)} />
    </article>
  );
}

/** 等你定的和手上的任务，最多列 ROWS_SHOWN 行；下面一行小字是没列出来的各有几件。 */
function ProjectWork({ project: p, rows }: { project: ProjectModel; rows: Row[] }) {
  const { href } = useDashboard();
  const hidden = rows.length - ROWS_SHOWN;
  const { todo, paused, delivered, closed } = p.groups;
  const rest = [
    [todo.length, '还没开始'],
    [paused.length, TASK_STATE_LABEL.paused],
    [delivered.length, TASK_STATE_LABEL.delivered],
    [closed.filter((t) => t.state === 'done').length, TASK_STATE_LABEL.done],
  ].flatMap(([n, word]) => (n ? [`${word} ${n} 件`] : []));
  return (
    <div className="db-project-work">
      <ul>{rows.slice(0, ROWS_SHOWN).map((r) => ('ask' in r ? <AskedRow key={`${r.ask.kind}:${r.ask.id}`} ask={r.ask} /> : <WorkRow key={r.task.id} task={r.task} />))}</ul>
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
  const { href } = useDashboard();
  const to = askHref(ask, href);
  return (
    <li className="db-work is-needs">
      <MarkLabel kind="needs" tone="pending">
        等你定
      </MarkLabel>
      <p className="db-work-title">{to ? <Link to={to}>{askTitle(ask)}</Link> : askTitle(ask)}</p>
      <span className="db-work-meta">
        <Due at={askDue(ask)} />
      </span>
    </li>
  );
}

type Row = { task: DashboardTask } | { ask: Ask };

/** 一个项目要列出来的几行：等你定的 › 等你的任务 › 受阻的 › 在做的 › 等外部的，每件只出现一次。 */
function rowsOf(p: ProjectModel): Row[] {
  const { blocked, active, waiting } = p.groups;
  const mine = p.asks.flatMap((a) => (a.kind === 'task' ? [a.task] : []));
  return [...p.asks.filter((a) => a.kind !== 'task').map((ask) => ({ ask })), ...[...mine, ...blocked, ...active, ...waiting].map((task) => ({ task }))];
}

function WorkRow({ task }: { task: DashboardTask }) {
  const { model, href } = useDashboard();
  const group = taskGroup(task, model.tasks);
  // 卡在哪、等什么；没卡着的只有返工时说一句现状
  const why = group === 'blocked' ? blockedText(task, model.tasks) : group === 'waiting' ? waitingText(task) : task.state === 'rework' ? task.summary : null;
  return (
    <li className={`db-work${group === 'needs_you' ? ' is-needs' : ''}`}>
      {group === 'blocked' ? <MarkLabel kind="conflict">受阻</MarkLabel> : <TaskStateMark state={task.state} />}
      <div className="db-work-title">
        <Link to={href({ view: 'tasks', task: task.id })}>{task.title}</Link>
        <UnreadMark section="tasks" id={task.id} />
        {why ? <p className="db-work-why">{why}</p> : null}
      </div>
      <span className="db-work-meta">
        <Due at={task.due_at} />
        {task.owner ? <span className="db-owner">{task.owner}</span> : null}
      </span>
    </li>
  );
}

/** 没动作的项目压成一行：名字、阶段、现在怎样、最近一次更新。 */
function QuietRow({ project: p }: { project: ProjectModel }) {
  const { href } = useDashboard();
  const { todo, paused } = p.groups;
  const rest = [p.answered.length > 0 ? '你已处理，等 Agent 更新' : null, todo.length > 0 ? `${todo.length} 件还没开始` : null, paused.length > 0 ? `${paused.length} 件已暂停` : null].filter(Boolean).join('，');
  return (
    <li>
      <Link to={projectHref(href, p.id)}>{p.name}</Link>
      {p.project?.stage ? <span className="chip">{p.project.stage}</span> : null}
      <span className="db-quiet-sum">{p.project?.summary ?? (rest || '没有要做的事')}</span>
      <UnreadMark section="projects" id={p.id!} />
      <Time at={p.lastAt} />
    </li>
  );
}
