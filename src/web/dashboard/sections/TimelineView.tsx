/** 动态：全部历史，分出上次看过之后的变化。 */
import { EVENT_KIND_LABEL } from '../../../shared/dashboard/types';
import { useDashboard } from '../context';
import { Block, Nothing } from '../parts';
import type { DashboardQuery } from '../url';
import { useEventFeed } from './feed';
import { dividerIndex, projectKey } from './lib';
import { Choices, EventDays, FeedFoot, NoMatch, ProjectPick, SearchBox, type Choice } from './rows';

export function TimelineView() {
  const { model, query, setQuery, isUnread } = useDashboard();
  const feed = useEventFeed({ project: query.project, kind: query.kind, q: query.q });
  const filtered = !!(query.project || query.kind || query.q);
  const set = (patch: Partial<DashboardQuery>) => setQuery({ view: 'timeline', ...patch });
  const kinds: Choice[] = [{ value: null, label: '全部' }, ...Object.entries(EVENT_KIND_LABEL).map(([value, label]) => ({ value, label }))];
  if (query.kind && !Object.hasOwn(EVENT_KIND_LABEL, query.kind)) kinds.push({ value: query.kind, label: query.kind });
  const projectName = model.projects.find((p) => projectKey(p.id) === query.project)?.name ?? query.project;

  return (
    <Block title="动态" sections={['events']} className="ds-view ds-timeline">
      {feed.events.length === 0 && !filtered ? (
        <Nothing>还没有动态。</Nothing>
      ) : (
        <>
          <div className="ds-filter" role="search">
            <SearchBox label="搜全部动态：标题、说明" value={query.q} onChange={(q) => set({ q })} />
            <ProjectPick value={query.project} onChange={(project) => set({ project })} />
            <Choices label="按种类筛选" value={query.kind} options={kinds} onChange={(kind) => set({ kind })} />
          </div>
          {feed.events.length > 0 ? <EventDays events={feed.events} refs={feed.refs} divider={dividerIndex(feed.events, (id) => isUnread('events', id))} /> : null}
          {feed.events.length === 0 && feed.complete ? (
            <NoMatch
              what="动态"
              by={[query.kind && `种类是${kinds.find((k) => k.value === query.kind)!.label}`, query.project && `项目是${projectName}`, query.q && `文字里有「${query.q}」`]}
              onClear={() => set({ q: '', kind: null, project: null })}
            />
          ) : (
            <FeedFoot feed={feed} />
          )}
        </>
      )}
    </Block>
  );
}
