/** 各块里等你定的几件（卡片见 ask-card.tsx），以及待阅的汇报。 */
import { Link } from 'react-router';
import type { Ask, ProjectModel } from '../../../shared/dashboard/model';
import type { DashboardPendingPage } from '../../../shared/dashboard/web';
import { pageHref, spaceHref } from '../../pages/lib/space-view';
import { useDashboard } from '../context';
import { AskCard } from './ask-card';
import { taskDomId, type TaskRows } from './task-rows';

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

export const askKey = (a: Ask): string => `${a.kind}:${a.id}`;

/**
 * 一件等你定的。展开状态记在这一块上（rows）：来了新快照、换了筛选，展开的还是展开的。
 * 等你的任务用任务自己的 id 记，地址里的 ?task= 指着它时照样展开、滚过去。
 */
export function AskItem({ ask, project, rows }: { ask: Ask; project?: ProjectModel; rows: TaskRows }) {
  const task = ask.kind === 'task';
  const key = task ? ask.id : askKey(ask);
  const open = rows.isOpen(key);
  return (
    <AskCard
      ask={ask}
      project={project}
      depth={open ? 'full' : 'brief'}
      expanded={open}
      onToggle={() => rows.toggle(key, !open)}
      className={` ds-ask${task && rows.flash === ask.id ? ' is-target' : ''}`}
      id={task ? taskDomId(ask.id) : undefined}
    />
  );
}

/** 一个项目里等你定的几件：已经在这个项目里，不再写项目名。 */
export function AskList({ asks, rows }: { asks: readonly Ask[]; rows: TaskRows }) {
  return (
    <ul className="ds-list">
      {asks.map((a) => (
        <AskItem key={askKey(a)} ask={a} rows={rows} />
      ))}
    </ul>
  );
}
