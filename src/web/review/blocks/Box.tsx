/**
 * 盒子（```html-box、```mermaid、```echarts）：Agent 写的内容在一个隔离的小窗口里运行。
 * <iframe sandbox="allow-scripts">（永远没有 allow-same-origin、allow-top-navigation、allow-popups、allow-forms）
 * 加载服务器单独返回的文档（GET /api/box/<令牌>/<块 id>，见 server/box/）：盒子是不透明源，读不到页面和登录身份，也发不出网络请求。
 *
 * 每个盒子的地址（各带一个只能取它自己的令牌）来自页面详情的 box.urls，由 BoxScope 往下传。
 * 盒子和页面之间只有一种消息：盒子报自己的内容高度。这里只认来源是这个 iframe 的窗口、源是 "null" 的消息，
 * 高度夹在上下限之间、节流后再用，来回跳得太频繁就固定住（box-height.ts）；不往盒子里发任何消息。
 * 没写 height 时跟着内容长高（最高 BOX_AUTO_HEIGHT_MAX，再高在盒子里滚动），写了就固定那么高。
 * 加载中、加载失败（令牌过期、服务重启、断网）和离线时盖一层占位。还没加载出来的盒子跟着页面详情换新地址；
 * 失败时「重新加载」先用最新的地址，它就是失败的那个时才重新取页面详情（同一时间只取一次）；联网恢复时用最新的地址重试，不取详情。
 * 旧服务端不给地址时按普通代码块显示。
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { BOX_KIND_LABEL, BOX_PLACEHOLDER_HEIGHT } from '../../../shared/briefing/box';
import type { BoxSpec } from '../../../shared/briefing/types';
import type { PageDetailResponse } from '../../../shared/web-api';
import { api } from '../../api';
import { useOnline, useReconnect } from '../../ui/network';
import { NO_QUOTE } from '../dom-text';
import { boxMessageHeight, createHeightFollower, followsNewUrl, reloadAfterRenew, retryPlan, scopeUrls, type FollowerClock, type RenewedUrls } from './box-height';

/** iframe 的 sandbox：只许运行脚本。不能加 allow-same-origin（盒子就跑在本站的源里了）、allow-top-navigation、allow-popups、allow-forms。 */
export const BOX_SANDBOX = 'allow-scripts';

/** iframe 触发 load 之后还没收到盒子的第一条消息，再等这么久就算加载失败（403、404、断网时盒子的脚本不会运行）。 */
const READY_GRACE_MS = 1500;

/**
 * 在眼前的盒子最多停在「正在加载」这么久，之后算没有加载出来、给「重新加载」。请求一直没有回音、
 * 浏览器不触发 load（Firefox 里断网时就是这样）都不能让盒子无限期停着。
 */
export const LOADING_LIMIT_MS = 20_000;

interface BoxAccess {
  /** 每个盒子的地址（BoxAccessDTO.urls：块 id → 地址，每个令牌只能取它自己那一个）；旧服务端没给为 null。 */
  urls: Readonly<Record<string, string>> | null;
  /** 重新取一次页面详情，换上新的地址（新令牌），返回 blockId 这个盒子的新地址；取不到返回 null。 */
  renew: (blockId: string) => Promise<string | null>;
}

const BoxContext = createContext<BoxAccess | null>(null);

export const browserClock: FollowerClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

/**
 * 给正文里的盒子提供地址。放在批阅视图和活页视图外面：pageId、version 是正在看的那一版；
 * box 是页面详情里的（回到前台刷新时换上新的；已经加载好的盒子不跟着换，见 BoxFrame）。
 */
export function BoxScope({ pageId, version, box, children }: { pageId: string; version: number; box: PageDetailResponse['box']; children: ReactNode }) {
  const [renewed, setRenewed] = useState<RenewedUrls | null>(null);
  const given = box?.urls ?? null;
  // 页面详情又给了新的地址（回到前台刷新）时用它；重新加载拿到的比它新时用重新加载的
  const urls = scopeUrls(given, renewed);
  // 重新取回来时按那一刻的 given 记：请求在途时页面详情可能已经换过一次（回到前台刷新），用发请求时的旧值记下的结果会被丢掉
  const givenRef = useRef(given);
  givenRef.current = given;
  // 同一时间只取一次：几个盒子一起失败、一起点「重新加载」时共用这一次请求。拿到的新地址经 urls 传下去，
  // 还没加载出来的盒子都会跟着换（见 BoxFrame），所以一次就够
  const inflight = useRef<Promise<Record<string, string> | null> | null>(null);
  const renew = useCallback(
    async (blockId: string) => {
      inflight.current ??= api<PageDetailResponse>('GET', `/api/web/pages/${encodeURIComponent(pageId)}?version=${version}`)
        .then((detail) => {
          const next = detail.box?.urls ?? null;
          if (next) setRenewed({ from: givenRef.current, urls: next });
          return next;
        })
        .finally(() => {
          inflight.current = null;
        });
      return (await inflight.current)?.[blockId] ?? null;
    },
    [pageId, version],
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
  // 正在用的地址。已经加载出来的盒子不跟着页面详情换（换了就要重新加载）；还没加载出来的跟着换，见下面的 effect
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

  /** 用 next 这个地址重新加载（iframe 换一个新的）。 */
  // 正在用的地址的最新值：「重新加载」等重取页面详情回来时，要知道这期间盒子是不是已经换过地址了
  const srcRef = useRef(src);
  const reload = useCallback((next: string) => {
    heard.current = false;
    clearTimeout(timer.current);
    setState('loading');
    srcRef.current = next;
    setSrc(next);
    setAttempt((n) => n + 1);
  }, []);

  // 页面详情给了新地址（回到前台刷新、别的盒子重新加载取到了新令牌），这个盒子还没加载出来（懒加载还没轮到、或者失败了）：换成新的。
  // 不然页面开久了、或者中间服务重启过，滚到它时还拿着旧令牌，只会 403
  useEffect(() => {
    if (followsNewUrl(heard.current, src, url)) reload(url);
  }, [url, src, reload]);

  // 「重新加载」：先用当前最新的地址；它就是刚才失败的那个时，才重新取一次页面详情拿新令牌。
  // 取回来以后自己重载这个盒子（不只靠上面的 effect：请求在途时页面详情可能换过，effect 不一定会动），除非盒子已经换过地址
  const retry = useCallback(async () => {
    if (retryPlan(src, url) === 'latest') {
      reload(url);
      return;
    }
    const failed = srcRef.current;
    setState('loading');
    const next = await renew(blockId).catch(() => null);
    const target = reloadAfterRenew(failed, srcRef.current, next);
    if (target !== null) reload(target);
  }, [src, url, renew, blockId, reload]);

  // 兜底：在眼前（离视口 200 像素以内）的盒子停在「正在加载」超过 LOADING_LIMIT_MS 还没有任何结果，就算没有加载出来，给「重新加载」。
  // 不在眼前的懒加载盒子还没开始取，不算
  const figure = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = figure.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver((entries) => setInView(entries.some((e) => e.isIntersecting)), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // 断网时加载失败的，联网后用当前最新的地址再试一次；不每个盒子各取一次页面详情
  useReconnect(() => {
    if (state === 'failed') reload(url);
  });

  // 离线、还没加载出来的不放 iframe（放了只会显示浏览器的错误页），联网后再放
  const offline = !online && state !== 'ready';
  useEffect(() => {
    if (state !== 'loading' || !inView || offline) return;
    const limit = setTimeout(() => {
      if (!heard.current) setState('failed');
    }, LOADING_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [state, inView, offline, attempt]);
  const height = fixed ?? autoHeight ?? BOX_PLACEHOLDER_HEIGHT;
  return (
    <figure ref={figure} className={`box box-${spec.kind}`} data-box-state={offline ? 'offline' : state} data-box-locked={locked ? '' : undefined}>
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
