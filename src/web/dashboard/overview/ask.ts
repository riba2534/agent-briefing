/** 概览几块共用：等你定的一件事叫什么、去哪里处理。截止见 shared/dashboard/model.ts 的 askDeadlines。 */
import { projectKey, type Ask } from '../../../shared/dashboard/model';
import { pageHref } from '../../pages/lib/space-view';
import type { DashboardContextValue } from '../context';

/** 要定的是什么：写了原问题的用原问题。 */
export function askTitle(a: Ask): string {
  return a.kind === 'decision' ? (a.entry.question ?? a.entry.title) : a.kind === 'task' ? a.task.title : a.plan.title;
}

export const projectHref = (href: DashboardContextValue['href'], id: string | null) => href({ project: projectKey(id) });

/** 这件事去哪里处理：批阅页；没有页面的任务去看任务；都没有为 null。 */
export function askHref(a: Ask, href: DashboardContextValue['href']): string | null {
  if (a.target) return pageHref(a.target.id);
  return a.kind === 'task' ? href({ view: 'tasks', task: a.id }) : null;
}
