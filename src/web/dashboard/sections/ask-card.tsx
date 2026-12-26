/**
 * 等你定的一件事，概览、「待决定」和项目详情共用：要定什么 › 建议和理由 › 影响、现状 › 去哪里处理；关联任务、依据、授权、完整的截止展开才有。
 * 待决定、等你的任务、待批的方案三种来源，层次一样。没写的不推断：没有建议就说没有，没写的栏不出现。
 * 这里只给去原页面的链接，没有任何同意、批准的按钮；看过、展开都不算同意。
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { askDeadlines, blockedText, waitingText, type Ask, type KindedDeadline, type ProjectModel } from '../../../shared/dashboard/model';
import { bjDateTime, deadlineText } from '../../../shared/dashboard/time';
import type { DashboardEntry, DashboardLink, DashboardTask } from '../../../shared/dashboard/types';
import { IconCaretDown, IconSparkle } from '../../components/icons';
import { ApprovalChips } from '../../live/project';
import { MarkLabel } from '../../ui/StatusChip';
import { useDashboard, type DashboardContextValue } from '../context';
import { askTitle, projectHref } from '../overview/ask';
import { DeadlineMark, Links, TaskStateMark, UnreadMark } from '../parts';
import { AskWhere } from './ask-where';
import { Fact } from './rows';
import '../../styles/dashboard-asks.css';

/** 显示到哪一层：line 只有第一行和标题（概览里件数多时）；brief 加上建议、影响、现状，长的限行数；full 是全文，再加依据、关联任务这些。 */
export type AskDepth = 'line' | 'brief' | 'full';

/** 比这长、或者分了段的，brief 里最窄的那一栏可能放不下，要给展开（各段最多几行见 dashboard-asks.css）。 */
const LONG = 30;
const isLong = (s: string | null | undefined): boolean => !!s && (s.length > LONG || s.includes('\n'));

/** 建议变过：写了上一次的建议，而且和现在的不一样。 */
const isChanged = (d: DashboardEntry): boolean => d.previous_recommendation !== undefined && d.previous_recommendation !== d.recommendation;

function TaskLink({ task, parent }: { task: DashboardTask; parent?: DashboardTask }) {
  const { href } = useDashboard();
  return (
    <span className="ds-dep">
      <Link to={href({ view: 'tasks', task: task.id })}>{task.title}</Link>
      <TaskStateMark state={task.state} />
      {parent ? <span className="ds-quiet">属于「{parent.title}」</span> : null}
    </span>
  );
}

const linksOf = (links: readonly DashboardLink[]): ReactNode => (links.length > 0 ? <Links links={links} /> : null);

/** 展开以后才有的几栏，没内容的不在里面；一栏都没有、字也不长时，就不用给展开按钮。 */
function moreFacts(ask: Ask, deadlines: readonly KindedDeadline[], { model, href }: DashboardContextValue): [label: string, value: ReactNode][] {
  if (ask.kind === 'plan') return [];
  const x = ask.kind === 'decision' ? ask.entry : ask.task;
  const own: [string, ReactNode][] = [];
  if (ask.kind === 'decision') {
    const { entry: d, covers } = ask;
    const task = d.task_id === null ? undefined : model.tasks.get(d.task_id);
    own.push(
      ['关联任务', task ? <TaskLink task={task} parent={model.families.parent.get(task.id)} /> : null],
      [
        '同时在等你',
        covers.length > 0 ? (
          <ul className="ds-deps">
            {covers.map((t) => (
              <li key={t.id}>
                <TaskLink task={t} />
              </li>
            ))}
          </ul>
        ) : null,
      ],
      ['定了以后', d.next],
      ['授权', d.authority],
    );
  } else {
    const { task: t } = ask;
    own.push(
      ['走到哪一步', t.stage],
      ['下一步', t.summary ? t.next : null],
      ['上次成果', t.last_result],
      ['卡在哪', [blockedText(t, model.tasks), waitingText(t)].filter(Boolean).join('；')],
      ['谁在做', t.owner],
      ['任务', <Link to={href({ view: 'tasks', task: t.id })}>在任务里看这一件</Link>],
    );
  }
  own.push(
    // 建议变过的，依据写在对照里
    ['依据', ask.kind === 'decision' && isChanged(ask.entry) ? null : linksOf(x.evidence)],
    ['资料', linksOf(x.links)],
    ...deadlines.map((d): [string, ReactNode] => [d.kind === 'decision' ? '最晚决定' : '业务截止', deadlineText(d)]),
    [
      '下次核对',
      x.next_check_at ? (
        <>
          {bjDateTime(x.next_check_at)}
          <span className="ds-quiet">（Agent 自己再核对一次，不是截止）</span>
        </>
      ) : null,
    ],
  );
  return own.filter(([, v]) => v !== null && v !== undefined && v !== '');
}

/** 没有建议时说的话：写了为什么给不出就写出来，什么都没写也说一声。 */
const noAdvice = (d: DashboardEntry): string => (d.reason ? `还没有建议：${d.reason}` : '发布方没写建议');

/** 建议、理由、影响。变过的先标出来，展开以后换成对照。 */
function Advice({ entry: d, full }: { entry: DashboardEntry; full: boolean }) {
  const changed = isChanged(d);
  const mark = changed ? <span className="db-new">建议变了</span> : null;
  if (full && changed) {
    return (
      <>
        {mark}
        <dl className="ds-facts db-need-change">
          <Fact label="原来建议" className="is-was">
            {d.previous_recommendation}
          </Fact>
          <div className="ds-fact db-need-rec">
            <dt className="db-rec-k">
              <IconSparkle />
              现在建议
            </dt>
            <dd>{d.recommendation ?? <span className="db-need-none">{noAdvice(d)}</span>}</dd>
          </div>
          {d.recommendation ? <Fact label="理由">{d.reason}</Fact> : null}
          <Fact label="为什么改">{d.change_reason ?? <span className="ds-quiet">没写为什么改</span>}</Fact>
          <Fact label="代价">{d.impact}</Fact>
          <Fact label="证据">{linksOf(d.evidence)}</Fact>
        </dl>
      </>
    );
  }
  return (
    <>
      {d.recommendation ? (
        <p className="db-need-rec">
          <span className="db-rec-k">
            <IconSparkle />
            建议
          </span>
          {mark}
          {d.recommendation}
        </p>
      ) : (
        <p className="db-need-none">
          {mark}
          {noAdvice(d)}
        </p>
      )}
      {d.recommendation && d.reason ? (
        <p className="db-need-text">
          <span className="db-k">理由</span>
          {d.reason}
        </p>
      ) : null}
      {d.impact ? (
        <p className="db-need-text">
          <span className="db-k">影响</span>
          {d.impact}
        </p>
      ) : null}
    </>
  );
}

export interface AskCardProps {
  ask: Ask;
  /** 第一行写的项目；已经在项目详情里就不写。 */
  project?: ProjectModel;
  depth: AskDepth;
  /** 展开按钮现在是不是「收起」。 */
  expanded: boolean;
  onToggle: () => void;
  className?: string;
  /** 能从地址跳过来的那一条。 */
  id?: string;
}

export function AskCard({ ask, project, depth, expanded, onToggle, className = '', id }: AskCardProps) {
  const dashboard = useDashboard();
  const { model, href } = dashboard;
  const entry = ask.kind === 'decision' ? ask.entry : null;
  const task = ask.kind === 'task' ? ask.task : null;
  const approval = ask.kind === 'plan' ? ask.plan.approval : null;
  const title = askTitle(ask);
  const about = entry && entry.title !== title ? entry.title : null;
  // 等你的任务没写现状时，先看下一步
  const [nowLabel, now] = entry ? ['现状', entry.summary] : task?.summary ? ['现状', task.summary] : ['下一步', task?.next];
  const full = depth === 'full';
  const deadlines = askDeadlines(ask, model.tasks);
  const facts = moreFacts(ask, deadlines, dashboard);
  const more = facts.length > 0 || (entry !== null && isChanged(entry)) || [title, about, now, entry?.recommendation, entry?.reason, entry?.impact, approval?.target].some(isLong);
  // 只有标题和去处，点开也没有更多可看的：概览里手机以外不给展开按钮
  const bare = ask.kind === 'plan' && !approval;
  const label = expanded ? '收起' : depth === 'line' ? (entry?.recommendation || entry?.impact ? '建议和影响' : '详情') : '展开';
  return (
    <li
      className={`db-need${className}${depth === 'line' ? '' : ' is-open'}${full ? ' is-full' : ''}${bare ? ' is-bare' : ''}`}
      {...{ [task ? 'data-task' : 'data-ask']: ask.id }}
      {...(id === undefined ? {} : { id, tabIndex: -1 })}
    >
      <div className="db-need-main">
        <div className="db-need-from">
          {project ? (
            <>
              <Link to={projectHref(href, project.id)}>{project.name}</Link>
              {/* 手机上收起时整行都是展开，项目名不当链接 */}
              <span className="db-need-project">{project.name}</span>
            </>
          ) : null}
          <span className="db-need-tags">
            {ask.target?.answered ? <MarkLabel kind="done">已处理</MarkLabel> : entry ? null : <span className="chip db-need-kind">{task ? '等你的任务' : '待批方案'}</span>}
            {entry?.is_focus ? <span className="chip outline">本期重点</span> : null}
            {ask.kind === 'plan' ? null : <UnreadMark section={entry ? 'decisions' : 'tasks'} id={ask.id} />}
            {deadlines.map((d) => (
              <DeadlineMark key={d.kind} deadline={d} />
            ))}
          </span>
        </div>
        <h3>{title}</h3>
        {about ? <p className="db-need-about">关于：{about}</p> : null}
      </div>
      {entry || approval ? (
        <div className="db-need-advice">
          {entry ? <Advice entry={entry} full={full} /> : null}
          {approval ? <ApprovalChips approval={approval} /> : null}
          {approval?.target ? <p className="db-need-text">{approval.target}</p> : null}
        </div>
      ) : null}
      {now ? (
        <p className="db-need-text db-need-now">
          <span className="db-k">{nowLabel}</span>
          {now}
        </p>
      ) : null}
      <div className="db-need-side">
        <div className="db-need-go">
          <AskWhere target={ask.target} />
        </div>
        {more || expanded || depth === 'line' ? (
          <button type="button" className="db-need-toggle" aria-expanded={expanded} aria-label={`${label}：${title}`} onClick={onToggle}>
            <span>{label}</span>
            <IconCaretDown />
          </button>
        ) : null}
      </div>
      {full && facts.length > 0 ? (
        <dl className="ds-facts db-need-more">
          {facts.map(([k, v]) => (
            <Fact key={k} label={k}>
              {v}
            </Fact>
          ))}
        </dl>
      ) : null}
    </li>
  );
}
