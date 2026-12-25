/** 资料和历史报告。 */
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { arrivedAt, type PageListItemDTO, type PageListResponse } from '../../../shared/web-api';
import { useApiGet } from '../../components/hooks';
import { Loading, LoadError } from '../../components/StateViews';
import { pageHref, pageListPath, spaceHref } from '../../pages/lib/space-view';
import { StatusChip } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { Block, Nothing, Time } from '../parts';
import { projectKey, projectMaterials } from './lib';
import { MaterialList } from './rows';

/** 历史报告先列最近这么多份，其余去完整列表看。 */
const REPORTS_SHOWN = 20;

export function ReportList({ items }: { items: readonly PageListItemDTO[] }) {
  if (items.length === 0) return <Nothing>这个空间还没有汇报。</Nothing>;
  return (
    <ul className="ds-list">
      {items.slice(0, REPORTS_SHOWN).map((r) => (
        <li key={r.id} className="ds-report" data-report={r.id}>
          <Link className="ds-title" to={pageHref(r.id)}>
            {r.title || '（无标题）'}
          </Link>
          {r.summary ? <p className="ds-text ds-clamp">{r.summary}</p> : null}
          <p className="ds-meta">
            <StatusChip status={r.status} type="report" />
            <Time at={arrivedAt(r)} />
          </p>
        </li>
      ))}
    </ul>
  );
}

function Reports() {
  const { spaceId, state } = useDashboard();
  const all = { kind: 'all' } as const;
  const list = useApiGet<PageListResponse>(pageListPath(spaceId, all, 'all', 'report'));
  const { reload } = list;
  // 工作台有变化时跟着重取：刚发来的汇报也在里面
  const seen = useRef(state.revision);
  useEffect(() => {
    if (seen.current === state.revision) return;
    seen.current = state.revision;
    reload();
  }, [state.revision, reload]);
  const total = list.data?.items.length ?? 0;
  return (
    <Block
      title="历史报告"
      action={
        <Link className="ds-all" to={spaceHref(spaceId, all, 'all', 'report')}>
          {total > REPORTS_SHOWN ? `全部 ${total} 份` : '完整列表'}
        </Link>
      }
    >
      {list.data ? <ReportList items={list.data.items} /> : list.error ? <LoadError compact error={list.error} onRetry={reload} /> : <Loading />}
    </Block>
  );
}

export function MaterialsView() {
  const { state, model, href } = useDashboard();
  const groups = model.projects.map((p) => ({ p, list: projectMaterials(p, state.data, model, state.refs) })).filter((g) => g.list.length > 0);
  return (
    <div className="ds-view ds-split">
      <Block title="资料" count={groups.reduce((n, g) => n + g.list.length, 0)} sections={['projects', 'tasks', 'events', 'decisions', 'actions']}>
        {groups.length === 0 ? <Nothing>还没有附上任何链接。</Nothing> : null}
        {groups.map(({ p, list }) => (
          <section key={projectKey(p.id)} className="ds-group" aria-label={p.name}>
            <header className="ds-group-head">
              <h3>
                <Link to={href({ project: projectKey(p.id) })}>{p.name}</Link>
              </h3>
              <span className="ds-quiet">{list.length} 份</span>
            </header>
            <MaterialList materials={list} />
          </section>
        ))}
      </Block>
      <Reports />
    </div>
  );
}
