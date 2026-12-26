/** 工作台的分块导航：粘在顶栏下面，窄屏横着滑，当前这一块自动露出来。 */
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { projectKey } from '../../shared/dashboard/model';
import { HEALTH_LABEL } from '../../shared/dashboard/types';
import { StatusMark } from '../ui/StatusChip';
import { useDashboard } from './context';
import { HEALTH_MARK } from './parts';
import type { DashboardTab } from './url';

const TABS: readonly { tab: Exclude<DashboardTab, 'custom' | 'project'>; label: string }[] = [
  { tab: 'overview', label: '概览' },
  { tab: 'tasks', label: '任务' },
  { tab: 'timeline', label: '动态' },
  { tab: 'decisions', label: '待决定' },
  { tab: 'schedule', label: '日程与承诺' },
  { tab: 'actions', label: '自动代办' },
  { tab: 'materials', label: '资料' },
  { tab: 'health', label: '系统状态' },
];

export interface DashboardNavProps {
  /** 正在显示的这一块。 */
  shown: DashboardTab;
  /** 点「自定义」：上次没显示出来的话再试一次。 */
  onCustom: () => void;
  /** 右边的一句提醒（很久没核对、没取到新的）；宽屏才显示。 */
  note?: ReactNode;
  /** 浮在导航条下面的东西。 */
  children?: ReactNode;
}

export function DashboardNav({ shown, onCustom, note, children }: DashboardNavProps) {
  const { state, model, query, href } = useDashboard();
  const bar = useRef<HTMLDivElement>(null);
  const project = shown === 'project' ? (model.projects.find((p) => projectKey(p.id) === query.project)?.name ?? '项目') : null;

  useLayoutEffect(() => {
    const el = bar.current;
    const on = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (el && on) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
  }, [shown, project]);

  const needs = model.totals.needsYou;
  const health = state.revision > 0 && state.data.health.state !== 'ok' ? state.data.health.state : null;
  const current = (tab: DashboardTab) => (tab === shown ? ('page' as const) : undefined);

  return (
    <nav className="db-nav" aria-label="工作台分块">
      <div className="seg db-tabs" ref={bar}>
        {state.template ? (
          <Link to={href({ view: 'custom' })} aria-current={current('custom')} onClick={onCustom}>
            自定义
          </Link>
        ) : null}
        {TABS.map(({ tab, label }) => [
          <Link key={tab} to={href({ view: tab })} aria-current={current(tab)}>
            {label}
            {tab === 'decisions' && needs > 0 ? (
              <span className="n hot">
                {needs}
                <span className="sr-only"> 件等你定</span>
              </span>
            ) : null}
            {tab === 'health' && health ? (
              <>
                <StatusMark kind={HEALTH_MARK[health]} />
                <span className="sr-only">{HEALTH_LABEL[health]}</span>
              </>
            ) : null}
          </Link>,
          tab === 'overview' && project ? (
            <Link key="project" to={href({ project: query.project })} aria-current="page" className="db-tab-project">
              <span>{project}</span>
            </Link>
          ) : null,
        ])}
      </div>
      {note ? <p className="db-nav-note">{note}</p> : null}
      {children}
    </nav>
  );
}
