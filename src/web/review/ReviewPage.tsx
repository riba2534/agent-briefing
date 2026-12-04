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
import { pageHref } from '../pages/lib/space-view';
import { StatusMark } from '../ui/StatusChip';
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

/** 空状态里的线框纸张（页面不存在、无法解析、出错）。 */
function EmptyPaper({ mark }: { mark: 'missing' | 'broken' }) {
  return (
    <svg className="state-art" viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M17 8.5h21l11 11v34a2.5 2.5 0 0 1-2.5 2.5h-29.5a2.5 2.5 0 0 1-2.5-2.5v-42.5a2.5 2.5 0 0 1 2.5-2.5z" />
      <path d="M38 8.5v8.5a2.5 2.5 0 0 0 2.5 2.5h8.5" />
      {mark === 'missing' ? (
        <>
          <path d="M27.5 33a4.5 4.5 0 1 1 6.3 4.1c-1.1.5-1.8 1.5-1.8 2.7v.7" />
          <path d="M32 45.6v.1" />
        </>
      ) : (
        <>
          <path d="M23.5 31h17M23.5 37h11M23.5 43h14" />
        </>
      )}
    </svg>
  );
}

/** 加载中、页面不存在、无权访问、出错：安静的空状态。 */
function StatePad({ art, title, sub, action, busy = false }: { art?: ReactNode; title: string; sub?: string; action?: ReactNode; busy?: boolean }) {
  return (
    <div className="review-page">
      <div className="state-pad" role={busy ? 'status' : undefined}>
        <div className="state-card">
          {art}
          <div className="state-title">{title}</div>
          {sub ? <div className="state-sub">{sub}</div> : null}
          {action ? <div className="acts">{action}</div> : null}
        </div>
      </div>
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
        <StatePad busy art={<StatusMark kind="halo" spin className="state-spin" />} title="加载中…" />
      </AppShell>
    );
  }

  if (state.status === 'error') {
    const err = state.error;
    let title = errorMessage(err);
    let sub: string | undefined = '可能是网络不稳，稍后重试一次。';
    let art: 'missing' | 'broken' = 'broken';
    let action = (
      <button type="button" className="btn" onClick={reload}>
        重试
      </button>
    );
    if (errorCode(err) === 'version_not_found') {
      title = `这个页面没有第 ${v ?? ''} 版。`;
      sub = '可能是链接里的版本号写错了，最新版还在。';
      art = 'missing';
      action = (
        <Link className="btn primary" to={pageHref(pageId)}>
          查看最新版
        </Link>
      );
    } else if (errorStatus(err) === 404) {
      title = '页面不存在，或者你没有权限查看。';
      sub = '检查链接是否完整，或者换成页面所属的账号登录。';
      art = 'missing';
      action = (
        <Link className="btn primary" to="/">
          回到空间列表
        </Link>
      );
    }
    return (
      <AppShell>
        <StatePad art={<EmptyPaper mark={art} />} title={title} sub={sub} action={action} />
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
        <StatePad art={<EmptyPaper mark="broken" />} title="这一版的内容无法解析" sub="请让 Agent 重新发布这一版。" />
      )}
    </AppShell>
  );
}
