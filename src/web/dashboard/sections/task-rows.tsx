/** 工作台各块共用的任务行：展开状态、跳到某一条、受阻和在等的说明；一件事有几份交付物时，几份列在它的标题下面。 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { blockedText, deadlinesOf, isOpenTask, projectKey, waitingText } from '../../../shared/dashboard/model';
import { bjDateTime, deadlineText, elapsedText } from '../../../shared/dashboard/time';
import type { DashboardTask, TaskState } from '../../../shared/dashboard/types';
import { IconCaretDown } from '../../components/icons';
import { useDashboard } from '../context';
import { Links, Time, UnreadMark } from '../parts';
import { AskWhere, TELL_AGENT } from './ask-where';
import { decisionOf, homeProject, partsText, verificationsOf, type TaskEntry } from './lib';
import { Fact, Fold, ProjectName } from './rows';
import { DeadlineMarks, PartOf, TaskMark } from './task-mark';
import { VerificationMark } from './verify-rows';
import '../../styles/dashboard-tasks.css';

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
      <TaskMark task={t} />
    </li>
  );
}

/** 收起时就要看到的一句：被谁挡住，或者在等什么、等了多久、下次什么时候核对、等的时候能先做什么。 */
function HoldLine({ task }: { task: DashboardTask }) {
  const { model, now } = useDashboard();
  if (!isOpenTask(task)) return null;
  const blocked = blockedText(task, model.tasks);
  const waiting = blocked && !task.waiting_for ? null : waitingText(task);
  const since = task.waiting_for?.since ?? null;
  const next = task.state === 'waiting' ? task.next_check_at : null;
  const prepare = task.state === 'waiting' ? task.can_prepare : undefined;
  if (!blocked && !waiting && !since && !next && !prepare) return null;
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
      {next ? (
        <span className={late ? 'ds-late' : 'ds-quiet'}>
          {late ? '该核对了，原定 ' : '下次核对 '}
          <Time at={next} />
        </span>
      ) : null}
      {prepare ? (
        <span className="ds-prepare">
          <span className="db-k">可以先做</span>
          {prepare}
        </span>
      ) : null}
    </span>
  );
}

/** 做完、交付以后才说得上有没有效果。 */
const HANDED_OVER: readonly TaskState[] = ['delivered', 'verifying', 'done'];

/** 交付以后有没有效果的小标记：写该先看的那一条，还有别的写共几条。没有验证记录就什么都不写。 */
function Verdict({ task }: { task: DashboardTask }) {
  const { state } = useDashboard();
  const list = HANDED_OVER.includes(task.state) ? verificationsOf(task.id, state.data.verifications) : [];
  if (list.length === 0) return null;
  return (
    <span className="ds-verdict">
      <span className="db-k">效果</span>
      <VerificationMark state={list[0]!.state} />
      {list.length > 1 ? <span className="ds-quiet">共 {list.length} 条</span> : null}
    </span>
  );
}

/** 在等你、但不是「等你定」里的一件：说清楚它不在那个件数里；有对应的待决定时链过去。放在行的外面，不用展开就点得到。 */
function OwnerNote({ task }: { task: DashboardTask }) {
  const { model, href } = useDashboard();
  const ask = decisionOf(task, model);
  if (!ask) return <p className="ds-task-note">没有单独的待决定，不算在「等你定」的件数里。</p>;
  const link = <Link to={href({ view: 'decisions', project: projectKey(homeProject(ask.entry, model)) })}>{ask.entry.question ?? ask.entry.title}</Link>;
  return (
    <p className="ds-task-note">
      {ask.target?.answered ? '你已经处理过，等 Agent 更新：' : '要你定的在「等你定」里，件数算在那边：'}
      {link}
    </p>
  );
}

const missing = <span className="ds-quiet">没写</span>;

/** 一件事下面各份的小结；没有分成几份的不显示。listed：这里列出来几份，筛掉了一些时说明。 */
function PartsLine({ task, listed }: { task: DashboardTask; listed?: number }) {
  const { model } = useDashboard();
  const parts = model.families.children.get(task.id);
  if (!parts) return null;
  return (
    <span className="ds-parts-sum">
      {partsText(parts, model.tasks)}
      {listed !== undefined && listed < parts.length ? <span className="ds-quiet">，这里列出 {listed} 份</span> : null}
    </span>
  );
}

export interface TaskRowProps {
  task: DashboardTask;
  rows: TaskRows;
  showProject?: boolean;
  /** 列在它属于的那件事下面：不用再写是哪件事的。 */
  nested?: boolean;
  as?: 'li' | 'div';
  /** 下面列出来几份（它自己也是一件事的时候）。 */
  listed?: number;
}

/**
 * 一条任务：收起时看得到状态、走到哪一步、现在怎样、卡在哪、谁在做、多久前更新；展开看上次成果、下一步、依赖和证据。
 * 是哪件事的一份时，成果、下一步、证据、更新时间都只写它自己的，没写就说没写，不拿那件事或别的几份的顶上。
 */
export function TaskRow({ task, rows, showProject = false, nested = false, as: Tag = 'li', listed }: TaskRowProps) {
  const { state, model, href } = useDashboard();
  const ask = task.state === 'needs_you' ? model.asks.find((a) => a.ask.kind === 'task' && a.ask.id === task.id)?.ask : undefined;
  const parent = model.families.parent.get(task.id);
  const none = parent !== undefined || task.deliverable_id !== undefined ? missing : null;
  const deadlines = deadlinesOf(task);
  const verifications = verificationsOf(task.id, state.data.verifications);
  return (
    <Tag className={`ds-task${rows.flash === task.id ? ' is-target' : ''}`} id={taskDomId(task.id)} data-task={task.id} tabIndex={-1}>
      <details open={rows.isOpen(task.id)} onToggle={(e) => rows.toggle(task.id, e.currentTarget.open)}>
        <summary className="ds-row">
          <span className="ds-state">
            <TaskMark task={task} />
            {task.stage ? <span className="ds-stage">{task.stage}</span> : null}
          </span>
          <span className="ds-main">
            <span className="ds-title">
              {task.title}
              <UnreadMark section="tasks" id={task.id} />
            </span>
            {nested ? null : <PartOf task={task} className="ds-part-of" />}
            <PartsLine task={task} listed={listed} />
            {task.summary ? <span className="ds-line">{task.summary}</span> : null}
            <HoldLine task={task} />
            <Verdict task={task} />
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
            {isOpenTask(task) ? <DeadlineMarks deadlines={deadlines} /> : null}
            <Time at={task.updated_at} className="ds-when" />
          </span>
          <IconCaretDown className="ds-caret" />
        </summary>
        <div className="ds-row-more">
          <dl className="ds-facts">
            {parent && !nested ? (
              <Fact label="属于">
                <Link to={href({ view: 'tasks', task: parent.id })}>{parent.title}</Link>
              </Fact>
            ) : null}
            <Fact label="上次成果">{task.last_result ?? none}</Fact>
            {task.next === null ? (
              <Fact label="下一步">{none}</Fact>
            ) : task.summary ? (
              <Fact label="下一步" className="ds-next-more">
                {task.next}
              </Fact>
            ) : null}
            {task.can_prepare && isOpenTask(task) && task.state !== 'waiting' ? <Fact label="可以先做">{task.can_prepare}</Fact> : null}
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
                <ProjectName id={homeProject(task, model)} />
              </Fact>
            ) : null}
            <Fact label="谁在做">{task.owner ?? missing}</Fact>
            {task.state === 'waiting' && task.waiting_kind ? <Fact label="开始等">{task.waiting_for?.since ? bjDateTime(task.waiting_for.since) : missing}</Fact> : null}
            {deadlines.map((d) => (
              <Fact key={d.kind} label={d.kind === 'decision' ? '最晚决定' : '截止'}>
                {deadlineText(d)}
              </Fact>
            ))}
            {task.next_check_at && isOpenTask(task) ? <Fact label="下次核对">{bjDateTime(task.next_check_at)}</Fact> : null}
            <Fact label="更新">{task.updated_at ? bjDateTime(task.updated_at) : none}</Fact>
            {verifications.length > 0 ? (
              <Fact label="效果验证">
                <ul className="ds-deps">
                  {verifications.map((v) => (
                    <li key={v.id} className="ds-dep">
                      <VerificationMark state={v.state} />
                      {v.title}
                    </li>
                  ))}
                </ul>
              </Fact>
            ) : null}
            <Fact label="证据">{task.evidence.length > 0 ? <Links links={task.evidence} /> : none}</Fact>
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
      {task.state === 'waiting' && task.waiting_kind === 'owner' ? <OwnerNote task={task} /> : null}
    </Tag>
  );
}

/** 只当标题的那件事：标题、各份的小结、一句现状。它自己不计数，也不列成一条任务。 */
function FamilyHead({ task, rows, listed, above }: { task: DashboardTask; rows: TaskRows; listed: number; above: boolean }) {
  // 上面已经列过它自己的，地址里的 ?task= 跳到那一条，这里不占同一个 id
  const anchor = above ? {} : { id: taskDomId(task.id), tabIndex: -1 };
  return (
    <div className={`ds-family-head${rows.flash === task.id && !above ? ' is-target' : ''}`} {...anchor}>
      <h4 className="ds-title">
        {task.title}
        <UnreadMark section="tasks" id={task.id} />
      </h4>
      <p className="ds-family-meta">
        <PartsLine task={task} listed={listed} />
        {above ? <span className="ds-quiet">{ABOVE}</span> : isOpenTask(task) ? <DeadlineMarks deadlines={deadlinesOf(task)} /> : null}
      </p>
      {task.summary ? <p className="ds-text">{task.summary}</p> : null}
    </div>
  );
}

const ABOVE = '在上面「等你定的事」里';
const NOTHING_ABOVE: ReadonlySet<string> = new Set();

/** 一件事和它下面的几份；做完的几份收在最后，指着这件事、或者那几份里的一份时展开。 */
function Family({ entry: { task, counted, parts, finished }, rows, above, unfold }: { entry: TaskEntry; rows: TaskRows; above: ReadonlySet<string>; unfold: boolean }) {
  const { query, href } = useDashboard();
  const listed = parts.length + finished.length;
  const list = (tasks: readonly DashboardTask[]) => (
    <ul className="ds-parts" aria-label={`「${task.title}」的各份`}>
      {tasks.map((t) =>
        above.has(t.id) ? (
          <li key={t.id} className="ds-ref">
            <TaskMark task={t} />
            <span className="ds-ref-main">
              <Link to={href({ view: 'tasks', task: t.id })}>{t.title}</Link>
              <span className="ds-quiet">{ABOVE}</span>
            </span>
          </li>
        ) : (
          <TaskRow key={t.id} task={t} rows={rows} nested />
        ),
      )}
    </ul>
  );
  return (
    <li className="ds-family" data-family={task.id}>
      {counted && !above.has(task.id) ? <TaskRow task={task} rows={rows} as="div" listed={listed} /> : <FamilyHead task={task} rows={rows} listed={listed} above={above.has(task.id)} />}
      {parts.length > 0 ? list(parts) : null}
      <Fold label="已完成、已取消" count={finished.length} open={unfold || query.task === task.id || finished.some((t) => t.id === query.task)}>
        {list(finished)}
      </Fold>
    </li>
  );
}

/** 几件事：独立的一条一行，分成几份的带着它的标题。above：在上面别的块里已经列过的，这里只写一句。unfold：收着的几份一开始就展开。 */
export function TaskEntries({ entries, rows, above = NOTHING_ABOVE, unfold = false }: { entries: readonly TaskEntry[]; rows: TaskRows; above?: ReadonlySet<string>; unfold?: boolean }) {
  return (
    <ul className="ds-list">
      {entries.map((e) =>
        e.parts.length + e.finished.length > 0 ? (
          <Family key={e.task.id} entry={e} rows={rows} above={above} unfold={unfold} />
        ) : (
          <TaskRow key={e.task.id} task={e.task} rows={rows} />
        ),
      )}
    </ul>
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
