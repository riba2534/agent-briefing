/**
 * 盒子（```html-box、```mermaid、```echarts）：Agent 写的内容在一个隔离的小窗口里运行。
 * <iframe sandbox="allow-scripts">（永远没有 allow-same-origin、allow-top-navigation、allow-popups、allow-forms）
 * 加载服务器单独返回的文档（GET /api/box/<令牌>/<块 id>，见 server/box/）：盒子是不透明源，读不到页面和登录身份，也发不出网络请求。
 *
 * 每个盒子的地址（各带一个只能取它自己的令牌）来自页面详情的 box.urls，由 BoxScope 往下传。
 * 盒子和页面之间只有一种消息：盒子报自己的内容高度。这里只认来源是这个 iframe 的窗口、源是 "null" 的消息，
 * 高度夹在上下限之间、节流后再用，来回跳得太频繁就固定住（box-height.ts）；不往盒子里发任何消息。
 * 没写 height 时跟着内容长高（最高 BOX_AUTO_HEIGHT_MAX，再高在盒子里滚动），写了就固定那么高。
 * 加载中、加载失败（令牌过期、服务重启、断网）和离线时盖一层占位；失败时「重新加载」先重新取一次页面详情拿新令牌。
 * 旧服务端不给地址时按普通代码块显示。
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { BOX_KIND_LABEL, BOX_PLACEHOLDER_HEIGHT } from '../../../shared/briefing/box';
import type { BoxSpec } from '../../../shared/briefing/types';
import type { PageDetailResponse } from '../../../shared/web-api';
import { api } from '../../api';
import { useOnline, useReconnect } from '../../ui/network';
import { NO_QUOTE } from '../dom-text';
import { boxMessageHeight, createHeightFollower, type FollowerClock } from './box-height';

/** iframe 的 sandbox：只许运行脚本。不能加 allow-same-origin（盒子就跑在本站的源里了）、allow-top-navigation、allow-popups、allow-forms。 */
export const BOX_SANDBOX = 'allow-scripts';

/** iframe 触发 load 之后还没收到盒子的第一条消息，再等这么久就算加载失败（403、404、断网时盒子的脚本不会运行）。 */
const READY_GRACE_MS = 1500;

interface BoxAccess {
  /** 每个盒子的地址（BoxAccessDTO.urls：块 id → 地址，每个令牌只能取它自己那一个）；旧服务端没给为 null。 */
  urls: Readonly<Record<string, string>> | null;
  /** 重新取一次页面详情，换上新的地址（新令牌），返回 blockId 这个盒子的新地址；取不到返回 null。 */
  renew: (blockId: string) => Promise<string | null>;
}

const BoxContext = createContext<BoxAccess | null>(null);

const browserClock: FollowerClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

/**
 * 给正文里的盒子提供地址。放在批阅视图和活页视图外面：pageId、version 是正在看的那一版；
 * box 是页面详情里的（回到前台刷新时换上新的；已经加载好的盒子不跟着换，见 BoxFrame）。
 */
export function BoxScope({ pageId, version, box, children }: { pageId: string; version: number; box: PageDetailResponse['box']; children: ReactNode }) {
  const [renewed, setRenewed] = useState<{ from: Record<string, string> | null; urls: Record<string, string> } | null>(null);
  const given = box?.urls ?? null;
  // 页面详情又给了新的地址（回到前台刷新）时用它；重新加载拿到的比它新时用重新加载的
  const urls = renewed && renewed.from === given ? renewed.urls : given;
  const renew = useCallback(
    async (blockId: string) => {
      const detail = await api<PageDetailResponse>('GET', `/api/web/pages/${encodeURIComponent(pageId)}?version=${version}`);
      const next = detail.box?.urls ?? null;
      if (next) setRenewed({ from: given, urls: next });
      return next?.[blockId] ?? null;
    },
    [pageId, version, given],
  );
  return <BoxContext.Provider value={{ urls, renew }}>{children}</BoxContext.Provider>;
}

/** 正文里的一个盒子；拿不到它的地址（旧服务端、不在 BoxScope 里）时用 fallback（普通代码块）。 */
export function BoxBlock({ spec, blockId, fallback }: { spec: BoxSpec; blockId: string; fallback: ReactNode }) {
  const access = useContext(BoxContext);
  const url = access?.urls?.[blockId];
  if (!access || !url) return <>{fallback}</>;
  return <BoxFrame spec={spec} blockId={blockId} url={url} renew={access.renew} title={spec.caption ?? BOX_KIND_LABEL[spec.kind]} />;
}

type FrameState = 'loading' | 'ready' | 'failed';

function BoxFrame({ spec, blockId, url, renew, title }: { spec: BoxSpec; blockId: string; url: string; renew: BoxAccess['renew']; title: string }) {
  const online = useOnline();
  // 地址在第一次显示时定下来：之后页面详情换了新令牌，已经加载的盒子不重新加载；只有「重新加载」换地址
  const [src, setSrc] = useState(url);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<FrameState>('loading');
  const [autoHeight, setAutoHeight] = useState<number | null>(null);
  const [locked, setLocked] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const heard = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fixed = spec.height;

  useEffect(() => {
    // 自动高度：节流，来回跳得太频繁时停止跟随（见 box-height.ts）。重新加载后重新开始
    const follower = fixed === null ? createHeightFollower(setAutoHeight, browserClock, () => setLocked(true)) : null;
    const onMessage = (e: MessageEvent) => {
      // 只认这个 iframe 的窗口、源是 "null" 的消息；数据只取高度，别的字段一概不看
      const h = boxMessageHeight(e, frame.current?.contentWindow);
      if (h === undefined) return;
      heard.current = true;
      clearTimeout(timer.current);
      setState('ready');
      if (h !== null) follower?.report(h);
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      follower?.dispose();
      clearTimeout(timer.current);
    };
  }, [fixed, attempt]);

  const onLoad = () => {
    if (heard.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!heard.current) setState('failed');
    }, READY_GRACE_MS);
  };

  const retry = useCallback(async () => {
    heard.current = false;
    clearTimeout(timer.current);
    setState('loading');
    const next = await renew(blockId).catch(() => null);
    if (next) setSrc(next);
    setAttempt((n) => n + 1);
  }, [renew, blockId]);

  // 断网时加载失败的，联网后自动再试一次
  useReconnect(() => {
    if (state === 'failed') void retry();
  });

  // 离线、还没加载出来的不放 iframe（放了只会显示浏览器的错误页），联网后再放
  const offline = !online && state !== 'ready';
  const height = fixed ?? autoHeight ?? BOX_PLACEHOLDER_HEIGHT;
  return (
    <figure className={`box box-${spec.kind}`} data-box-state={offline ? 'offline' : state} data-box-locked={locked ? '' : undefined}>
      <div className="box-frame">
        {offline ? null : (
          <iframe
            key={attempt}
            ref={frame}
            className="box-iframe"
            src={src}
            sandbox={BOX_SANDBOX}
            loading="lazy"
            referrerPolicy="no-referrer"
            title={title}
            height={height}
            style={{ height }}
            onLoad={onLoad}
          />
        )}
        {offline || state !== 'ready' ? (
          <div className={`box-state${offline ? ' box-offline' : ''}`} style={offline ? { height } : undefined} {...NO_QUOTE}>
            {offline ? (
              <span>离线时不加载这张图，联网后自动显示</span>
            ) : state === 'failed' ? (
              <>
                <span>没有加载出来，可能是链接过期了</span>
                <button type="button" className="btn sm" onClick={() => void retry()}>
                  重新加载
                </button>
              </>
            ) : (
              <span>正在加载…</span>
            )}
          </div>
        ) : null}
      </div>
      <figcaption {...NO_QUOTE}>
        {spec.caption ? <span className="box-caption">{spec.caption}</span> : null}
        <span className="box-note">由 Agent 生成，在隔离的窗口里运行</span>
      </figcaption>
    </figure>
  );
}
