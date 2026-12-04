/**
 * 批阅视图路由（/p/:pageId?v=版本号）：加载页面详情、解析 Markdown，交给 ReviewView 渲染。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { parseBriefing } from '../../shared/briefing';
import type { ParsedBriefing } from '../../shared/briefing/types';
import type { PageDetailResponse } from '../../shared/web-api';
import { api, errorCode, errorMessage, errorStatus } from '../api';
import { AppShell } from '../components/AppShell';
import { IconAlert, IconSearch } from '../components/icons';
import { EmptyState, Loading } from '../components/StateViews';
import { pageHref } from '../pages/lib/space-view';
import { ReviewView } from './ReviewView';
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

/** 页面不存在、无权访问、无法解析、出错：通用的整页空状态。missing 是「找不到」，其余按出错处理。 */
function StatePad({ missing = false, title, sub, action }: { missing?: boolean; title: string; sub?: string; action?: ReactNode }) {
  return (
    <div className="page-pad">
      <EmptyState className={missing ? 'is-page' : 'is-page is-error'} icon={missing ? <IconSearch /> : <IconAlert />} title={title} actions={action}>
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

  // 换到另一份页面（例如点了「下一份」）时从页面顶部开始
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pageId]);

  useEffect(() => {
    let alive = true;
    setState({ status: 'loading' });
    const query = v ? `?version=${encodeURIComponent(v)}` : '';
    api<PageDetailResponse>('GET', `/api/web/pages/${encodeURIComponent(pageId)}${query}`)
      .then((data) => alive && setState({ status: 'ready', data }))
      .catch((error: unknown) => alive && setState({ status: 'error', error }));
    return () => {
      alive = false;
    };
  }, [pageId, v, reloadKey]);

  const data = state.status === 'ready' ? state.data : null;
  const parsed = useMemo(() => (data ? safeParse(data.version.source) : null), [data]);

  useEffect(() => {
    const title = parsed?.frontMatter?.title || data?.page.title;
    if (title) document.title = `${title} · Agent Briefing`;
  }, [parsed, data]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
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
    const err = state.error;
    let title = errorMessage(err);
    // 只有连不上或服务端出错时才提示重试；403 之类重试也没用，只显示错误本身
    const status = errorStatus(err);
    let sub: string | undefined = status === null || status >= 500 ? '可能是网络不稳或服务暂时出错，稍后重试一次。' : undefined;
    let missing = false;
    let action = (
      <button type="button" className="btn" onClick={reload}>
        重试
      </button>
    );
    if (errorCode(err) === 'version_not_found') {
      title = `这个页面没有第 ${v ?? ''} 版。`;
      sub = '可能是链接里的版本号写错了，最新版还在。';
      missing = true;
      action = (
        <Link className="btn primary" to={pageHref(pageId)}>
          查看最新版
        </Link>
      );
    } else if (errorStatus(err) === 404) {
      title = '页面不存在，或者你没有权限查看。';
      sub = '检查链接是否完整，或者换成页面所属的账号登录。';
      missing = true;
      action = (
        <Link className="btn primary" to="/">
          回到空间列表
        </Link>
      );
    }
    return (
      <AppShell>
        <StatePad missing={missing} title={title} sub={sub} action={action} />
      </AppShell>
    );
  }

  const { data: detail } = state;
  return (
    <AppShell space={detail.page.space}>
      {parsed ? (
        <ReviewView
          key={`${detail.page.id}:${detail.version.version}:${reloadKey}`}
          data={detail}
          parsed={parsed}
          onReload={reload}
          onGoVersion={goVersion}
        />
      ) : (
        <StatePad title="这一版的内容无法解析" sub="请让 Agent 重新发布这一版。" />
      )}
    </AppShell>
  );
}
