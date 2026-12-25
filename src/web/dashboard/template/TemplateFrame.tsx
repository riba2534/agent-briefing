/**
 * 自定义视图：在沙箱 iframe 里显示发布的（或正在预览的）模板。
 * 和盒子（review/blocks/Box.tsx）同一套隔离：sandbox 只有 allow-scripts，文档是不透明源，读不到页面和登录身份、不能联网。
 * 多出来的是数据：视图打招呼之后，页面把快照发进去（shared/dashboard/bridge.ts），数据变了再发；
 * 视图发回来的只听四种：打招呼、画好了、出错了、想打开什么。规则在 frame.ts。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { BridgeTarget } from '../../../shared/dashboard/bridge';
import type { DashboardTemplateRef } from '../../../shared/dashboard/web';
import { BOX_SANDBOX } from '../../review/blocks/Box';
import type { FollowerClock } from '../../review/blocks/box-height';
import { useOnline } from '../../ui/network';
import { useDashboard } from '../context';
import { createFrameSession, createViewHeight, frameKey, frameSrc, openAction, receive, viewData, type FrameSession } from './frame';
import '../../styles/dashboard-template.css';

export interface TemplateFrameProps {
  template: DashboardTemplateRef;
  /** 没有加载出来或画的时候出错：页面换回默认视图，reason 是一句给人看的原因。 */
  onFailed: (reason: string) => void;
}

export function TemplateFrame({ template, onFailed }: TemplateFrameProps) {
  const { state, href } = useDashboard();
  const navigate = useNavigate();
  const open = (target: BridgeTarget) => {
    const action = openAction(target, state, href);
    if (action?.kind === 'go') void navigate(action.to);
    else if (action) window.open(action.url, '_blank', 'noopener,noreferrer');
  };
  return <SandboxFrame template={template} onFailed={onFailed} onOpen={open} />;
}

const browserClock: FollowerClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

/** 每个视图上一次的高度：切到别的块再回来时先占住这么高，滚动位置不丢。 */
const lastHeights = new Map<string, number>();

export interface SandboxFrameProps extends TemplateFrameProps {
  /** 视图想打开什么（已经确认有用户操作、没有太频繁；目标还没核对）。 */
  onOpen: (target: BridgeTarget) => void;
}

/** 沙箱窗口本身，正式显示和预览共用；换了工作台或换了一版就是新的窗口。 */
export function SandboxFrame(props: SandboxFrameProps) {
  const { spaceId, slug } = useDashboard();
  const id = frameKey(spaceId, slug, props.template.version);
  return <FrameView key={id} id={id} {...props} />;
}

function FrameView({ id, template, onFailed, onOpen }: SandboxFrameProps & { id: string }) {
  const { state, stale, now } = useDashboard();
  const online = useOnline();
  const [shown, setShown] = useState(false);
  const [height, setHeight] = useState(() => lastHeights.get(id));
  const frame = useRef<HTMLIFrameElement>(null);
  const session = useRef<FrameSession | null>(null);

  // 离线、还没显示出来的不放 iframe（放了只会显示浏览器的错误页），联网后再放
  const waiting = !online && !shown;
  const src = useRef<string | null>(null);
  src.current = frameSrc(src.current, template.url, waiting);

  const latest = useRef({ state, stale, now, onFailed, onOpen });
  latest.current = { state, stale, now, onFailed, onOpen };

  // 用 layout effect：iframe 一放上去就开始听，不会漏掉它的第一条消息
  useLayoutEffect(() => {
    if (waiting) return;
    const heights = createViewHeight((h) => {
      lastHeights.set(id, h);
      setHeight(h);
    }, browserClock);
    const s = createFrameSession({
      clock: browserClock,
      // 目标源只能写 '*'：沙箱文档是不透明源，写不出它的源。能这样写是因为：只在这个窗口从 "null" 源打过招呼之后才发；
      // 它要是自己跳走，页面 CSP 的 frame-src 只放行盒子的地址；发的内容里没有空间 id、用户、令牌和接口地址（viewData）
      post: (message) => frame.current?.contentWindow?.postMessage(message, '*'),
      current: () => viewData(latest.current),
      userActive: () => navigator.userActivation?.isActive ?? true,
      onReady: () => {
        setShown(true);
        heights.show();
      },
      onFailed: (reason) => latest.current.onFailed(reason),
      onOpen: (target) => latest.current.onOpen(target),
    });
    session.current = s;
    const onMessage = (e: MessageEvent) => receive(e, frame.current?.contentWindow, { height: heights.report, request: s.request });
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      session.current = null;
      s.dispose();
      heights.dispose();
    };
  }, [id, waiting]);

  useEffect(() => {
    session.current?.changed();
  }, [state.data, state.revision, state.fallback, state.unread, state.refs, stale]);

  return (
    <div className="tpl" data-tpl-state={waiting ? 'offline' : shown ? 'ready' : 'loading'}>
      <div className="tpl-frame">
        {waiting ? null : (
          <iframe
            ref={frame}
            className="tpl-iframe"
            src={src.current ?? undefined}
            sandbox={BOX_SANDBOX}
            referrerPolicy="no-referrer"
            title="自定义视图"
            style={height === undefined ? undefined : { height }}
            onLoad={() => session.current?.loaded()}
          />
        )}
        {shown ? null : (
          <p className="tpl-state" role="status">
            {waiting ? '离线时不加载自定义视图，联网后自动显示' : '正在加载自定义视图…'}
          </p>
        )}
      </div>
      <p className="tpl-note">自定义视图，在隔离的窗口里运行</p>
    </div>
  );
}
