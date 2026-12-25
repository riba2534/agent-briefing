/** 任务：谁在做什么、做到哪一步，可以筛选和搜索。 */
import { Link } from 'react-router';
import { TASK_STATE_LABEL, type TaskState } from '../../../shared/dashboard/types';
import { useDashboard } from '../context';
import { Block, Nothing } from '../parts';
import type { DashboardQuery } from '../url';
import { filterTasks, projectKey, stateCounts, taskOwners } from './lib';
import { Choices, Fold, NoMatch, ownerLabel, Pick, ProjectPick, SearchBox, TaskList, useTaskRows, type Choice } from './rows';

/** 状态那一排的先后：等你的最前，再按事情往下走的顺序。 */
const STATE_ORDER = ['needs_you', 'running', 'preparing', 'reviewing', 'rework', 'verifying', 'delivered', 'waiting', 'paused', 'discovered', 'done', 'canceled'] as const satisfies readonly TaskState[];

export function TasksView() {
  const { state, model, query, setQuery, href } = useDashboard();
  const rows = useTaskRows();
  const groups = filterTasks(model, query);
  const counts = stateCounts(model, query);
  const shown = groups.reduce((n, g) => n + g.tasks.length, 0);
  const picked = query.state === 'open' ? null : query.state;
  // 换条件时把 ?task= 去掉：它只负责跳过来那一下。view 一起写上，不然只剩 project 时会变成项目详情
  const set = (patch: Partial<DashboardQuery>) => setQuery({ view: 'tasks', task: null, ...patch });
  const clear = () => set({ q: '', state: null, owner: null, project: null });

  if (state.data.tasks.length === 0) {
    return (
      <Block title="任务" sections={['tasks']} className="ds-view">
        <Nothing>现在没有任务。</Nothing>
      </Block>
    );
  }

  const states: Choice[] = [
    { value: null, label: '没做完的', count: counts.open },
    ...STATE_ORDER.filter((s) => (counts.by[s] ?? 0) > 0 || s === picked).map((s) => ({ value: s, label: TASK_STATE_LABEL[s], count: counts.by[s] ?? 0 })),
  ];
  const projectName = model.projects.find((p) => projectKey(p.id) === query.project)?.name ?? query.project;
  return (
    <Block title="任务" count={shown} sections={['tasks']} className="ds-view">
      <div className="ds-filter" role="search">
        <SearchBox label="搜任务：标题、现状、下一步、在等什么" value={query.q} onChange={(q) => set({ q })} />
        <ProjectPick value={query.project} onChange={(project) => set({ project })} />
        <Pick
          label="按谁在做筛选"
          all="所有人在做的"
          value={query.owner}
          options={taskOwners(model.tasks.values()).map((o) => ({ value: o, label: ownerLabel(o) }))}
          onChange={(owner) => set({ owner })}
        />
        <Choices label="按状态筛选" value={picked} options={states} onChange={(s) => set({ state: s as TaskState | null })} />
      </div>
      {query.task && !model.tasks.has(query.task) ? <Nothing>没有找到这条任务，可能已经从清单里去掉了。</Nothing> : null}
      {groups.length === 0 ? (
        <NoMatch
          what="任务"
          by={[picked && `状态是${TASK_STATE_LABEL[picked]}`, query.project && `项目是${projectName}`, query.owner && (query.owner === '-' ? '没写谁在做' : `${query.owner}在做`), query.q && `文字里有「${query.q}」`]}
          onClear={clear}
        />
      ) : null}
      {groups.map(({ project: p, tasks, finished }) => (
        <section key={projectKey(p.id)} className="ds-group" aria-label={p.name}>
          <header className="ds-group-head">
            <h3>
              <Link to={href({ project: projectKey(p.id) })}>{p.name}</Link>
            </h3>
            {p.project?.stage ? <span className="chip">{p.project.stage}</span> : null}
            <span className="ds-quiet">{tasks.length > 0 ? `${tasks.length} 件` : '没有没做完的'}</span>
          </header>
          {tasks.length > 0 ? <TaskList tasks={tasks} rows={rows} /> : null}
          <Fold label="已完成、已取消" count={finished.length} open={query.q !== '' || finished.some((t) => t.id === query.task)}>
            <TaskList tasks={finished} rows={rows} />
          </Fold>
        </section>
      ))}
    </Block>
  );
}
