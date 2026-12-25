/**
 * 自定义视图的 iframe 和页面怎么打交道（TemplateFrame.tsx）：什么时候发数据、什么时候算没显示出来、跳转听不听。
 * iframe 里发来的一切都不可信：来源不对的不看，格式不对的丢掉，跳转要有真实的用户操作而且目标在当前数据里。
 * 纯函数和可注入时钟，测试里不用浏览器。
 */
import { readBoxMessage } from '../../../shared/box';
import {
  allowTarget,
  BRIDGE_TYPE,
  bridgeMeta,
  readBridgeRequest,
  type BridgeData,
  type BridgeMeta,
  type BridgeRequest,
  type BridgeTarget,
} from '../../../shared/dashboard/bridge';
import type { DashboardData } from '../../../shared/dashboard/types';
import { pageHref } from '../../pages/lib/space-view';
import { createHeightFollower, type FollowerClock } from '../../review/blocks/box-height';
import type { DashboardContextValue, DashboardState } from '../context';

/** 从放上 iframe 起，这么久还没触发 load 就算没加载出来。 */
export const LOAD_LIMIT_MS = 20_000;
/** load 之后这么久还没收到 ready 就算没画出来（403、脚本语法错、没回应都是这样）。 */
export const READY_LIMIT_MS = 8000;
/** 两次跳转、两次回应 hello 之间至少隔多久。 */
export const REQUEST_GAP_MS = 1000;
/** 自定义视图整页显示，跟着页面一起滚动，高到这里才在里面滚。 */
export const VIEW_HEIGHT_MAX = 20_000;
/** ready 之后等这么久还没有新的高度，就用画之前报的那个：画完的高度比 ready 晚一帧到，先用旧的页面会跳一下。 */
export const HEIGHT_SETTLE_MS = 200;
/** 一路变高超过 RISE_MAX 次，就停手看一看是不是自己把自己撑高的，见 createViewHeight。 */
export const RISE_MAX = 10;
/** 停手后这么久没有新的高度才算安静。要比慢机器上改完高度到报回来的时间长。 */
export const QUIET_MS = 800;
/** 停手后陆续报新的高度超过这么久，就是内容自己在变：自己撑高的只会报这一次的，带着过渡动画也走不了这么久。 */
export const MOVING_MS = 1200;
/** 试探时把窗口加高几个像素；内容跟着变、又变得不多（ECHO_PX 以内），就是自己把自己撑高的。 */
export const NUDGE_PX = 2;
export const ECHO_PX = 8;

/** 同一个工作台的同一版共用一个窗口；地址里的令牌每次取数都换，不算进来。 */
export function frameKey(spaceId: string, slug: string, version: number): string {
  return `${spaceId}/${slug}/${version}`;
}

/**
 * iframe 用哪个地址：放上去时用当时最新的，之后不跟着换（换了就要重新加载一遍）；离线、还没显示出来时不放 iframe（null），
 * 联网后再放时又用最新的。
 */
export function frameSrc(current: string | null, latest: string, waiting: boolean): string | null {
  return waiting ? null : (current ?? latest);
}

/**
 * 处理一条 message 事件：只认这个 iframe 的窗口（win）发来、源是 "null"（sandbox 的不透明源）的；
 * 格式不对的什么也不做。
 */
export function receive(
  e: Pick<MessageEvent, 'source' | 'origin' | 'data'>,
  win: unknown,
  to: { height: (height: number) => void; request: (r: BridgeRequest) => void },
): void {
  if (!win || e.source !== win || e.origin !== 'null') return;
  const height = readBoxMessage(e.data);
  if (typeof height === 'number') to.height(height);
  const request = readBridgeRequest(e.data);
  if (request) to.request(request);
}

/** 发给视图的内容：快照和说明，没有空间 id、用户、令牌和接口地址。 */
export function viewData({ state, now, stale }: Pick<DashboardContextValue, 'state' | 'now' | 'stale'>): { data: DashboardData; meta: BridgeMeta } {
  const { revision, updatedAt, fallback, unread, refs } = state;
  return { data: state.data, meta: bridgeMeta({ revision, updatedAt, now, stale, fallback, unread, refs }) };
}

/** 视图报错里的文字给人看之前先收拾干净：去掉控制字符和改变文字方向的字符，压成一行，不让它冒充引号外面的话。 */
export function errorReason(message: string): string {
  const text = message
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .replace(/[「」]/g, '"')
    .trim();
  if (!text) return '它的脚本出错了';
  const chars = [...text];
  return `它的脚本出错了：「${chars.length > 80 ? `${chars.slice(0, 80).join('')}…` : text}」`;
}

/* ---------------- 跳转 ---------------- */

export type OpenAction = { kind: 'go'; to: string } | { kind: 'tab'; url: string };

/** 视图要打开的东西换成实际动作；不允许的返回 null。 */
export function openAction(t: BridgeTarget, state: Pick<DashboardState, 'data' | 'refs'>, href: DashboardContextValue['href']): OpenAction | null {
  if (!allowTarget(t, state.data, state.refs)) return null;
  switch (t.kind) {
    case 'view':
      return { kind: 'go', to: href({ view: t.id }) };
    case 'project':
      return { kind: 'go', to: href({ project: t.id }) };
    case 'task':
      return { kind: 'go', to: href({ task: t.id }) };
    case 'page':
      return { kind: 'go', to: pageHref(state.refs[t.id]!.id) };
    case 'url':
      return { kind: 'tab', url: new URL(t.id).href };
  }
}

/* ---------------- 握手、发数据、判失败 ---------------- */

export interface FrameHost {
  clock: FollowerClock;
  /** 往视图里发一条消息。 */
  post: (message: BridgeData) => void;
  /** 现在的数据。 */
  current: () => { data: DashboardData; meta: BridgeMeta };
  /** 用户刚点过或按过键（navigator.userActivation）；浏览器不支持时为 true。 */
  userActive: () => boolean;
  onReady: () => void;
  /** 只调用一次，之后不再收发任何消息。 */
  onFailed: (reason: string) => void;
  onOpen: (target: BridgeTarget) => void;
}

export interface FrameSession {
  /** iframe 触发了 load。 */
  loaded: () => void;
  /** 视图发来一条格式对的消息。 */
  request: (r: BridgeRequest) => void;
  /** 页面的数据可能变了：和上一次发的不一样才发。 */
  changed: () => void;
  dispose: () => void;
}

/** 一个 iframe 从放上去到拿掉。 */
export function createFrameSession(host: FrameHost): FrameSession {
  const { clock } = host;
  let over = false;
  let loads = 0;
  let ready = false;
  let greetedAt = Number.NEGATIVE_INFINITY;
  let openedAt = Number.NEGATIVE_INFINITY;
  let sent: { data: DashboardData; metaText: string } | null = null;

  const fail = (reason: string) => {
    if (over) return;
    over = true;
    clock.clearTimeout(timer);
    host.onFailed(reason);
  };
  let timer = clock.setTimeout(() => fail('等了 20 秒还没有加载出来'), LOAD_LIMIT_MS);

  /** force：视图刚打招呼，手上什么都没有，一定要发。 */
  const send = (force: boolean) => {
    const { data, meta } = host.current();
    // now 一直在变，内容没变时不为它重画；过没过时看 stale，它变了会发
    const { now: _now, ...rest } = meta;
    const metaText = JSON.stringify(rest);
    // 内容没变的节、整份数据都保持同一个对象（data.ts 的 mergeResponse），比引用就够
    const same = sent !== null && sent.metaText === metaText && sent.data === data;
    sent = { data, metaText };
    if (force || !same) host.post({ type: BRIDGE_TYPE, op: 'data', data, meta });
  };

  return {
    loaded() {
      if (over) return;
      loads++;
      if (loads > 1) {
        fail('它自己刷新或跳走了。数据变了会自动发给它，不用刷新');
        return;
      }
      if (ready) return;
      clock.clearTimeout(timer);
      timer = clock.setTimeout(() => fail('加载了但没有画出来，可能是链接过期或者脚本有错'), READY_LIMIT_MS);
    },
    request(r) {
      if (over) return;
      const now = clock.now();
      switch (r.op) {
        case 'hello':
          if (now - greetedAt < REQUEST_GAP_MS) return;
          greetedAt = now;
          send(true);
          return;
        case 'ready':
          if (ready) return;
          ready = true;
          clock.clearTimeout(timer);
          host.onReady();
          return;
        case 'error':
          fail(errorReason(r.message));
          return;
        case 'open':
          if (!host.userActive() || now - openedAt < REQUEST_GAP_MS) return;
          openedAt = now;
          host.onOpen(r.target);
      }
    },
    changed() {
      // 还没打招呼的不发：它打招呼时会拿到那一刻最新的
      if (!over && sent !== null) send(false);
    },
    dispose() {
      over = true;
      clock.clearTimeout(timer);
    },
  };
}

/* ---------------- 高度 ---------------- */

export interface ViewHeight {
  /** 视图报了一个高度。 */
  report: (height: number) => void;
  /** 视图画好了：从现在起跟着它报的高度走；之前报的是空壳子的高度，用了页面会先缩再长。 */
  show: () => void;
  dispose: () => void;
}

/**
 * 样式里写了比窗口还高的 100vh（例如 height: 110vh）时，窗口越高内容越高，跟下去没有尽头；折叠段的展开动画也会一路变高，但那要跟到底。
 * 所以一路变高到一定次数就停手（hold），等它安静下来再用上最新的高度，用完一直没有新的高度就照常跟。用完又高了一截的，
 * 可能是自己撑高的，也可能是机主碰巧又展开了一段：把窗口加高 2 像素试一下，内容跟着变几个像素的是自己撑高的，不再跟（stopped）；
 * 没有变、或者变了很多，是真实的变化，用上它接着看。只看安静以后的结果，不看报得快不快，慢机器上一样。
 * 不再跟之后窗口的高度不变，再报高度就是内容真的变了：没有变高就重新开始跟，变高了用上它，再看一次。onStop：不再跟的那一刻调用。
 */
export function createViewHeight(apply: (height: number) => void, clock: FollowerClock, onStop?: () => void): ViewHeight {
  let shown = false;
  let held: number | null = null;
  let mode: 'follow' | 'hold' | 'stopped' = 'follow';
  /** 现在用的高度，和一路变高了几次。 */
  let last = 0;
  let rises = 0;
  /** 停手期间最新报的高度，和第一次报的时间。 */
  let latest = 0;
  let firstAt: number | null = null;
  /** 停手以来用上过一次最新的高度了：再高一截就要试探。 */
  let used = false;
  /** 试探之前内容的高度；没在试探为 null。 */
  let before: number | null = null;
  /** 等画完的高度、等安静，两个不会同时有。 */
  let timer: unknown;

  const follower = createHeightFollower(
    (height) => {
      rises = height > last ? rises + 1 : 0;
      last = height;
      apply(height);
      if (mode === 'hold' ? before === null : rises > RISE_MAX) hold();
    },
    clock,
    undefined,
    VIEW_HEIGHT_MAX,
  );

  function follow(height: number): void {
    clock.clearTimeout(timer);
    mode = 'follow';
    rises = 0;
    used = false;
    follower.report(height);
  }

  function hold(): void {
    mode = 'hold';
    latest = last;
    firstAt = null;
    before = null;
    waitQuiet();
  }

  /** 停手期间用上最新的高度，接着看。 */
  function useLatest(): void {
    used = true;
    before = null;
    follower.report(latest);
  }

  function waitQuiet(): void {
    clock.clearTimeout(timer);
    timer = clock.setTimeout(quiet, QUIET_MS);
  }

  function quiet(): void {
    if (latest === last) follow(last);
    else if (!used) useLatest();
    else if (before === null) {
      before = latest;
      firstAt = null;
      follower.report(last + NUDGE_PX);
      waitQuiet();
    } else if (latest === before || latest - before > ECHO_PX) useLatest();
    else {
      mode = 'stopped';
      onStop?.();
    }
  }

  function report(raw: number): void {
    const height = Math.min(VIEW_HEIGHT_MAX, raw);
    if (!shown) held = height;
    else if (mode === 'follow') {
      clock.clearTimeout(timer);
      follower.report(height);
    } else if (height <= last) follow(height);
    else {
      if (mode === 'stopped') {
        used = false;
        hold();
      }
      latest = height;
      firstAt ??= clock.now();
      if (clock.now() - firstAt > MOVING_MS) {
        useLatest();
        used = false;
      } else waitQuiet();
    }
  }

  return {
    report,
    show() {
      if (shown) return;
      shown = true;
      if (held === null) return;
      const first = held;
      timer = clock.setTimeout(() => follower.report(first), HEIGHT_SETTLE_MS);
    },
    dispose() {
      clock.clearTimeout(timer);
      follower.dispose();
    },
  };
}
