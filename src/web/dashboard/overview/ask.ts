/** 项目的地址，和等你定的一件事去哪里处理。它叫什么、什么时候截止见 shared/dashboard/model.ts。 */
import { projectKey, type Ask } from '../../../shared/dashboard/model';
import { pageHref } from '../../pages/lib/space-view';
import type { DashboardContextValue } from '../context';

export const projectHref = (href: DashboardContextValue['href'], id: string | null) => href({ project: projectKey(id) });

/** 这件事去哪里处理：批阅页；没有页面的任务去看任务；都没有为 null。 */
export function askHref(a: Ask, href: DashboardContextValue['href']): string | null {
  if (a.target) return pageHref(a.target.id);
  return a.kind === 'task' ? href({ view: 'tasks', task: a.id }) : null;
}
