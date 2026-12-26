/**
 * 概览：十秒内看懂现在怎样。从上到下是「几件等你定、几件在做、几件受阻」一句话、受阻的是哪个项目和等你定的事 ›
 * 每个项目现在怎样、下一步、谁在做什么、卡在哪（没动作的压成一行）› 独立事项 › 最近的变化（宽屏在右边一栏，从最上面开始）。
 * 事情再多，首屏也要看得到项目和进展：等你定的多了压成一行一件，单栏时项目压成两行一个，都是点一下展开；
 * 收起、只列前几条由 dashboard.css 按屏幕宽度决定，这里只标出哪些可以收。
 * 说法都来自快照，不算百分比；等你定的事只给去原页面的链接，这里没有批准按钮。
 */
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { blockedText, brokenSources, ownerProject, projectKey, taskGroup, waitingText, type Ask, type ProjectLead, type ProjectModel } from '../../shared/dashboard/model';
import { TASK_STATE_LABEL, type DashboardTask } from '../../shared/dashboard/types';
import { IconCaretDown, IconCaretRight, IconDashboard, IconSparkle } from '../components/icons';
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

/** 等你定的不超过这么多件时直接摊开；手机上收着，但都列出来。 */
const NEEDS_FEW = 2;
/** 再多就压成一行一件，列这么多件；手机上只列最急的一件（dashboard.css）。 */
const NEEDS_SHOWN = 3;
/** 受阻的项目点名这么多个；手机上少一个（dashboard.css）。 */
const STUCK_SHOWN = 3;
/** 一个项目里最多列几行（等你定的 + 任务）。 */
const ROWS_SHOWN = 4;
/** 单栏时先列这么多个项目，其余点一下再列，不把变化挤到太下面。 */
const PROJECTS_NARROW = 5;
const CHANGES_SHOWN = 8;
/** 单栏时变化只列这么多条（dashboard.css 按同一个数收起）。 */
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
      <Projects />
      <Changes />
    </div>
  );
}

/* ---------------- 一句话和等你定的事 ---------------- */

/** 几件等你定、几件在做、几件受阻。为 0 的不强调：前两样说一句「没有」，后两样不提。 */
function Lead() {
  const { state, model, href } = useDashboard();
  const { needsYou, active, blocked, waiting } = model.totals;
  // 快到期的在前，没写截止的照快照的顺序
  const needs = model.projects
    .flatMap((p) => p.asks.map((ask) => ({ key: `${ask.kind}:${ask.id}`, ask, project: p, due: askDue(ask, model.tasks) })))
    .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
  const few = needs.length <= NEEDS_FEW;
  // 看过的记下来，true 是开着：刷新后来了更急的，正在看的这一件还列着，也不会自己收起。只有一两件时都算看过，手机以外摊着就是开着
  const [kept, setKept] = useState<Readonly<Record<string, boolean>>>({});
  const spread = few && !isPhone();
  const missed = few ? needs.filter((n) => (spread ? kept[n.key] !== true : !(n.key in kept))) : [];
  if (missed.length > 0) setKept({ ...kept, ...Object.fromEntries(missed.map((n) => [n.key, spread])) });
  const listed = needs.filter((n, i) => i < NEEDS_SHOWN || n.key in kept);
  const more = needs.length - listed.length;
  const morePhone = needs.length - listed.filter((n, i) => i === 0 || n.key in kept).length;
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
      <div className="db-lead-top">
        <p className="db-says">
          {parts.map((x, i) => (
            <Fragment key={i}>
              {i > 0 ? <span className="db-say-sep">，</span> : null}
              {x}
            </Fragment>
          ))}
        </p>
        <Stuck />
      </div>
      {needs.length > 0 || unsure ? (
        <Block title="等你定的事" sections={['decisions']} className="db-needs">
          {needs.length > 0 ? (
            <ul className="paper">
              {listed.map(({ key, ask, project, due }) => (
                <NeedRow
                  key={key}
                  ask={ask}
                  project={project}
                  due={due}
                  className={`${few ? ' is-few' : kept[key] ? '' : ' is-line'}${key in kept ? ' is-kept' : ''}`}
                  open={kept[key] === true}
                  onToggle={() => setKept((was) => ({ ...was, [key]: !was[key] }))}
                />
              ))}
              {more > 0 ? (
                <li className="db-more db-more-needs">
                  <Link to={href({ view: 'decisions' })}>还有 {more} 件等你定，看全部</Link>
                </li>
              ) : null}
              {morePhone > 0 ? (
                <li className="db-more db-more-phone">
                  <Link to={href({ view: 'decisions' })}>还有 {morePhone} 件等你定，看全部</Link>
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

/** 等你定的按手机排（都收着）的宽度，和 dashboard.css 里的 744px 一致。 */
const isPhone = () => typeof window === 'undefined' || window.matchMedia('(max-width: 743px)').matches;

/** 受阻的是哪几个项目：它们的卡片不一定在首屏，在这里点名。 */
function Stuck() {
  const { model, href } = useDashboard();
  const stuck = model.projects.filter((p) => p.groups.blocked.length > 0);
  if (stuck.length === 0) return null;
  return (
    <p className="db-stuck">
      <MarkLabel kind="conflict">受阻</MarkLabel>
      {stuck.slice(0, STUCK_SHOWN).map((p) => (
        <Link key={p.id} to={projectHref(href, p.id)} title={p.name}>
          {p.name}
        </Link>
      ))}
      {stuck.length >= STUCK_SHOWN ? <span className="db-stuck-n">等 {stuck.length} 个项目</span> : null}
    </p>
  );
}

/** 截止时间。待决定自己没写、但写了是哪件任务的，用那件任务的：任务已经并进这一条，不再单独列。 */
function askDue(a: Ask, tasks: ReadonlyMap<string, DashboardTask>): string | null {
  if (a.kind === 'plan') return null;
  if (a.kind === 'task') return a.task.due_at;
  return a.entry.due_at ?? (a.entry.task_id === null ? null : (tasks.get(a.entry.task_id)?.due_at ?? null));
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

/**
 * 等你定的一件事：待决定、等你的任务、还没批的方案三种来源，样子一样。
 * 收起时只有项目、标题、截止；建议、影响、说明点一下展开。只有一两件时手机以外一直摊开（is-few），多了才压成一行（is-line）。
 */
function NeedRow({ ask, project, due, className, open, onToggle }: { ask: Ask; project: ProjectModel; due: string | null; className: string; open: boolean; onToggle: () => void }) {
  const { href } = useDashboard();
  const to = askHref(ask, href);
  const entry = ask.kind === 'decision' ? ask.entry : null;
  const summary = entry ? entry.summary : ask.kind === 'task' ? (ask.task.summary ?? ask.task.next) : null;
  const approval = ask.kind === 'plan' ? ask.plan.approval : null;
  const advice = Boolean(entry?.recommendation || entry?.impact);
  // 点开也没有更多可看的（只有标题和去处）：手机以外不给展开按钮
  const bare = !summary && !advice && !approval && to !== null;
  const label = open ? '收起' : advice ? '建议和影响' : '详情';
  return (
    <li className={`db-need${className}${open ? ' is-open' : ''}${bare ? ' is-bare' : ''}`}>
      <div className="db-need-main">
        <p className="db-need-from">
          <Link to={projectHref(href, project.id)}>{project.name}</Link>
          {/* 手机上收起时整行都是展开，项目名不当链接 */}
          <span className="db-need-project">{project.name}</span>
          <Due at={due} />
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
        {approval ? <ApprovalChips approval={approval} /> : null}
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
      <button type="button" className="db-need-toggle" aria-expanded={open} aria-label={`${label}：${askTitle(ask)}`} onClick={onToggle}>
        <span>{label}</span>
        <IconCaretDown />
      </button>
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
  const [all, setAll] = useState(false);
  // 单栏时点开过的项目：刷新后排到后面去了也照样列着
  const [opened, setOpened] = useState<Readonly<Record<string, boolean>>>({});
  const projects = model.projects.filter((p) => p.id !== null);
  const loose = model.projects.find((p) => p.id === null);
  // 有动作的在前（等你 › 受阻 › 在做 › 等外部 › 已交付），同一档照快照的顺序；没动作的每个一行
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
        <Due at={askDue(ask, model.tasks)} />
      </span>
    </li>
  );
}

type Row = { task: DashboardTask } | { ask: Ask };

/** 一个项目手上的事，分四类排好：等你定的（待决定、方案，再是等你的任务）› 受阻的 › 在做的 › 等外部的，每件只出现一次。 */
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
