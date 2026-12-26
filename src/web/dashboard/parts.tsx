/**
 * 工作台各块共用的小部件：一块内容的外框（标题、来源取不到的说明、出错只影响这一块）、任务状态、链接、时间。
 * 快照里的文字一律按纯文本显示；链接只有 http(s) 和本空间解析得到的页面，解析不到的只显示文字。
 */
import { Component, type ReactNode } from 'react';
import { Link } from 'react-router';
import { brokenSources, pageRef, PROJECT_LEAD_LABEL, type KindedDeadline, type ProjectLead } from '../../shared/dashboard/model';
import { bjDateTime, bjRelative, deadlineText, dueLabel, spaced } from '../../shared/dashboard/time';
import { HEALTH_LABEL, TASK_STATE_LABEL, type DashboardLink, type DashboardSection, type HealthState, type TaskState } from '../../shared/dashboard/types';
import { pageHref } from '../pages/lib/space-view';
import { MarkLabel, type MarkKind } from '../ui/StatusChip';
import { useDashboard, type DashboardState } from './context';
import '../styles/dashboard.css';

/** 一块内容渲染出错时只换掉这一块，别的照常显示；数据变了（resetKey 变了）再试一次。 */
class BlockBoundary extends Component<{ resetKey: unknown; children: ReactNode }, { failed: boolean; key: unknown }> {
  override state = { failed: false, key: this.props.resetKey };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: { resetKey: unknown }, state: { failed: boolean; key: unknown }) {
    return props.resetKey === state.key ? null : { failed: false, key: props.resetKey };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p className="db-block-failed" role="alert">
        这一块没有显示出来，别的内容不受影响。
        <button type="button" className="link-btn" onClick={() => this.setState({ failed: false })}>
          再试一次
        </button>
      </p>
    );
  }
}

/** 这一节的来源取不到时的一句话；正常时不显示。 */
function SourceNotice({ sections }: { sections: readonly DashboardSection[] }) {
  const { state, now } = useDashboard();
  const lines = sections.flatMap((s) => {
    const fb = state.fallback[s];
    if (fb) return [`${fb.source}暂时取不到，这里是${spaced(bjRelative(fb.checkedAt, now))}核对的内容`];
    return brokenSources(state.data, s).map((x) => `${x.label}暂时取不到，这里可能不全`);
  });
  if (lines.length === 0) return null;
  return (
    <p className="db-source-notice" role="status">
      {[...new Set(lines)].join('；')}
    </p>
  );
}

export interface BlockProps {
  title: string;
  /** 标题旁的数字；不写不显示。 */
  count?: number;
  /** 这一块用到快照的哪几节：来源取不到时在标题下说明。 */
  sections?: readonly DashboardSection[];
  /** 标题右边的链接或按钮。 */
  action?: ReactNode;
  id?: string;
  className?: string;
  children: ReactNode;
}

export function Block({ title, count, sections = [], action, id, className, children }: BlockProps) {
  const { state } = useDashboard();
  return (
    <section className={`db-block${className ? ` ${className}` : ''}`} aria-label={title} id={id}>
      <header className="db-block-head">
        <h2>
          {title}
          {count === undefined ? null : <span className="n">{count}</span>}
        </h2>
        {action}
      </header>
      <SourceNotice sections={sections} />
      <BlockBoundary resetKey={state.revision}>{children}</BlockBoundary>
    </section>
  );
}

/** 没有内容时的一句话（不用空卡片占地方）。 */
export function Nothing({ children }: { children: ReactNode }) {
  return <p className="db-nothing">{children}</p>;
}

const TASK_MARK: Record<TaskState, MarkKind> = {
  discovered: 'idle',
  preparing: 'halo',
  running: 'halo',
  reviewing: 'halo',
  rework: 'conflict',
  waiting: 'idle',
  needs_you: 'needs',
  paused: 'hold',
  delivered: 'done',
  verifying: 'halo',
  done: 'done',
  canceled: 'hold',
};

export function TaskStateMark({ state }: { state: TaskState }) {
  return (
    <MarkLabel kind={TASK_MARK[state]} tone={state === 'needs_you' ? 'pending' : undefined}>
      {TASK_STATE_LABEL[state]}
    </MarkLabel>
  );
}

const LEAD_MARK: Record<ProjectLead, MarkKind> = { needs_you: 'needs', blocked: 'conflict', active: 'halo', waiting: 'idle', delivered: 'done', quiet: 'hold' };

/** 项目现在怎样：等你决定、受阻、在做…… */
export function LeadMark({ lead }: { lead: ProjectLead }) {
  return (
    <MarkLabel kind={LEAD_MARK[lead]} tone={lead === 'needs_you' ? 'pending' : undefined}>
      {PROJECT_LEAD_LABEL[lead]}
    </MarkLabel>
  );
}

/** 系统状态和来源状态的记号，文字见 HEALTH_LABEL。 */
export const HEALTH_MARK: Record<HealthState, MarkKind> = { ok: 'done', warn: 'conflict', error: 'reject', unknown: 'idle' };

export function HealthMark({ state }: { state: HealthState }) {
  return <MarkLabel kind={HEALTH_MARK[state]}>{HEALTH_LABEL[state]}</MarkLabel>;
}

/** 上次标已读之后新出现或变过。 */
export function UnreadMark({ section, id }: { section: DashboardSection; id: string }) {
  const { isUnread } = useDashboard();
  return isUnread(section, id) ? <span className="db-new">新</span> : null;
}

/** 本空间的页面：解析得到就是站内链接，解析不到只显示文字。refs 不传时用整份工作台的；翻出来的旧动态用那一页自己带的。 */
export function PageLink({ page, refs, children }: { page: string | null; refs?: DashboardState['refs']; children: ReactNode }) {
  const { state } = useDashboard();
  const ref = pageRef(refs ?? state.refs, page);
  return ref ? <Link to={pageHref(ref.id)}>{children}</Link> : <span>{children}</span>;
}

export function Links({ links, refs }: { links: readonly DashboardLink[]; refs?: DashboardState['refs'] }) {
  if (links.length === 0) return null;
  return (
    <p className="db-links">
      {links.map((l, i) =>
        l.page !== null || l.url === null ? (
          <PageLink key={i} page={l.page} refs={refs}>
            {l.label}
          </PageLink>
        ) : (
          <a key={i} href={l.url} target="_blank" rel="noreferrer noopener">
            {l.label}
          </a>
        ),
      )}
    </p>
  );
}

/** 相对时间，悬停看完整的北京时间。 */
export function Time({ at, className }: { at: string | null; className?: string }) {
  const { now } = useDashboard();
  if (!at) return null;
  return (
    <time className={className} dateTime={at} title={`${bjDateTime(at)}（北京时间）`}>
      {bjRelative(at, now)}
    </time>
  );
}

/** 一个截止：一天内到期用警示色，逾期更重。最晚要本人定的和业务上的截止说法不同，悬停看完整时间。 */
export function DeadlineMark({ deadline: d }: { deadline: KindedDeadline }) {
  const { now } = useDashboard();
  const due = dueLabel(d, now, d.kind === 'decision');
  if (!due) return null;
  return (
    <span className={`db-due${due.overdue ? ' over' : due.soon ? ' soon' : ''}`} title={`${d.kind === 'decision' ? '最晚决定' : '业务截止'}：${deadlineText(d)}（北京时间）`}>
      {due.text}
    </span>
  );
}

/** 只有一个时间的截止（项目、承诺）。 */
export function Due({ at }: { at: string | null }) {
  return at ? <DeadlineMark deadline={{ kind: 'due', at }} /> : null;
}
