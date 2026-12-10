/**
 * 盒子（```html-box、```mermaid、```echarts）：Agent 写的内容在一个隔离的小窗口里运行。
 * <iframe sandbox="allow-scripts">（永远没有 allow-same-origin、allow-top-navigation、allow-popups、allow-forms）
 * 加载服务器单独返回的文档（GET /api/box/<令牌>/<块 id>，见 server/box/）：盒子是不透明源，读不到页面和登录身份，也发不出网络请求。
 *
 * 地址前缀（带这一版的令牌）来自页面详情的 box，由 BoxScope 往下传。盒子和页面之间只有一种消息：盒子报自己的内容高度。
 * 这里只认来源就是这个 iframe 的窗口的消息，高度夹在上下限之间再用；不往盒子里发任何消息。
 * 没写 height 时跟着内容长高（最高 BOX_AUTO_HEIGHT_MAX，再高在盒子里滚动），写了就固定那么高。
 * 加载中、加载失败（令牌过期、服务重启、断网）和离线时盖一层占位；失败时「重新加载」先重新取一次页面详情拿新令牌。
 * 旧服务端不给地址前缀时按普通代码块显示。
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { BOX_AUTO_HEIGHT_MAX, BOX_KIND_LABEL, BOX_PLACEHOLDER_HEIGHT } from '../../../shared/briefing/box';
import type { BoxSpec } from '../../../shared/briefing/types';
import { boxUrl, readBoxMessage } from '../../../shared/box';
import type { PageDetailResponse } from '../../../shared/web-api';
import { api } from '../../api';
import { useOnline, useReconnect } from '../../ui/network';
import { NO_QUOTE_ATTR } from '../dom-text';

const nq = { [NO_QUOTE_ATTR]: '' };

/** iframe 的 sandbox：只许运行脚本。不能加 allow-same-origin（盒子就跑在本站的源里了）、allow-top-navigation、allow-popups、allow-forms。 */
export const BOX_SANDBOX = 'allow-scripts';

/** 自动高度的下限：内容是空的也留一条，占位和失败提示放得下。 */
const AUTO_MIN = 32;

/** iframe 触发 load 之后还没收到盒子的第一条消息，再等这么久就算加载失败（403、404、断网时盒子的脚本不会运行）。 */
const READY_GRACE_MS = 1500;

interface BoxAccess {
  /** 地址前缀（BoxAccessDTO.base）；旧服务端没给为 null。 */
  base: string | null;
  /** 重新取一次页面详情，换上新的地址前缀（新令牌）；取不到返回 null。 */
  renew: () => Promise<string | null>;
}

const BoxContext = createContext<BoxAccess | null>(null);

/**
 * 给正文里的盒子提供地址前缀。放在批阅视图和活页视图外面：pageId、version 是正在看的那一版；
 * box 是页面详情里的（回到前台刷新时换上新的；已经加载好的盒子不跟着换，见 BoxFrame）。
 */
export function BoxScope({ pageId, version, box, children }: { pageId: string; version: number; box: PageDetailResponse['box']; children: ReactNode }) {
  const [renewed, setRenewed] = useState<{ from: string | null; base: string } | null>(null);
  const given = box?.base ?? null;
  // 页面详情又给了新的前缀（回到前台刷新）时用它；重新加载拿到的比它新时用重新加载的
  const base = renewed && renewed.from === given ? renewed.base : given;
  const renew = useCallback(async () => {
    const detail = await api<PageDetailResponse>('GET', `/api/web/pages/${encodeURIComponent(pageId)}?version=${version}`);
    const next = detail.box?.base ?? null;
    if (next) setRenewed({ from: given, base: next });
    return next;
  }, [pageId, version, given]);
  return <BoxContext.Provider value={{ base, renew }}>{children}</BoxContext.Provider>;
}

/** 正文里的一个盒子；拿不到地址前缀（旧服务端、不在 BoxScope 里）时用 fallback（普通代码块）。 */
export function BoxBlock({ spec, blockId, fallback }: { spec: BoxSpec; blockId: string; fallback: ReactNode }) {
  const access = useContext(BoxContext);
  if (!access?.base) return <>{fallback}</>;
  return <BoxFrame spec={spec} blockId={blockId} access={access} title={spec.caption ?? BOX_KIND_LABEL[spec.kind]} />;
}

type FrameState = 'loading' | 'ready' | 'failed';

function BoxFrame({ spec, blockId, access, title }: { spec: BoxSpec; blockId: string; access: BoxAccess; title: string }) {
  const online = useOnline();
  // 地址在第一次显示时定下来：之后页面详情换了新令牌，已经加载的盒子不重新加载；只有「重新加载」换地址
  const [src, setSrc] = useState(() => boxUrl(access.base!, blockId));
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<FrameState>('loading');
  const [autoHeight, setAutoHeight] = useState<number | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const heard = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fixed = spec.height;

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      // 只认这个 iframe 的窗口发来的；数据只取高度，别的字段一概不看
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win) return;
      const h = readBoxMessage(e.data);
      if (h === undefined) return;
      heard.current = true;
      clearTimeout(timer.current);
      setState('ready');
      if (h !== null && fixed === null) setAutoHeight(Math.min(BOX_AUTO_HEIGHT_MAX, Math.max(AUTO_MIN, Math.ceil(h))));
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer.current);
    };
  }, [fixed]);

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
    const base = await access.renew().catch(() => null);
    if (base) setSrc(boxUrl(base, blockId));
    setAttempt((n) => n + 1);
  }, [access, blockId]);

  // 断网时加载失败的，联网后自动再试一次
  useReconnect(() => {
    if (state === 'failed') void retry();
  });

  // 离线、还没加载出来的不放 iframe（放了只会显示浏览器的错误页），联网后再放
  const offline = !online && state !== 'ready';
  const height = fixed ?? autoHeight ?? BOX_PLACEHOLDER_HEIGHT;
  return (
    <figure className={`box box-${spec.kind}`} data-box-state={offline ? 'offline' : state}>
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
          <div className={`box-state${offline ? ' box-offline' : ''}`} style={offline ? { height } : undefined} {...nq}>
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
      <figcaption {...nq}>
        {spec.caption ? <span className="box-caption">{spec.caption}</span> : null}
        <span className="box-note">由 Agent 生成，在隔离的窗口里运行</span>
      </figcaption>
    </figure>
  );
}
