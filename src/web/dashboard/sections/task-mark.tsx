/** 任务的状态、截止、它是哪件事的哪一份：任务行、概览的项目卡片共用。 */
import { Link } from 'react-router';
import { waitingLabel, type KindedDeadline } from '../../../shared/dashboard/model';
import type { DashboardTask } from '../../../shared/dashboard/types';
import { MarkLabel } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { DeadlineMark, TaskStateMark } from '../parts';

/** 状态；在等的写明在等谁。在等你的不用琥珀点：那个点只给算进「等你定」的事。 */
export function TaskMark({ task }: { task: DashboardTask }) {
  if (task.state === 'waiting' && task.waiting_kind) return <MarkLabel kind="idle">{waitingLabel(task.waiting_kind)}</MarkLabel>;
  return <TaskStateMark state={task.state} />;
}

/** 属于哪件事；独立一件的不显示。 */
export function PartOf({ task, className }: { task: DashboardTask; className: string }) {
  const parent = useDashboard().model.families.parent.get(task.id);
  return parent ? <span className={className}>属于「{parent.title}」</span> : null;
}

/** 写着的截止都列出来，早的在前；没有就不占地方。 */
export function DeadlineMarks({ deadlines }: { deadlines: readonly KindedDeadline[] }) {
  if (deadlines.length === 0) return null;
  return (
    <span className="ds-dues">
      {deadlines.map((d) => (
        <DeadlineMark key={d.kind} deadline={d} />
      ))}
    </span>
  );
}

/** 别处提到的一件任务：标题链接过去，后面是它现在的状态；part 时写出它属于哪件事。 */
export function TaskRef({ task, part = false }: { task: DashboardTask; part?: boolean }) {
  const { href } = useDashboard();
  return (
    <>
      <Link to={href({ view: 'tasks', task: task.id })}>{task.title}</Link>
      <TaskMark task={task} />
      {part ? <PartOf task={task} className="ds-quiet" /> : null}
    </>
  );
}
