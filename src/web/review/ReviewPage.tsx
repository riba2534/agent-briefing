/**
 * 批阅视图路由（/p/:pageId?v=版本号）：加载页面详情、解析 Markdown，交给 ReviewView 渲染。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { parseBriefing } from '../../shared/briefing';
import type { ParsedBriefing } from '../../shared/briefing/types';
import type { PageDetailResponse } from '../../shared/web-api';
import { api, ApiRequestError, errorMessage } from '../api';
import { AppShell } from '../components/AppShell';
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

export default function ReviewPage() {
  const { pageId = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const v = params.get('v');
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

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
      navigate(version === null ? `/p/${encodeURIComponent(pageId)}` : `/p/${encodeURIComponent(pageId)}?v=${version}`);
      // 地址没变（例如正在看的版本刚变成旧版本）时也要重新加载。
      setReloadKey((k) => k + 1);
    },
    [navigate, pageId],
  );

  if (state.status === 'loading') {
    return (
      <AppShell>
        <div className="review-page">
          <div className="state-pad">加载中…</div>
        </div>
      </AppShell>
    );
  }

  if (state.status === 'error') {
    const err = state.error;
    let message = errorMessage(err);
    let action = (
      <button type="button" className="btn" onClick={reload}>
        重试
      </button>
    );
    if (err instanceof ApiRequestError && err.code === 'version_not_found') {
      message = `这个页面没有第 ${v ?? ''} 版。`;
      action = (
        <Link className="btn" to={`/p/${encodeURIComponent(pageId)}`}>
          查看最新版
        </Link>
      );
    } else if (err instanceof ApiRequestError && err.status === 404) {
      message = '页面不存在，或者你没有权限查看。';
      action = (
        <Link className="btn" to="/">
          回到空间列表
        </Link>
      );
    }
    return (
      <AppShell>
        <div className="review-page">
          <div className="state-pad">
            <div>
              <div>{message}</div>
              <div className="acts">{action}</div>
            </div>
          </div>
        </div>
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
        <div className="review-page">
          <div className="state-pad">这一版的内容无法解析，请让 Agent 重新发布。</div>
        </div>
      )}
    </AppShell>
  );
}
