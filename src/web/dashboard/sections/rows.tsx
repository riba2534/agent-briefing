/**
 * 工作台各块共用的行：任务、待决定、动态、日程、承诺、材料，以及筛选条、收起的一段、「再看几条」。
 * 同类内容在哪一块都用同一个组件；宽窄由所在的容器决定（容器查询），放在主栏还是侧栏都能排。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { blockedText, isOpenTask, ownerProject, pageRef, projectKey, waitingText, type Ask, type AskTarget, type ProjectModel } from '../../../shared/dashboard/model';
import { bjClock, bjDateTime, bjDayLabel, bjDayParts, elapsedText } from '../../../shared/dashboard/time';
import { entryWord, EVENT_KIND_LABEL, isOpenEntry, type DashboardEntry, type DashboardEvent, type DashboardTask } from '../../../shared/dashboard/types';
import { EVENTS_QUERY_MAX, type DashboardPendingPage } from '../../../shared/dashboard/web';
import { IconCaretDown, IconCaretRight, IconSearch, IconSparkle } from '../../components/icons';
import { ApprovalChips } from '../../live/project';
import { pageHref, spaceHref } from '../../pages/lib/space-view';
import { MarkLabel, TypeTag } from '../../ui/StatusChip';
import { eventChange } from '../changes';
import { useDashboard } from '../context';
import { Due, Links, PageLink, TaskStateMark, Time, UnreadMark } from '../parts';
import type { EventFeed } from './feed';
import { groupByDay, NO_OWNER, type AgendaSlot, type Material } from './lib';
import '../../styles/dashboard-sections.css';

/* ---------------- 小部件 ---------------- */

/** 名称 + 内容的一行，没有内容不显示。 */
export function Fact({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <div className={`ds-fact${className ? ` ${className}` : ''}`}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** 收起的一段：标题写明有几条。open 只决定一开始（和条件变化时）展不展开，之后由人点。 */
export function Fold({ label, count, open = false, children }: { label: string; count: number; open?: boolean; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <details className="ds-fold" open={open}>
      <summary>
        <IconCaretRight className="ds-caret" />
        {label}
        <span className="n">{count}</span>
      </summary>
      <div className="ds-fold-body">{children}</div>
    </details>
  );
}

/** 每次再看几条。 */
const MORE_STEP = 30;

/** 一列内容，先显示 first 条，剩下的点一下再看。 */
export function More<T>({ items, first, row }: { items: readonly T[]; first: number; row: (item: T) => ReactNode }) {
  const [shown, setShown] = useState(first);
  const rest = items.length - shown;
  return (
    <>
      <ul className="ds-list">{items.slice(0, shown).map(row)}</ul>
      {rest > 0 ? (
        <button type="button" className="btn sm ds-more" onClick={() => setShown(shown + MORE_STEP)}>
          再看 {Math.min(MORE_STEP, rest)} 条
          {rest > MORE_STEP ? <span className="n">还有 {rest} 条</span> : null}
        </button>
      ) : null}
    </>
  );
}

/** 一块里按项目分出来的一组：项目名链接到详情，旁边写有几件。 */
export function ProjectGroup({ project: p, count, stage = false, children }: { project: ProjectModel; count: string; stage?: boolean; children: ReactNode }) {
  const { href } = useDashboard();
  return (
    <section className="ds-group" aria-label={p.name}>
      <header className="ds-group-head">
        <h3>
          <Link to={href({ project: projectKey(p.id) })}>{p.name}</Link>
        </h3>
        {stage && p.project?.stage ? <span className="chip">{p.project.stage}</span> : null}
        <span className="ds-quiet">{count}</span>
      </header>
      {children}
    </section>
  );
}

/** 一天的标题：「今天 12 月 26 日 周六」「12 月 28 日 周一」。 */
export function DayName({ day }: { day: string }) {
  const { word, date } = bjDayParts(day, useDashboard().now);
  return (
    <>
      {word ?? date}
      {word ? <span className="ds-quiet">{date}</span> : null}
    </>
  );
}

/** 项目名，点了看这个项目的详情。 */
export function ProjectName({ id }: { id: string | null }) {
  const { model, href } = useDashboard();
  const name = id === null ? '独立事项' : (model.byId.get(id)?.name ?? id);
  return (
    <Link className="ds-project" to={href({ project: projectKey(id) })}>
      {name}
    </Link>
  );
}

/* ---------------- 筛选条 ---------------- */

/** 输入停这么久再查。 */
const SEARCH_PAUSE_MS = 300;

/** 搜索框：停一会儿才写进地址；中文输入法选字的过程中不查。 */
export function SearchBox({ label, value, onChange }: { label: string; value: string; onChange: (q: string) => void }) {
  const [text, setText] = useState(value);
  const [composing, setComposing] = useState(false);
  const sent = useRef(value);
  const send = useRef(onChange);
  send.current = onChange;

  // 地址里的 q 从别处变了（清除筛选、浏览器后退）：跟着变。自己刚写进去的不算，免得盖掉正在输入的字
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(value);
  }, [value]);

  useEffect(() => {
    const q = text.trim();
    if (composing || q === sent.current) return;
    const t = window.setTimeout(() => {
      sent.current = q;
      send.current(q);
    }, SEARCH_PAUSE_MS);
    return () => window.clearTimeout(t);
  }, [text, composing]);

  return (
    <label className="ds-search">
      <IconSearch />
      <input
        type="search"
        className="input"
        aria-label={label}
        placeholder={label}
        maxLength={EVENTS_QUERY_MAX}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
      />
    </label>
  );
}

/** 下拉筛选。现在选着的值不在选项里（对应的内容已经没有了）时照样列出来。 */
export function Pick({ label, all, value, options, onChange }: { label: string; all: string; value: string | null; options: readonly { value: string; label: string }[]; onChange: (v: string | null) => void }) {
  const known = value === null || options.some((o) => o.value === value);
  return (
    <select className="input ds-pick" aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{all}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
      {known ? null : <option value={value}>{value}（现在没有）</option>}
    </select>
  );
}

export function ProjectPick({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const { model } = useDashboard();
  return <Pick label="按项目筛选" all="全部项目" value={value} options={model.projects.map((p) => ({ value: projectKey(p.id), label: p.name }))} onChange={onChange} />;
}

export interface Choice {
  value: string | null;
  label: string;
  count?: number;
}

/** 一排可选的条件，选中的那个是深色。 */
export function Choices({ label, value, options, onChange }: { label: string; value: string | null; options: readonly Choice[]; onChange: (v: string | null) => void }) {
  return (
    <div className="ds-choices" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value ?? ''} type="button" className="ds-choice" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count === undefined ? null : <span className="n">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** 筛选没有结果：说清楚按什么找的，给「清除筛选」。 */
export function NoMatch({ what, by, onClear }: { what: string; by: readonly (string | null)[]; onClear: () => void }) {
  return (
    <p className="db-nothing ds-nomatch" role="status">
      没有符合条件的{what}：{by.filter(Boolean).join('、')}。
      <button type="button" className="link-btn" onClick={onClear}>
        清除筛选
      </button>
    </p>
  );
}

/* ---------------- 任务 ---------------- */

export const taskDomId = (id: string): string => `task-${id}`;

/** 高亮停留多久。 */
const FLASH_MS = 2400;

export interface TaskRows {
  isOpen: (id: string) => boolean;
  toggle: (id: string, open: boolean) => void;
  /** 地址里指着的那条，刚跳过来时高亮。 */
  flash: string | null;
}

/**
 * 一块里各条任务的展开状态，放在这一块上而不是行上：任务换了状态、挪到别的组里，展开的还是展开的。
 * 地址里的 ?task= 指着一条时：展开它、滚过去、亮一下。
 */
export function useTaskRows(): TaskRows {
  const { model, query } = useDashboard();
  const target = query.task;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(target ? [target] : []));
  const [flash, setFlash] = useState(target);
  const [seen, setSeen] = useState(target);
  if (seen !== target) {
    setSeen(target);
    setFlash(target);
    if (target) setOpen(new Set(open).add(target));
  }

  const present = target !== null && model.tasks.has(target);
  useEffect(() => {
    if (!present) return;
    // 等页面自己的滚动位置处理完再滚，不然会被它盖掉
    const frame = window.requestAnimationFrame(() => {
      const row = document.getElementById(taskDomId(target));
      row?.scrollIntoView({ block: 'start' });
      row?.focus({ preventScroll: true });
    });
    const t = window.setTimeout(() => setFlash(null), FLASH_MS);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(t);
    };
  }, [target, present]);

  const toggle = useCallback((id: string, on: boolean) => {
    setOpen((prev) => {
      if (prev.has(id) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  return { isOpen: (id) => open.has(id), toggle, flash };
}

/** 依赖的一条任务：标题链接过去，后面是它现在的状态。 */
function Blocker({ id }: { id: string }) {
  const { model, href } = useDashboard();
  const t = model.tasks.get(id);
  if (!t) return <li className="ds-dep">{id}（不在清单里）</li>;
  return (
    <li className="ds-dep">
      <Link to={href({ view: 'tasks', task: id })}>{t.title}</Link>
      <TaskStateMark state={t.state} />
    </li>
  );
}

/** 收起时就要看到的一句：被谁挡住，或者在等谁、等了多久、下次什么时候问。 */
function HoldLine({ task }: { task: DashboardTask }) {
  const { model, now } = useDashboard();
  if (!isOpenTask(task)) return null;
  const blocked = blockedText(task, model.tasks);
  const waiting = blocked && !task.waiting_for ? null : waitingText(task);
  const since = task.waiting_for?.since ?? null;
  const next = task.next_check_at;
  if (!blocked && !waiting && !since && !(task.state === 'waiting' && next)) return null;
  const late = next !== null && Date.parse(next) < now.getTime();
  return (
    <span className="ds-hold">
      {blocked ? (
        <span>
          <span className="db-k">受阻</span>
          {blocked}
        </span>
      ) : null}
      {waiting ? <span>{waiting}</span> : null}
      {since ? <span className="ds-quiet">已等 {elapsedText(now.getTime() - Date.parse(since))}</span> : null}
      {task.state === 'waiting' && next ? (
        <span className={late ? 'ds-late' : 'ds-quiet'}>
          {late ? '该问了，原定 ' : '下次问 '}
          <Time at={next} />
        </span>
      ) : null}
    </span>
  );
}

/** 一条任务：收起时看得到状态、现在怎样、卡在哪、谁在做、多久前更新；展开看下一步、依赖和证据。 */
export function TaskRow({ task, rows, showProject = false }: { task: DashboardTask; rows: TaskRows; showProject?: boolean }) {
  const { model } = useDashboard();
  const ask = task.state === 'needs_you' ? model.projects.flatMap((p) => p.asks).find((a) => a.kind === 'task' && a.id === task.id) : undefined;
  return (
    <li className={`ds-task${rows.flash === task.id ? ' is-target' : ''}`} id={taskDomId(task.id)} data-task={task.id} tabIndex={-1}>
      <details open={rows.isOpen(task.id)} onToggle={(e) => rows.toggle(task.id, e.currentTarget.open)}>
        <summary className="ds-row">
          <span className="ds-state">
            <TaskStateMark state={task.state} />
          </span>
          <span className="ds-main">
            <span className="ds-title">
              {task.title}
              <UnreadMark section="tasks" id={task.id} />
            </span>
            {task.summary ? <span className="ds-line">{task.summary}</span> : null}
            <HoldLine task={task} />
            {ask ? <span className="ds-quiet">{ask.target ? '有页面可以处理，展开看' : TELL_AGENT}</span> : null}
          </span>
          {/* 够宽时单独一列；窄了只在没写现状时显示，其余在展开以后的「下一步」里 */}
          {task.next ? (
            <span className={`ds-next${task.summary ? '' : ' is-only'}`}>
              <span className="db-k">下一步</span>
              {task.next}
            </span>
          ) : null}
          <span className="ds-side">
            {task.owner ? <span className="ds-owner">{task.owner}</span> : null}
            {isOpenTask(task) ? <Due at={task.due_at} /> : null}
            <Time at={task.updated_at} className="ds-when" />
          </span>
          <IconCaretDown className="ds-caret" />
        </summary>
        <div className="ds-row-more">
          <dl className="ds-facts">
            {task.summary && task.next ? (
              <Fact label="下一步" className="ds-next-more">
                {task.next}
              </Fact>
            ) : null}
            {task.blocked_by.length > 0 ? (
              <Fact label="依赖">
                <ul className="ds-deps">
                  {task.blocked_by.map((id) => (
                    <Blocker key={id} id={id} />
                  ))}
                </ul>
              </Fact>
            ) : null}
            {showProject ? (
              <Fact label="项目">
                <ProjectName id={ownerProject(task, model.byId)} />
              </Fact>
            ) : null}
            <Fact label="谁在做">{task.owner ?? <span className="ds-quiet">没写</span>}</Fact>
            {task.due_at ? <Fact label="截止">{bjDateTime(task.due_at)}</Fact> : null}
            {task.next_check_at && isOpenTask(task) ? <Fact label="下次查看">{bjDateTime(task.next_check_at)}</Fact> : null}
            {task.updated_at ? <Fact label="更新">{bjDateTime(task.updated_at)}</Fact> : null}
            {task.evidence.length > 0 ? (
              <Fact label="证据">
                <Links links={task.evidence} />
              </Fact>
            ) : null}
            {task.links.length > 0 ? (
              <Fact label="资料">
                <Links links={task.links} />
              </Fact>
            ) : null}
            {ask?.target ? (
              <Fact label="怎么处理">
                <AskWhere target={ask.target} />
              </Fact>
            ) : null}
          </dl>
        </div>
      </details>
    </li>
  );
}

export function TaskList({ tasks, rows, showProject }: { tasks: readonly DashboardTask[]; rows: TaskRows; showProject?: boolean }) {
  return (
    <ul className="ds-list">
      {tasks.map((t) => (
        <TaskRow key={t.id} task={t} rows={rows} showProject={showProject} />
      ))}
    </ul>
  );
}

/* ---------------- 等你定的 ---------------- */

/** 没有页面可去的事在哪里答复。 */
const TELL_AGENT = '在和 Agent 的对话里告诉它';

/** 去处理的地方。没有页面可去时说清楚在哪里答复；网站上没有任何同意、执行的按钮。 */
function AskWhere({ target }: { target: AskTarget | null }) {
  if (!target) return <span className="ds-tell">{TELL_AGENT}</span>;
  if (target.answered) {
    return (
      <span className="ds-tell">
        这一页你已经处理过，等 Agent 更新
        <Link to={pageHref(target.id)}>打开看看</Link>
      </span>
    );
  }
  return (
    <Link className="btn sm primary" to={pageHref(target.id)}>
      去处理
    </Link>
  );
}

/** 一条待决定：要定什么、建议、影响、依据、截止，去哪里处理。 */
function DecisionRow({ ask: { entry: d, target } }: { ask: Extract<Ask, { kind: 'decision' }> }) {
  const { model, href } = useDashboard();
  const task = d.task_id === null ? undefined : model.tasks.get(d.task_id);
  return (
    <li className="ds-row ds-ask" data-ask={d.id}>
      <span className="ds-state">
        {target?.answered ? (
          <MarkLabel kind="done">已处理</MarkLabel>
        ) : (
          <MarkLabel kind="needs" tone="pending">
            等你定
          </MarkLabel>
        )}
      </span>
      <div className="ds-main">
        <h4 className="ds-title">
          {d.title}
          <UnreadMark section="decisions" id={d.id} />
        </h4>
        {d.summary ? <p className="ds-text">{d.summary}</p> : null}
        {d.recommendation ? (
          <p className="ds-rec">
            <span className="db-rec-k">
              <IconSparkle />
              建议
            </span>
            {d.recommendation}
          </p>
        ) : null}
      </div>
      <dl className="ds-facts">
        <Fact label="影响">{d.impact}</Fact>
        {task ? (
          <Fact label="任务">
            <Link to={href({ view: 'tasks', task: task.id })}>{task.title}</Link>
          </Fact>
        ) : null}
        {d.evidence.length + d.links.length > 0 ? (
          <Fact label="依据">
            <Links links={[...d.evidence, ...d.links]} />
          </Fact>
        ) : null}
      </dl>
      <div className="ds-side">
        <Due at={d.due_at} />
        <AskWhere target={target} />
      </div>
    </li>
  );
}

/** 一份还没批的方案，快照里没有对应的待决定。 */
function PlanRow({ plan }: { plan: DashboardPendingPage }) {
  return (
    <li className="ds-row ds-ask" data-ask={plan.id}>
      <span className="ds-state">
        <MarkLabel kind="needs" tone="pending">
          待批方案
        </MarkLabel>
      </span>
      <div className="ds-main">
        <h4 className="ds-title">{plan.title}</h4>
        {plan.approval ? <ApprovalChips approval={plan.approval} /> : null}
        {plan.approval?.target ? <p className="ds-text">{plan.approval.target}</p> : null}
      </div>
      <div className="ds-side">
        <AskWhere target={{ id: plan.id, answered: false }} />
      </div>
    </li>
  );
}

/** 待阅的汇报：看过就行，不算等你定的。 */
export function ReportsLine({ reports }: { reports: readonly DashboardPendingPage[] }) {
  const { spaceId } = useDashboard();
  if (reports.length === 0) return null;
  const to = reports.length === 1 ? pageHref(reports[0]!.id) : spaceHref(spaceId, { kind: 'all' }, 'pending', 'report');
  return (
    <p className="ds-reports">
      还有 {reports.length} 份汇报待阅
      <Link to={to}>去看</Link>
    </p>
  );
}

/** 几件等你定的事：待决定、待批的方案、等你的任务，各用各的行。 */
export function AskList({ asks, rows }: { asks: readonly Ask[]; rows: TaskRows }) {
  return (
    <ul className="ds-list">
      {asks.map((a) => {
        const key = `${a.kind}:${a.id}`;
        if (a.kind === 'decision') return <DecisionRow key={key} ask={a} />;
        return a.kind === 'plan' ? <PlanRow key={key} plan={a.plan} /> : <TaskRow key={key} task={a.task} rows={rows} />;
      })}
    </ul>
  );
}

/* ---------------- 动态 ---------------- */

function EventRow({ event: e, refs, showProject }: { event: DashboardEvent; refs: EventFeed['refs']; showProject: boolean }) {
  const { model, href } = useDashboard();
  const task = e.task_id === null ? undefined : model.tasks.get(e.task_id);
  const project = ownerProject(e, model.byId);
  return (
    <li className={`ds-event${Object.hasOwn(EVENT_KIND_LABEL, e.kind) ? ` k-${e.kind}` : ''}`} data-event={e.id}>
      <time className="ds-clock" dateTime={e.at} title={`${bjDateTime(e.at)}（北京时间）`}>
        {bjClock(e.at)}
      </time>
      <span className="ds-dot" aria-hidden="true" />
      <div className="ds-main">
        <p className="ds-title">
          <span className="ds-kind">{eventChange(e).word}</span>
          {e.title}
          <UnreadMark section="events" id={e.id} />
        </p>
        {e.detail ? <p className="ds-text">{e.detail}</p> : null}
      </div>
      {(showProject && project !== null) || task || e.links.length + e.evidence.length > 0 ? (
        <div className="ds-meta">
          {showProject && project !== null ? <ProjectName id={project} /> : null}
          {task ? (
            <Link className="ds-of" to={href({ view: 'tasks', task: task.id })}>
              {task.title}
            </Link>
          ) : null}
          <Links links={[...e.evidence, ...e.links]} refs={refs} />
        </div>
      ) : null}
    </li>
  );
}

/** 按天分组的动态，新的在前。refs 用来解析它们提到的页面；divider 是「上次看到这里」画在第几条前面。 */
export function EventDays({ events, refs, divider = null, showProject = true }: { events: readonly DashboardEvent[]; refs: EventFeed['refs']; divider?: number | null; showProject?: boolean }) {
  const { state, now } = useDashboard();
  const mark = divider === null ? null : events[divider]?.id;
  const line = (
    <p className="ds-divider" role="separator" aria-label="上次看到这里">
      <span>
        上次看到这里
        {state.read ? (
          <>
            {' · '}
            <Time at={state.read.at} />
          </>
        ) : null}
      </span>
    </p>
  );
  return (
    <div className="ds-days">
      {groupByDay(events).map(({ day, items }) => {
        const cut = items.findIndex((e) => e.id === mark);
        const list = (part: DashboardEvent[]) => (
          <ol className="ds-events">
            {part.map((e) => (
              <EventRow key={e.id} event={e} refs={refs} showProject={showProject} />
            ))}
          </ol>
        );
        return (
          <section key={day} className="ds-day" aria-label={bjDayLabel(day, now)}>
            {cut === 0 ? line : null}
            <h3 className="ds-day-name">
              <DayName day={day} />
            </h3>
            <div>
              {cut > 0 ? (
                <>
                  {list(items.slice(0, cut))}
                  {line}
                  {list(items.slice(cut))}
                </>
              ) : (
                list(items)
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** 动态下面的一行：正在查、没取到（可以重试）、看更早的、到底了。 */
export function FeedFoot({ feed }: { feed: EventFeed }) {
  if (feed.error) {
    return (
      <p className="db-nothing ds-foot" role="alert">
        更早的动态没取到：{feed.error.text}
        <button type="button" className="btn sm" onClick={feed.retry}>
          重试
        </button>
      </p>
    );
  }
  if (feed.searching) {
    return (
      <p className="db-nothing ds-foot" role="status">
        正在查全部历史…
      </p>
    );
  }
  if (feed.hasMore) {
    return (
      <button type="button" className="btn sm ds-more" disabled={feed.loadingMore} onClick={feed.loadMore}>
        {feed.loadingMore ? '正在加载…' : '看更早的'}
      </button>
    );
  }
  return <p className="db-nothing ds-foot">没有更早的了。</p>;
}

/* ---------------- 日程、承诺 ---------------- */

/** 条目的状态词；没写、或者就是待处理时不显示。 */
export function StateWord({ entry }: { entry: DashboardEntry }) {
  if (entry.state === null || (isOpenEntry(entry) && entryWord(entry.state) === '待处理')) return null;
  return <span className="chip">{entryWord(entry.state)}</span>;
}

export function AgendaRow({ slot, showProject = true, withDay = false }: { slot: AgendaSlot; showProject?: boolean; withDay?: boolean }) {
  const { model, now } = useDashboard();
  const e = slot.entry;
  const project = ownerProject(e, model.byId);
  const day = withDay && slot.day && !slot.dated ? `${bjDayLabel(slot.day, now)} ` : '';
  return (
    <li className={`ds-slot${slot.over ? ' is-over' : ''}`} data-agenda={e.id}>
      <p className="ds-slot-when">
        {`${day}${slot.when}` || '没写时间'}
        {slot.running ? <span className="chip rec">进行中</span> : null}
      </p>
      <div className="ds-main">
        <p className="ds-title">
          {e.title}
          <StateWord entry={e} />
          <UnreadMark section="agenda" id={e.id} />
        </p>
        {e.summary ? <p className="ds-text">{e.summary}</p> : null}
        {(showProject && project !== null) || e.links.length + e.evidence.length > 0 ? (
          <div className="ds-meta">
            {showProject && project !== null ? <ProjectName id={project} /> : null}
            <Links links={[...e.links, ...e.evidence]} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

export function CommitmentRow({ entry: c, showProject = true }: { entry: DashboardEntry; showProject?: boolean }) {
  const { model } = useDashboard();
  const open = isOpenEntry(c);
  const project = ownerProject(c, model.byId);
  return (
    <li className={`ds-slot${open ? '' : ' is-over'}`} data-commitment={c.id}>
      <p className="ds-slot-when">
        {open ? c.due_at ? <Due at={c.due_at} /> : <span className="ds-quiet">没写截止</span> : <StateWord entry={c} />}
      </p>
      <div className="ds-main">
        <p className="ds-title">
          {c.title}
          {open ? <StateWord entry={c} /> : null}
          <UnreadMark section="commitments" id={c.id} />
        </p>
        {c.summary ? <p className="ds-text">{c.summary}</p> : null}
        {open && c.next ? (
          <p className="ds-text">
            <span className="db-k">下一步</span>
            {c.next}
          </p>
        ) : null}
        <div className="ds-meta">
          {c.actor ? <span>{c.actor}承诺的</span> : null}
          {showProject && project !== null ? <ProjectName id={project} /> : null}
          <Links links={[...c.links, ...c.evidence]} />
        </div>
      </div>
    </li>
  );
}

/* ---------------- 材料 ---------------- */

/** 一份材料：名称、在哪个网站、出自哪里。 */
export function MaterialRow({ material: m }: { material: Material }) {
  const { state } = useDashboard();
  const { link } = m;
  const inner = link.page !== null || link.url === null;
  const ref = pageRef(state.refs, link.page);
  const where = inner ? (ref ? '本空间的页面' : '页面不在这个空间，打不开') : new URL(link.url!).host;
  const from = m.from.slice(0, 2).join('、') + (m.from.length > 2 ? ` 等 ${m.from.length} 处` : '');
  return (
    <li className="ds-material">
      <p className="ds-title ds-material-name">
        {inner ? (
          <PageLink page={link.page}>{link.label}</PageLink>
        ) : (
          <a href={link.url!} target="_blank" rel="noreferrer noopener">
            {link.label}
          </a>
        )}
        {ref ? <TypeTag type={ref.type} /> : null}
      </p>
      <p className="ds-material-from" title={m.from.join('\n')}>
        {from}
      </p>
      <p className="ds-material-at">
        <span>{where}</span>
        <Time at={m.at} />
      </p>
    </li>
  );
}

export function MaterialList({ materials }: { materials: readonly Material[] }) {
  return <More items={materials} first={8} row={(m) => <MaterialRow key={m.key} material={m} />} />;
}

/** 执行者在筛选里的名字。 */
export const ownerLabel = (owner: string): string => (owner === NO_OWNER ? '没写谁在做' : owner);
