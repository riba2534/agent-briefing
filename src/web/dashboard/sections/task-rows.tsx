/** 工作台各块共用的任务行：展开状态、跳到某一条、受阻和在等的说明。 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { blockedText, isOpenTask, ownerProject, waitingText } from '../../../shared/dashboard/model';
import { bjDateTime, elapsedText } from '../../../shared/dashboard/time';
import type { DashboardTask } from '../../../shared/dashboard/types';
import { IconCaretDown } from '../../components/icons';
import { useDashboard } from '../context';
import { Due, Links, TaskStateMark, Time, UnreadMark } from '../parts';
import { AskWhere, TELL_AGENT } from './ask-where';
import { Fact, ProjectName } from './rows';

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
