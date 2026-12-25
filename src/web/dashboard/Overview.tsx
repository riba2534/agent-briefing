/**
 * 概览：十秒内看懂现在怎样。从上到下是「几件等你定、几件在做、几件受阻」一句话和等你定的事 ›
 * 每个项目现在怎样、下一步、谁在做什么、卡在哪（没动作的压成一行）› 独立事项；宽屏右边一栏是最近的变化。
 * 说法都来自快照，不算百分比；等你定的事只给去原页面的链接，这里没有批准按钮。
 */
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import { brokenSources, isOpenTask, openBlockers, PROJECT_LEAD_LABEL, type ProjectLead, type ProjectModel } from '../../shared/dashboard/model';
import { TASK_STATE_LABEL, type DashboardTask, type DashboardWaiting, type TaskState } from '../../shared/dashboard/types';
import type { DashboardPendingPage } from '../../shared/dashboard/web';
import { IconCaretRight, IconDashboard, IconSparkle } from '../components/icons';
import { EmptyState } from '../components/EmptyState';
import { ApprovalChips } from '../live/project';
import { pageHref } from '../pages/lib/space-view';
import { MarkLabel, StatusMark, type MarkKind } from '../ui/StatusChip';
import { eventChange, foldChanges, type Change } from './changes';
import { useDashboard, type DashboardContextValue } from './context';
import { Block, Due, Nothing, TaskStateMark, Time, UnreadMark } from './parts';
import '../styles/board.css';
import '../styles/dashboard.css';

/** 「最近的变化」这一块的 id：点新变化提示时滚到这里。 */
export const CHANGES_ID = 'changes';

const NEEDS_SHOWN = 5;
/** 一个项目里最多列几行（等你定的 + 任务）。 */
const ROWS_SHOWN = 4;
const CHANGES_SHOWN = 8;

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
  const needs = model.projects.flatMap(needsOf).sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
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
              {needs.slice(0, NEEDS_SHOWN).map((n) => (
                <NeedRow key={n.key} need={n} />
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

/** 等你定的一件事：待决定、等你的任务、还没批的方案三种来源，样子一样。 */
interface Need {
  key: string;
  project: ProjectModel;
  title: string;
  summary: string | null;
  recommendation: string | null;
  impact: string | null;
  due: string | null;
  /** 去原来的批阅页处理；没有页面为 null。 */
  page: string | null;
  task: DashboardTask | null;
  pending: DashboardPendingPage | null;
  unread: { section: 'decisions' | 'tasks'; id: string } | null;
}

/** 数法和 model.totals.needsYou 一致：没了结的待决定 + 等你的任务 + 待批的方案。 */
function needsOf(project: ProjectModel): Need[] {
  const none = { summary: null, recommendation: null, impact: null, due: null, page: null, task: null, pending: null, unread: null };
  return [
    ...project.decisions.map(
      (d): Need => ({
        ...none,
        key: `decision:${d.id}`,
        project,
        title: d.title,
        summary: d.summary,
        recommendation: d.recommendation,
        impact: d.impact,
        due: d.due_at,
        page: d.page ?? d.links.find((l) => l.page !== null)?.page ?? null,
        unread: { section: 'decisions', id: d.id },
      }),
    ),
    ...project.needsYou.map(
      (t): Need => ({
        ...none,
        key: `task:${t.id}`,
        project,
        title: t.title,
        summary: t.summary ?? t.next,
        due: t.due_at,
        page: t.links.find((l) => l.page !== null)?.page ?? null,
        task: t,
        unread: { section: 'tasks', id: t.id },
      }),
    ),
    ...project.pending.filter((p) => p.type === 'plan').map((p): Need => ({ ...none, key: `page:${p.id}`, project, title: p.title, pending: p })),
  ];
}

const projectHref = (href: DashboardContextValue['href'], id: string | null) => href({ project: id ?? '-' });

/** 这件事去哪里处理：批阅页；没有页面的任务去看任务；都没有为 null。 */
function needTarget(need: Need, { state, href }: DashboardContextValue): { to: string; page: boolean } | null {
  if (need.pending) return { to: pageHref(need.pending.id), page: true };
  const ref = need.page !== null && Object.hasOwn(state.refs, need.page) ? state.refs[need.page] : undefined;
  if (ref) return { to: pageHref(ref.id), page: true };
  return need.task ? { to: href({ view: 'tasks', task: need.task.id }), page: false } : null;
}

function NeedRow({ need }: { need: Need }) {
  const ctx = useDashboard();
  const target = needTarget(need, ctx);
  return (
    <li className="db-need">
      <div className="db-need-what">
        <p className="db-need-from">
          <Link to={projectHref(ctx.href, need.project.id)}>{need.project.name}</Link>
          <Due at={need.due} />
          {need.unread ? <UnreadMark {...need.unread} /> : null}
        </p>
        <h3>{need.title}</h3>
        {need.summary ? <p className="db-need-sum">{need.summary}</p> : null}
      </div>
      <div className="db-need-advice">
        {need.recommendation ? (
          <p className="db-need-rec">
            <span className="db-rec-k">
              <IconSparkle />
              建议
            </span>
            {need.recommendation}
          </p>
        ) : null}
        {need.impact ? (
          <p className="db-need-impact">
            <span className="db-k">影响</span>
            {need.impact}
          </p>
        ) : null}
        {need.pending?.approval ? <ApprovalChips approval={need.pending.approval} /> : null}
      </div>
      <div className="db-need-go">
        {target ? (
          <Link className={target.page ? 'btn sm primary' : 'btn sm'} to={target.to}>
            {target.page ? '去处理' : '看这件事'}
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
        </ol>
      )}
    </Block>
  );
}

/** 一处变化点了去哪：有任务的去看任务，等你定的、日程、代办去各自的那一块，其余去项目。 */
function changeHref(c: Change, href: DashboardContextValue['href']): string {
  if (c.section === 'decisions') return href({ view: 'decisions' });
  if (c.taskId !== null) return href({ view: 'tasks', task: c.taskId });
  if (c.section === 'commitments' || c.section === 'agenda') return href({ view: 'schedule' });
  if (c.section === 'actions') return href({ view: 'actions' });
  return projectHref(href, c.projectId);
}

function ChangeRow({ change: c, isNew }: { change: Change; isNew: boolean }) {
  const { model, href } = useDashboard();
  const project = c.projectId !== null && c.section !== 'projects' ? model.byId.get(c.projectId) : undefined;
  return (
    <li className={`db-change${isNew ? ' is-new' : ''}`}>
      <p className="db-change-top">
        <span className="db-change-word">{c.word}</span>
        {project ? <span className="db-change-from">{project.name}</span> : null}
        <Time at={c.at} className="db-change-at" />
      </p>
      <p className="db-change-title">
        <Link to={changeHref(c, href)}>{c.title}</Link>
      </p>
      {c.detail ? <p className="db-change-detail">{c.detail}</p> : null}
    </li>
  );
}

/* ---------------- 项目 ---------------- */

const LEAD_ORDER: Record<ProjectLead, number> = { needs_you: 0, blocked: 1, active: 2, waiting: 3, quiet: 4 };
const LEAD_MARK: Record<ProjectLead, MarkKind> = { needs_you: 'needs', blocked: 'conflict', active: 'halo', waiting: 'idle', quiet: 'hold' };

function Projects() {
  const { model } = useDashboard();
  const projects = model.projects.filter((p) => p.id !== null);
  const loose = model.projects.find((p) => p.id === null);
  // 有动作的在前（等你 › 受阻 › 在做 › 等外部），同一档照快照的顺序；没动作的每个一行
  const busy = projects.filter((p) => p.lead !== 'quiet').sort((a, b) => LEAD_ORDER[a.lead] - LEAD_ORDER[b.lead]);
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
        <MarkLabel kind={LEAD_MARK[p.lead]} tone={p.lead === 'needs_you' ? 'pending' : undefined}>
          {PROJECT_LEAD_LABEL[p.lead]}
        </MarkLabel>
      </header>
      <div className="db-project-now">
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
  const count = (state: TaskState) => p.tasks.filter((t) => t.state === state && !p.blocked.includes(t)).length;
  const rest = [
    [count('discovered'), '还没开始'],
    [count('paused'), TASK_STATE_LABEL.paused],
    [count('delivered'), TASK_STATE_LABEL.delivered],
    [count('done'), TASK_STATE_LABEL.done],
  ].flatMap(([n, word]) => (n ? [`${word} ${n} 件`] : []));
  return (
    <div className="db-project-work">
      <ul>{rows.slice(0, ROWS_SHOWN).map((r) => ('need' in r ? <DecidedRow key={r.need.key} need={r.need} /> : <WorkRow key={r.task.id} work={r} />))}</ul>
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
function DecidedRow({ need }: { need: Need }) {
  const ctx = useDashboard();
  const target = needTarget(need, ctx);
  return (
    <li className="db-work is-needs">
      <MarkLabel kind="needs" tone="pending">
        等你定
      </MarkLabel>
      <p className="db-work-title">{target ? <Link to={target.to}>{need.title}</Link> : need.title}</p>
      <span className="db-work-meta">
        <Due at={need.due} />
      </span>
    </li>
  );
}

interface Work {
  task: DashboardTask;
  /** 卡在哪、等什么；没卡着为 null。 */
  why: ReactNode;
  blocked: boolean;
}

/** 等谁、等什么、从什么时候开始等，拼成一句。 */
function waitingText(w: DashboardWaiting | null): string {
  if (!w) return '等外部，没写在等什么';
  return w.who && w.what ? `等${w.who}：${w.what}` : `等${w.who ?? w.what ?? '外部'}`;
}

type Row = Work | { need: Need };

/** 一个项目要列出来的几行：等你定的（任务以外的）› 等你的任务 › 受阻的 › 在做的 › 等外部的，每件只出现一次。 */
function rowsOf(p: ProjectModel): Row[] {
  const seen = new Set<string>();
  const out: Row[] = needsOf(p).flatMap((need) => (need.task ? [] : [{ need }]));
  const add = (tasks: readonly DashboardTask[], blocked: boolean, why: (t: DashboardTask) => ReactNode) => {
    for (const task of tasks) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      out.push({ task, blocked, why: why(task) });
    }
  };
  add(p.needsYou, false, () => null);
  add(p.blocked, true, (t) => <BlockedBy task={t} />);
  add(p.active, false, (t) => (t.state === 'rework' ? t.summary : null));
  add(p.waiting, false, (t) => waitingText(t.waiting_for));
  return out;
}

/** 要等哪几件做完；快照里没有的那件只能写编号。 */
function BlockedBy({ task }: { task: DashboardTask }) {
  const { model } = useDashboard();
  const names = openBlockers(task, model.tasks).map((id) => `「${model.tasks.get(id)?.title ?? id}」`);
  return <>要等{names.join('、')}做完</>;
}

function WorkRow({ work: { task, why, blocked } }: { work: Work }) {
  const { href } = useDashboard();
  return (
    <li className={`db-work${task.state === 'needs_you' ? ' is-needs' : ''}`}>
      {blocked ? <MarkLabel kind="conflict">受阻</MarkLabel> : <TaskStateMark state={task.state} />}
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
  const open = p.tasks.filter(isOpenTask).length;
  return (
    <li>
      <Link to={projectHref(href, p.id)}>{p.name}</Link>
      {p.project?.stage ? <span className="chip">{p.project.stage}</span> : null}
      <span className="db-quiet-sum">{p.project?.summary ?? (open > 0 ? `${open} 件还没开始` : '没有要做的事')}</span>
      <UnreadMark section="projects" id={p.id!} />
      <Time at={p.lastAt} />
    </li>
  );
}
