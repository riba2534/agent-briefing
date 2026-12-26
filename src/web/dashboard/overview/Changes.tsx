/** 概览里「最近的变化」：上次看过之后的在前，再是更早的几条。 */
import { Link } from 'react-router';
import { homeProject, ownerProject, WORKING_TASKS } from '../../../shared/dashboard/model';
import { EVENT_KIND_LABEL, type DashboardTask } from '../../../shared/dashboard/types';
import { IconCaretRight } from '../../components/icons';
import { eventChange, foldChanges, type Change } from '../changes';
import { useDashboard, type DashboardContextValue } from '../context';
import { Block, Nothing, Time } from '../parts';
import { PartOf } from '../sections/task-mark';
import { projectHref } from './ask';

/** 「最近的变化」这一块的 id：点新变化提示时滚到这里。 */
export const CHANGES_ID = 'changes';

const CHANGES_SHOWN = 8;
/** 单栏时变化只列这么多条（dashboard.css 按同一个数收起）。 */
const CHANGES_NARROW = 3;

export function Changes() {
  const { state, model, href } = useDashboard();
  const fresh = foldChanges(state.data, state.unread, (x) => homeProject(x, model));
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
 * 一处变化点了去哪：有任务的去看任务，等你定的、日程、承诺、效果验证、代办去各自的那一块，其余去项目。
 * 动态是历史，提到的任务、项目可能已经从清单里去掉了：任务不在就去项目，项目也不在就去独立事项。
 */
function changeHref(c: Change, { model, href }: DashboardContextValue): string {
  if (c.section === 'decisions') return href({ view: 'decisions' });
  if (c.taskId !== null && model.tasks.has(c.taskId)) return href({ view: 'tasks', task: c.taskId });
  if (c.section === 'commitments' || c.section === 'agenda' || c.section === 'verifications') return href({ view: 'schedule' });
  if (c.section === 'actions') return href({ view: 'actions' });
  return projectHref(href, ownerProject({ project_id: c.projectId }, model.byId));
}

/** 续办：写着上次交出的成果、现在又回到在做。没写成果的不猜，只说现在的状态。 */
const isAgain = (t: DashboardTask): boolean => t.last_result !== undefined && WORKING_TASKS.includes(t.state);

/**
 * 一条动态之后任务又变了：同一件事只列这条动态（见 foldChanges），所以在这里补一句，免得停在「交付了」。
 */
function sinceThen(c: Change, task: DashboardTask): string | null {
  if (c.section !== 'events') return null;
  if (task.state === 'canceled') return '现在已取消';
  return c.word === EVENT_KIND_LABEL.result && isAgain(task) ? '现在又在做' : null;
}

function ChangeRow({ change: c, isNew }: { change: Change; isNew: boolean }) {
  const ctx = useDashboard();
  const { model } = ctx;
  const task = c.taskId === null ? undefined : model.tasks.get(c.taskId);
  const again = c.section === 'tasks' && task !== undefined && isAgain(task);
  const then = isNew && task ? sinceThen(c, task) : null;
  const project = c.projectId !== null && c.section !== 'projects' ? model.byId.get(c.projectId) : undefined;
  return (
    <li className={`db-change${isNew ? ' is-new' : ''}`}>
      <p className="db-change-top">
        <span className="db-change-word">{again ? '又在做' : c.word}</span>
        {project ? <span className="db-change-from">{project.name}</span> : null}
        <Time at={c.at} className="db-change-at" />
      </p>
      <p className="db-change-title">
        <Link to={changeHref(c, ctx)}>{c.title}</Link>
      </p>
      {task ? <PartOf task={task} className="db-change-of" /> : null}
      {then ? <p className="db-change-then">{then}</p> : null}
      {again ? (
        <p className="db-change-detail">
          <span className="db-k">上次交的</span>
          {task.last_result}
        </p>
      ) : null}
      {c.detail ? <p className="db-change-detail">{c.detail}</p> : null}
    </li>
  );
}
