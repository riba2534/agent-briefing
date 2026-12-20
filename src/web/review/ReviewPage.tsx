/**
 * 批阅视图路由（/p/:pageId?v=版本号）：加载页面详情、解析 Markdown，交给 ReviewView 渲染。
 * 回到前台时 ReviewView 重新取详情，经 onFreshDetail 换到这里（不显示整页加载，见 ReviewView 的 refreshDetail）。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { parseBriefing } from '../../shared/briefing';
import type { ParsedBriefing } from '../../shared/briefing/types';
import type { PageDetailResponse } from '../../shared/web-api';
import { api } from '../api';
import { AppShell } from '../components/AppShell';
import { IconAlert, IconSearch } from '../components/icons';
import { EmptyState, Loading } from '../components/StateViews';
import { pageHref } from '../pages/lib/space-view';
import { isNetworkError, useReconnect } from '../ui/network';
import type { SubmittedPage } from './advance';
import { loadErrorView, type LoadErrorKind } from './load-error';
import { FROM_QUEUE } from './PageQueue';
import { ReviewView } from './ReviewView';
import { ItemBar } from '../live/ItemBar';
import { ApprovalBar } from '../live/project';
import { LiveView } from '../live/LiveView';
import { BoxScope } from './blocks/Box';
import { detailMatchesRoute, liveDetailPath } from '../live/refetch';
import '../styles/review.css';

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; data: PageDetailResponse }
  | { status: 'error'; error: unknown };

function safeParse(source: string): ParsedBriefing | null {
  try {
    return parseBriefing(source);
  } catch {
    return null;
  }
}

/** 页面不存在、无权访问、无法解析、断网、出错：通用的整页空状态。找不到用放大镜，断网不按出错标红。 */
function StatePad({ kind = 'error', title, sub, action }: { kind?: LoadErrorKind; title: string; sub?: string; action?: ReactNode }) {
  const missing = kind === 'not-found' || kind === 'version-missing';
  return (
    <div className="page-pad">
      <EmptyState className={kind === 'error' ? 'is-page is-error' : 'is-page'} icon={missing ? <IconSearch /> : <IconAlert />} title={title} actions={action}>
        {sub}
      </EmptyState>
    </div>
  );
}

export default function ReviewPage() {
  const { pageId = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const v = params.get('v');
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  /** 提交后自动进入下一份时，已经取回的下一份详情（打开它时直接用，不再请求一次）和刚提交的那一份。 */
  const handoff = useRef<{ detail: PageDetailResponse; from: SubmittedPage } | null>(null);
  /** 这一份是提交上一份后自动进来的：页头下面提示上一份已提交。换页、刷新、切版本后不再显示。 */
  const [advancedFrom, setAdvancedFrom] = useState<SubmittedPage | null>(null);
  /** 回到前台刷新时发现批阅在别处变了、用新详情重建批阅视图的次数（批阅视图的 key 带上它）。 */
  const [rebuilds, setRebuilds] = useState(0);

  // 换到另一份页面（例如点了「下一份」）时从页面顶部开始。在绘制前做，新页面不会先在旧的滚动位置闪一下。
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [pageId]);

  useLayoutEffect(() => {
    const pre = handoff.current;
    handoff.current = null;
    if (pre && pre.detail.page.id === pageId && !v) {
      setAdvancedFrom(pre.from);
      setState({ status: 'ready', data: pre.detail });
      return;
    }
    setAdvancedFrom(null);
    let alive = true;
    setState({ status: 'loading' });
    api<PageDetailResponse>('GET', liveDetailPath(pageId, v))
      .then((data) => alive && setState({ status: 'ready', data }))
      .catch((error: unknown) => alive && setState({ status: 'error', error }));
    return () => {
      alive = false;
    };
  }, [pageId, v, reloadKey]);

  const data = state.status === 'ready' ? state.data : null;
  // 按原文解析：回到前台刷新换上同一版的新详情时原文没变，不重新解析（正文不重画，展开的折叠块、选区都不受影响）
  const source = data?.version.source;
  const parsed = useMemo(() => (source === undefined ? null : safeParse(source)), [source]);

  useEffect(() => {
    const title = parsed?.frontMatter?.title || data?.page.title;
    if (title) document.title = `${title} · Agent Briefing`;
  }, [parsed, data]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  // 打开时没联网（独立窗口里没有刷新按钮）：联网后自动重新加载
  useReconnect(() => {
    if (state.status === 'error' && isNetworkError(state.error)) reload();
  });
  const advance = useCallback(
    (from: SubmittedPage, next: PageDetailResponse) => {
      // 找下一份的这段时间里已经离开了刚提交的那一份（例如按了后退）：不再跳。
      // 看地址栏而不是渲染出来的 pageId：后退的那次路由更新可能还没渲染。
      if (window.location.pathname !== pageHref(from.id)) return false;
      const entry = { detail: next, from };
      handoff.current = entry;
      navigate(pageHref(next.page.id), { state: FROM_QUEUE });
      // 换页被打断（例如同时按了后退）没用上：过一会儿丢掉，之后再打开那一份时照常请求
      window.setTimeout(() => {
        if (handoff.current === entry) handoff.current = null;
      }, 3000);
      return true;
    },
    [navigate],
  );
  const dismissAdvanced = useCallback(() => setAdvancedFrom(null), []);
  const freshDetail = useCallback((detail: PageDetailResponse, rebuild: boolean) => {
    setState({ status: 'ready', data: detail });
    if (rebuild) {
      setRebuilds((n) => n + 1);
      // 重建后不再提示「上一份已提交」（和刷新、切版本一样）
      setAdvancedFrom(null);
    }
  }, []);
  // 活页刷新回来时核对一次：请求在途时机主换了版本、跳到了别的页面，这份详情就不是地址栏上的了，丢掉
  const routeRef = useRef({ pageId, v });
  routeRef.current = { pageId, v };
  const freshLiveDetail = useCallback((detail: PageDetailResponse) => {
    if (detailMatchesRoute(detail, routeRef.current)) setState({ status: 'ready', data: detail });
  }, []);
  const goVersion = useCallback(
    (version: number | null) => {
      navigate(pageHref(pageId, version));
      // 地址没变（例如正在看的版本刚变成旧版本）时也要重新加载。
      setReloadKey((k) => k + 1);
    },
    [navigate, pageId],
  );

  if (state.status === 'loading') {
    return (
      <AppShell>
        <Loading block />
      </AppShell>
    );
  }

  if (state.status === 'error') {
    const view = loadErrorView(state.error, v);
    let action = (
      <button type="button" className="btn" onClick={reload}>
        重试
      </button>
    );
    if (view.kind === 'version-missing') {
      action = (
        <Link className="btn primary" to={pageHref(pageId)}>
          查看最新版
        </Link>
      );
    } else if (view.kind === 'not-found') {
      action = (
        <Link className="btn primary" to="/">
          回到空间列表
        </Link>
      );
    }
    return (
      <AppShell>
        <StatePad kind={view.kind} title={view.title} sub={view.sub} action={action} />
      </AppShell>
    );
  }

  const { data: detail } = state;
  // 页面当前是事项、展示页（活页）：没有批阅，换成阅读视图（旧服务端不返回 live，不会走到这里）
  const live = detail.live ?? null;
  return (
    <AppShell space={detail.page.space}>
      {/* 正文里的盒子（html-box、mermaid、echarts）从这里拿这一版的地址前缀 */}
      <BoxScope key={`${detail.page.id}:${detail.version.version}`} pageId={detail.page.id} version={detail.version.version} box={detail.box}>
        {parsed && live ? (
          <LiveView
            key={`${detail.page.id}:${detail.version.version}:${reloadKey}`}
            data={{ ...detail, live }}
            parsed={parsed}
            onGoVersion={goVersion}
            onFreshDetail={freshLiveDetail}
            requested={v}
          />
        ) : parsed ? (
          <ReviewView
            key={`${detail.page.id}:${detail.version.version}:${reloadKey}:${rebuilds}`}
            data={detail}
            parsed={parsed}
            onReload={reload}
            onGoVersion={goVersion}
            onAdvance={advance}
            advancedFrom={advancedFrom}
            onAdvancedDismiss={dismissAdvanced}
            onFreshDetail={freshDetail}
            itemBar={
              detail.item || parsed.frontMatter?.approval ? (
                <>
                  {detail.item ? <ItemBar card={detail.item} /> : null}
                  {parsed.frontMatter?.approval ? <ApprovalBar approval={parsed.frontMatter.approval} /> : null}
                </>
              ) : undefined
            }
          />
        ) : (
          <StatePad title="这一版的内容无法解析" sub="请让 Agent 重新发布这一版。" />
        )}
      </BoxScope>
    </AppShell>
  );
}
