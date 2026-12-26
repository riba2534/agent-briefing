/**
 * 工作台页面（/s/:spaceId/dashboard/:slug）：页头（去待处理、全部页面、历史看板；多久前核对、有没有新变化、「都看过了」、自定义视图）› 分块导航 › 当前这一块。
 * 数据由 useDashboardFeed 每 20 秒增量更新；这里只负责把它放进 context、换块、提示，不改快照里的任何东西。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { buildModel, homeProject, isDashboardStale } from '../../shared/dashboard/model';
import { bjDateTime, bjRelative, elapsedText, spaced } from '../../shared/dashboard/time';
import type { DashboardEntry, DashboardSection, DashboardTask } from '../../shared/dashboard/types';
import type { SpaceDTO } from '../../shared/web-api';
import { errorMessage } from '../api';
import { AppShell } from '../components/AppShell';
import { useApiGet, usePageTitle } from '../components/hooks';
import { IconAlert, IconArrowUp, IconCheck, IconClock, IconClose, IconDashboard } from '../components/icons';
import { EmptyState, LoadError, Loading, SpaceNotReady } from '../components/StateViews';
import { allPagesHref, boardHref, boardName, spaceHref } from '../pages/lib/space-view';
import { useSession } from '../session';
import { useToast } from '../ui/toast';
import { changedItems, foldChanges, type ItemIds } from './changes';
import { DashboardProvider, useDashboard, type DashboardContextValue, type DashboardState } from './context';
import { DashboardNav } from './DashboardNav';
import { isNoDashboard, useDashboardFeed, useServerNow } from './data';
import { dashboardName } from './name';
import { Overview } from './Overview';
import { CHANGES_ID } from './overview/Changes';
import { HoldScroll, useTabScroll } from './scroll';
import { ActionsView } from './sections/ActionsView';
import { DecisionsView } from './sections/DecisionsView';
import { HealthView } from './sections/HealthView';
import { MaterialsView } from './sections/MaterialsView';
import { ProjectDetail } from './sections/ProjectDetail';
import { ScheduleView } from './sections/ScheduleView';
import { TasksView } from './sections/TasksView';
import { TimelineView } from './sections/TimelineView';
import { TemplateFrame } from './template/TemplateFrame';
import { TemplateManager } from './template/TemplateManager';
import { activeTab, dashboardHref, dashboardPath, parseDashboardQuery, type DashboardTab } from './url';
import '../styles/dashboard.css';

export default function DashboardPage() {
  const { spaceId = '', slug } = useParams();
  const { search } = useLocation();
  if (!slug) return <Navigate to={`${dashboardPath(spaceId)}${search}`} replace />;
  return <Dashboard key={`${spaceId}/${slug}`} spaceId={spaceId} slug={slug} />;
}

function Dashboard({ spaceId, slug }: { spaceId: string; slug: string }) {
  const space = useApiGet<{ space: SpaceDTO }>(`/api/web/spaces/${encodeURIComponent(spaceId)}`);
  const { state, clock, error, refresh, markRead } = useDashboardFeed(spaceId, slug);
  const now = useServerNow(clock);
  const spaceData = space.data?.space ?? null;
  const title = dashboardName(slug);
  usePageTitle(spaceData ? `${title} · ${spaceData.name}` : title);

  if (!spaceData) return <SpaceNotReady error={space.error} onRetry={space.reload} />;
  // 打不开时停在这里，给去别处的入口，不自动跳回空间：空间默认就落在工作台，会来回跳
  const exits = (
    <>
      <Link className="btn" to={allPagesHref(spaceId)}>
        全部页面
      </Link>
      <Link className="btn" to={boardHref(spaceId)}>
        {boardName(spaceData.dashboards)}
      </Link>
    </>
  );
  let body: ReactNode;
  if (state && now) {
    body = <DashboardView spaceId={spaceId} dashboards={spaceData.dashboards} state={state} now={now} error={error} onRefresh={refresh} onMarkRead={markRead} />;
  } else if (isNoDashboard(error)) body = <NoDashboard exits={exits} />;
  else if (error) {
    body = (
      <div className="page-pad">
        <LoadError error={error} onRetry={refresh} />
        <div className="db-exits">{exits}</div>
      </div>
    );
  } else body = <Loading block />;
  return <AppShell space={{ id: spaceData.id, name: spaceData.name }}>{body}</AppShell>;
}

/** 还没有工作台：说清怎么才会有。页面照常每 20 秒看一次，发来了就自己出现。 */
export function NoDashboard({ exits }: { exits?: ReactNode }) {
  const { publicUrl } = useSession();
  return (
    <div className="page-pad">
      <EmptyState
        className="is-page"
        icon={<IconDashboard />}
        title="这里还没有工作台"
        actions={
          <>
            <a className="btn" href={`${publicUrl}/agent-guide.md#dashboard`} target="_blank" rel="noreferrer">
              看说明文档
            </a>
            {exits}
          </>
        }
      >
        Agent 发来第一份快照，工作台就会出现在这里，不用刷新。把说明文档发给它，它就知道怎么发。
      </EmptyState>
    </div>
  );
}

function Section({ tab }: { tab: Exclude<DashboardTab, 'custom'> }) {
  switch (tab) {
    case 'overview':
      return <Overview />;
    case 'project':
      return <ProjectDetail />;
    case 'tasks':
      return <TasksView />;
    case 'timeline':
      return <TimelineView />;
    case 'decisions':
      return <DecisionsView />;
    case 'schedule':
      return <ScheduleView />;
    case 'actions':
      return <ActionsView />;
    case 'materials':
      return <MaterialsView />;
    case 'health':
      return <HealthView />;
  }
}

export interface DashboardViewProps {
  spaceId: string;
  /** 空间里的工作台（SpaceDTO.dashboards）：决定看板在这个空间里叫什么。 */
  dashboards?: SpaceDTO['dashboards'];
  state: DashboardState;
  now: Date;
  /** 最近一次取数没成功的原因；这时显示的是上一次取到的内容。 */
  error: unknown;
  onRefresh: () => void;
  onMarkRead: () => Promise<void>;
}

/** 有数据之后的整页。 */
export function DashboardView({ spaceId, dashboards, state, now, error, onRefresh, onMarkRead }: DashboardViewProps) {
  const { slug } = state;
  const { search } = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const query = useMemo(() => parseDashboardQuery(search), [search]);
  const model = useMemo(() => buildModel(state.data, state.refs, state.pending), [state.data, state.refs, state.pending]);
  const stale = isDashboardStale(state.checkedAt, now);
  const isUnread = useMemo(() => {
    const ids = new Map(Object.entries(state.unread).map(([s, list]) => [s, new Set(list)]));
    return (section: DashboardSection, id: string) => ids.get(section)?.has(id) ?? false;
  }, [state.unread]);
  const value = useMemo<DashboardContextValue>(() => {
    const href: DashboardContextValue['href'] = (q) => dashboardHref(spaceId, slug, q);
    return {
      spaceId,
      slug,
      state,
      model,
      now,
      stale,
      query,
      href,
      // 在地址栏现在的条件上改，不用这次渲染时的 query：连着换两个条件时地址先变、页面后画，用旧的会把前一个冲掉
      setQuery: (patch) => navigate(href({ ...parseDashboardQuery(window.location.search), ...patch }), { replace: true }),
      isUnread,
    };
  }, [spaceId, slug, state, model, now, stale, query, navigate, isUnread]);

  // 自定义视图没显示出来：换成概览，说明原因。发了新的一版，或者点「再试一次」，再试
  const [failed, setFailed] = useState<{ version: number; reason: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const failure = failed && failed.version === state.template?.version ? failed : null;
  const retryCustom = () => {
    if (!failure) return;
    setFailed(null);
    setAttempt((n) => n + 1);
  };
  const tab = activeTab(query, state.template !== null);
  const custom = tab === 'custom' && !failure ? state.template : null;
  const shown: DashboardTab = tab === 'custom' && failure ? 'overview' : tab;

  // 打开之后、或上次点提示之后又来的变化。从「还没发过快照」到第一份，不算变化
  const [baseline, setBaseline] = useState(state);
  if (baseline.revision === 0 && state.revision > 0) setBaseline(state);
  const [arrived, unread] = useMemo(() => {
    const count = (ids: ItemIds) => foldChanges(state.data, ids, (x: DashboardTask | DashboardEntry) => homeProject(x, model)).length;
    return [count(changedItems(baseline.data, state.data)), count(state.unread)];
  }, [baseline, state.data, state.unread, model]);

  const content = useRef<HTMLDivElement>(null);
  const key = `${spaceId}/${slug}/${shown}/${shown === 'project' ? query.project : ''}`;
  useTabScroll(key, content, query.task !== null);

  // 点「有 N 处新变化」：滚到概览里的「最近的变化」；正在看别的块时先换到概览
  const [jump, setJump] = useState(false);
  useEffect(() => {
    if (!jump || shown !== 'overview') return;
    setJump(false);
    const el = document.getElementById(CHANGES_ID);
    if (!el) return;
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [jump, shown]);
  const showChanges = () => {
    setBaseline(state);
    setJump(true);
    if (shown !== 'overview') navigate(value.href({ view: 'overview' }));
  };

  // 页头那一行滚出去以后，过时、没取到、有新变化改在导航条上说
  const meta = useRef<HTMLParagraphElement>(null);
  const [away, setAway] = useState(false);
  useEffect(() => {
    // 顶栏盖住的不算看得见
    const covered = document.querySelector<HTMLElement>('.topbar')?.offsetHeight ?? 0;
    const watch = new IntersectionObserver(([e]) => setAway(!e!.isIntersecting), { rootMargin: `-${covered}px 0px 0px 0px` });
    watch.observe(meta.current!);
    return () => watch.disconnect();
  }, []);

  const [managing, setManaging] = useState(false);
  const [marking, setMarking] = useState(false);
  const markAllRead = async () => {
    setMarking(true);
    try {
      await onMarkRead();
      setBaseline(state);
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      setMarking(false);
    }
  };

  return (
    <DashboardProvider value={value}>
      <div className="db-page">
        <header className="db-head">
          <div className="db-head-text">
            <div className="db-head-top">
              <h1>{dashboardName(slug)}</h1>
              <nav className="db-head-links" aria-label="空间里的页面">
                <Link to={spaceHref(spaceId, { kind: 'all' }, 'pending')}>
                  待处理
                  {state.pending.length > 0 ? (
                    <span className="n hot">
                      {state.pending.length}
                      <span className="sr-only"> 份</span>
                    </span>
                  ) : null}
                </Link>
                <Link to={allPagesHref(spaceId)}>全部页面</Link>
                <Link to={boardHref(spaceId)}>{boardName(state.revision > 0 ? [{ slug }] : dashboards)}</Link>
              </nav>
            </div>
            <p className="db-head-meta" ref={meta}>
              {state.checkedAt ? (
                <span className={stale ? 'is-stale' : undefined} title={`${bjDateTime(state.checkedAt)}（北京时间）`}>
                  {spaced(bjRelative(state.checkedAt, now))}核对
                </span>
              ) : (
                <span>还没有核对过</span>
              )}
              {arrived > 0 ? (
                <span role="status">
                  <button type="button" className="db-head-arrived" onClick={showChanges}>
                    有 {arrived} 处新变化
                  </button>
                </span>
              ) : state.read === null ? null : unread > 0 ? (
                <span className="db-head-new">上次看过之后有 {unread} 处变化</span>
              ) : (
                <span>上次看过之后没有新变化</span>
              )}
            </p>
          </div>
          <div className="db-head-acts">
            <div className="db-head-btns">
              <button type="button" className="btn sm ghost" onClick={() => setManaging(true)}>
                自定义视图
              </button>
              {state.revision > 0 ? (
                <button type="button" className="btn sm" disabled={marking || (state.read !== null && unread === 0)} onClick={() => void markAllRead()}>
                  <IconCheck /> 都看过了
                </button>
              ) : null}
            </div>
            {state.revision > 0 ? <p className="db-head-hint">{state.read === null ? '点一次，之后的变化会标「新」。' : ''}只记你看到哪里，不代表同意任何事</p> : null}
          </div>
        </header>

        <DashboardNav
          shown={shown}
          onCustom={retryCustom}
          note={!away ? null : stale ? `已经 ${ageText(state, now)}没有核对` : error ? '没能取到新的内容' : null}
        >
          {arrived > 0 && away ? (
            <div className="db-arrived" role="status">
              <button type="button" className="db-arrived-go" onClick={showChanges}>
                <IconArrowUp />有 {arrived} 处新变化
              </button>
              <button type="button" className="db-arrived-close" aria-label="不看这个提示" onClick={() => setBaseline(state)}>
                <IconClose />
              </button>
            </div>
          ) : null}
        </DashboardNav>

        <div className="db-content" ref={content}>
          <HoldScroll view={key} stamp={`${state.revision} ${stale} ${Boolean(error)}`}>
            <Notices onRetry={onRefresh} error={error} />
            {tab === 'custom' && failure ? (
              <div className="banner revise" role="status">
                <span className="ico">
                  <IconAlert />
                </span>
                <div className="grow">自定义视图没有显示出来：{failure.reason}。先用默认视图。</div>
                <div className="acts">
                  <button type="button" className="btn sm" onClick={retryCustom}>
                    再试一次
                  </button>
                </div>
              </div>
            ) : null}
            {custom ? (
              <TemplateFrame
                key={`${custom.version}-${attempt}`}
                template={custom}
                onFailed={(reason) => setFailed({ version: custom.version, reason: reason.replace(/[。.]$/, '') })}
              />
            ) : (
              <Section tab={shown === 'custom' ? 'overview' : shown} />
            )}
          </HoldScroll>
        </div>
      </div>
      {managing ? <TemplateManager onClose={() => setManaging(false)} onChanged={onRefresh} /> : null}
    </DashboardProvider>
  );
}

/** 顶部的提示：太久没核对、最近一次没取到。两件事同时发生时合成一条。 */
export function Notices({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { state, stale, now } = useDashboard();
  if (!stale && !error) return null;
  return (
    <div className="banner revise" role="status">
      <span className="ico">{error ? <IconAlert /> : <IconClock />}</span>
      <div className="grow">
        <b>
          {stale
            ? `已经 ${ageText(state, now)}没有核对，内容可能过时`
            : `没能取到新的内容${state.checkedAt ? `，下面是${spaced(bjRelative(state.checkedAt, now))}核对的` : ''}`}
        </b>
        <div className="sub">{error ? `${errorMessage(error)}。会自动重试。` : 'Agent 可能停了，或者没连上。它下次核对后这条提示会自己消失。'}</div>
      </div>
      {error ? (
        <div className="acts">
          <button type="button" className="btn sm" onClick={onRetry}>
            现在重试
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** 多久没核对：「23 分钟」。 */
function ageText(state: DashboardState, now: Date): string {
  return state.checkedAt ? elapsedText(now.getTime() - Date.parse(state.checkedAt)) : '';
}
