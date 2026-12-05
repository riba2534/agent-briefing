/**
 * 安装入口（子项 install 实现）：安卓和桌面 Chromium 的「安装」按钮（beforeinstallprompt），
 * iOS / iPadOS Safari 里还没添加到主屏幕时的引导。已经安装（独立窗口里打开）时都不显示。
 *
 * 三个地方用到：头像菜单里的「安装应用」（能一键安装时才有）、空间列表页的引导卡（触屏上、没关掉时）、
 * 用户设置页的「装到手机或平板」卡片（说明当前状态和办法）。Safari 里没法知道是否已经添加过，引导卡可以关掉，
 * 关掉记在这台设备上（DEVICE_STORAGE_PREFIX，退出登录不清）。
 */
import { useId, useState, useSyncExternalStore } from 'react';
import { DEVICE_STORAGE_PREFIX } from '../../shared/pwa';
import { IconClose } from '../components/icons';
import { LogoMark } from '../components/Logo';
import { useInputModality, useStandalone } from '../ui/viewport';
import './install.css';

/* ---------------- beforeinstallprompt ---------------- */

/** Chromium 的 beforeinstallprompt 事件（不在标准 DOM 类型里）。 */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

interface PromptSnapshot {
  /** 手里有一个还没用过的 beforeinstallprompt。 */
  canPrompt: boolean;
  /** 这次打开页面之后装好了（appinstalled）。 */
  installed: boolean;
}

let deferred: BeforeInstallPromptEvent | null = null;
let snapshot: PromptSnapshot = { canPrompt: false, installed: false };
let listening = false;
const listeners = new Set<() => void>();

function update(patch: Partial<PromptSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const l of listeners) l();
}

/** 在 target（页面里就是 window）上收 beforeinstallprompt 和 appinstalled。拆出来是为了测试时换成假的 EventTarget。 */
export function listenForInstall(target: EventTarget): void {
  target.addEventListener('beforeinstallprompt', (e) => {
    // 拦下浏览器自己的安装提示，留给我们的按钮在用户点的时候用
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    update({ canPrompt: true });
  });
  target.addEventListener('appinstalled', () => {
    deferred = null;
    update({ canPrompt: false, installed: true });
  });
}

/** 启动时调用一次（main.tsx，早于 React 渲染）：记下浏览器发来的 beforeinstallprompt 事件，留给安装按钮用。 */
export function captureInstallPrompt(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  listenForInstall(window);
}

/**
 * 弹出浏览器的安装确认。必须在用户点击的处理函数里同步调用（prompt() 要求用户手势）。
 * 一个事件只能 prompt 一次：调用后就丢掉，用户取消了也一样，浏览器之后可能再发一个新的。
 */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const e = deferred;
  if (!e) return 'unavailable';
  deferred = null;
  update({ canPrompt: false });
  try {
    await e.prompt();
    return (await e.userChoice).outcome;
  } catch {
    return 'unavailable';
  }
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function getSnapshot(): PromptSnapshot {
  return snapshot;
}

/** 只给测试用：回到页面刚打开、什么事件都没收到的状态。 */
export function resetInstallForTest(): void {
  deferred = null;
  snapshot = { canPrompt: false, installed: false };
}

/* ---------------- 当前设备能怎么装 ---------------- */

export interface DeviceInfo {
  userAgent: string;
  maxTouchPoints: number;
}

/** iPhone、iPad、iPod。iPadOS 的 Safari 默认用桌面版 UA（Macintosh），靠触摸点数和 Mac 区分。 */
export function isAppleMobile(d: DeviceInfo): boolean {
  if (/\b(iPhone|iPad|iPod)\b/.test(d.userAgent)) return true;
  return /\bMacintosh\b/.test(d.userAgent) && d.maxTouchPoints > 1;
}

/**
 * 是不是 Safari 本身：UA 里有 Version/ 和 Safari/，并且不是套着 WebKit 的其他浏览器和 App 内置浏览器
 * （iOS 上的 Chrome、Firefox、Edge 等各有标记；微信等内置浏览器的 UA 一般没有 Safari/）。
 */
export function isSafari(userAgent: string): boolean {
  if (!/\bVersion\/[\d.]+.*\bSafari\//.test(userAgent)) return false;
  return !/(CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|YaBrowser|GSA\/|DuckDuckGo|Ddg\/|MicroMessenger|QQ\/|MQQBrowser|Weibo|Line\/|FBAN|FBAV|Instagram)/.test(userAgent);
}

/**
 * 安装状态：
 * - standalone：正在独立窗口里（已经装好并从图标打开）
 * - installed：这次在浏览器里刚装好（Chromium 的 appinstalled）
 * - prompt：浏览器给了安装事件，可以一键安装
 * - ios-safari：iPhone、iPad 上的 Safari，按步骤添加到主屏幕
 * - ios-other：iPhone、iPad 上的其他浏览器或 App 内置浏览器
 * - manual：其他（电脑上的浏览器、还没给安装事件的 Chromium、Firefox 等），只能给一般说法
 */
export type InstallState = 'standalone' | 'installed' | 'prompt' | 'ios-safari' | 'ios-other' | 'manual';

export function installState(input: { standalone: boolean; installed: boolean; canPrompt: boolean; device: DeviceInfo }): InstallState {
  if (input.standalone) return 'standalone';
  if (input.installed) return 'installed';
  if (input.canPrompt) return 'prompt';
  if (isAppleMobile(input.device)) return isSafari(input.device.userAgent) ? 'ios-safari' : 'ios-other';
  return 'manual';
}

function currentDevice(): DeviceInfo {
  if (typeof navigator === 'undefined') return { userAgent: '', maxTouchPoints: 0 };
  return { userAgent: navigator.userAgent ?? '', maxTouchPoints: navigator.maxTouchPoints ?? 0 };
}

export function useInstallState(): InstallState {
  const standalone = useStandalone();
  // 服务端渲染（测试）也读模块里的状态，测试才能模拟收到安装事件
  const s = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return installState({ standalone, installed: s.installed, canPrompt: s.canPrompt, device: currentDevice() });
}

/* ---------------- 空间列表的引导卡：关掉记在这台设备上 ---------------- */

export const INSTALL_HINT_KEY = `${DEVICE_STORAGE_PREFIX}install-hint-dismissed`;

type FlagStorage = Pick<Storage, 'getItem' | 'setItem'>;

function deviceStorage(): FlagStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // 存储被禁用
  }
}

export function isHintDismissed(storage: FlagStorage | null = deviceStorage()): boolean {
  try {
    return storage?.getItem(INSTALL_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissHint(storage: FlagStorage | null = deviceStorage()): void {
  try {
    storage?.setItem(INSTALL_HINT_KEY, '1');
  } catch {
    /* 存不下就只在这次打开时不显示 */
  }
}

/** 引导卡只在触屏设备上、iOS Safari 或能一键安装时出现；关掉过的不再出现。已安装的状态不会是这两种。 */
export function shouldShowHint(state: InstallState, touch: boolean, dismissed: boolean): boolean {
  return touch && !dismissed && (state === 'ios-safari' || state === 'prompt');
}

/* ---------------- 界面 ---------------- */

function IconInstall() {
  return (
    <svg
      className="svg-ico"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M8 2.5v7.2M5.2 7 8 9.8 10.8 7M3 10.5v1.4c0 .9.7 1.6 1.6 1.6h6.8c.9 0 1.6-.7 1.6-1.6v-1.4" />
    </svg>
  );
}

/** iOS / iPadOS 上 Safari 添加到主屏幕的步骤（文字照 Apple 中文支持页）。 */
export function IosSteps({ id }: { id?: string }) {
  return (
    <ol className="install-steps" id={id}>
      <li>点「页面菜单」，再点「共享」。标签页布局为「底部」或「顶部」时，直接点「共享」。</li>
      <li>往下找到「添加到主屏幕」。没有的话，在列表底部点「编辑操作」把它加上。</li>
      <li>打开「作为网页 App 打开」，再点「添加」。</li>
    </ol>
  );
}

/** 头像菜单里的「安装应用」一项；当前浏览器不能安装或已经安装时不渲染。点了之后调用 onDone 关闭菜单。 */
export function InstallMenuItem({ onDone }: { onDone: () => void }) {
  const state = useInstallState();
  if (state !== 'prompt') return null;
  return (
    <button
      type="button"
      role="menuitem"
      className="menu-item"
      onClick={() => {
        // 先弹安装确认（要在点击里同步调用），再关菜单
        void promptInstall();
        onDone();
      }}
    >
      <IconInstall />
      安装应用
    </button>
  );
}

export interface InstallHintViewProps {
  state: 'ios-safari' | 'prompt';
  onInstall: () => void;
  onDismiss: () => void;
  /** iOS 的步骤一开始是否展开（默认收起，卡片只占两三行，不把空间列表挤下去）。 */
  defaultOpen?: boolean;
}

/** 空间列表页顶部的引导卡（只管显示）。 */
export function InstallHintView({ state, onInstall, onDismiss, defaultOpen = false }: InstallHintViewProps) {
  const ios = state === 'ios-safari';
  const [open, setOpen] = useState(defaultOpen);
  const stepsId = useId();
  return (
    <section className="install-hint" aria-labelledby={`${stepsId}-title`}>
      <LogoMark className="ih-logo" />
      <div className="grow">
        <h2 className="ih-title" id={`${stepsId}-title`}>
          {ios ? '添加到主屏幕，像应用一样打开' : '安装到这台设备'}
        </h2>
        <p className="ih-text">从主屏幕的图标直接打开，不显示浏览器的地址栏。</p>
        {ios && open ? <IosSteps id={stepsId} /> : null}
        <div className="ih-acts">
          {ios ? (
            <button type="button" className="btn sm" aria-expanded={open} aria-controls={open ? stepsId : undefined} onClick={() => setOpen(!open)}>
              {open ? '收起步骤' : '怎么添加'}
            </button>
          ) : (
            <button type="button" className="btn primary sm" onClick={onInstall}>
              <IconInstall />
              安装
            </button>
          )}
        </div>
      </div>
      <button type="button" className="icon-btn ih-close" onClick={onDismiss} aria-label="关掉安装提示" title="不再提示">
        <IconClose />
      </button>
    </section>
  );
}

/** 空间列表页的引导卡：触屏设备上、没在独立窗口里、没关掉时显示。 */
export function InstallHint() {
  const state = useInstallState();
  const touch = useInputModality() === 'touch';
  const [dismissed, setDismissed] = useState(() => isHintDismissed());
  if (!shouldShowHint(state, touch, dismissed)) return null;
  return (
    <InstallHintView
      state={state as InstallHintViewProps['state']}
      onInstall={() => void promptInstall()}
      onDismiss={() => {
        dismissHint();
        setDismissed(true);
      }}
    />
  );
}

/** 用户设置页的「装到手机或平板」（只管显示）。host 是本站的地址（不带协议），告诉用户在手机上打开哪里。 */
export function InstallCardView({ state, host, onInstall }: { state: InstallState; host: string; onInstall: () => void }) {
  let body;
  switch (state) {
    case 'standalone':
      body = <p className="card-lead">现在就是在装好的应用里（独立窗口）。以后从主屏幕或桌面的图标打开即可。</p>;
      break;
    case 'installed':
      body = <p className="card-lead">已经装到这台设备，可以从主屏幕或桌面的图标打开。</p>;
      break;
    case 'prompt':
      body = (
        <>
          <p className="card-lead">这个浏览器可以一键安装。装好后从主屏幕或桌面的图标打开，不显示地址栏。</p>
          <div className="card-actions">
            <button type="button" className="btn primary" onClick={onInstall}>
              <IconInstall />
              安装
            </button>
          </div>
        </>
      );
      break;
    case 'ios-safari':
      body = (
        <>
          <p className="card-lead">在 Safari 里按下面三步添加到主屏幕，以后从图标打开，不显示地址栏。</p>
          <IosSteps />
        </>
      );
      break;
    case 'ios-other':
      body = (
        <>
          <p className="card-lead">
            iPhone、iPad 上请用 Safari 打开 <b className="install-host">{host}</b>，再按下面三步添加。其他浏览器一般也在「共享」菜单里有「添加到主屏幕」。
          </p>
          <IosSteps />
        </>
      );
      break;
    default:
      body = (
        <>
          <p className="card-lead">
            在手机或平板上打开 <b className="install-host">{host}</b>，添加到主屏幕后从图标打开，不显示地址栏。
          </p>
          <ul className="install-ways">
            <li>iPhone、iPad：用 Safari 打开，点「共享」→「添加到主屏幕」。</li>
            <li>安卓：用 Chrome 打开，在右上角菜单里点「添加到主屏幕」或「安装应用」。</li>
            <li>电脑上的 Chrome、Edge：地址栏右侧或菜单里的「安装」；Mac 上的 Safari：「文件」→「添加到程序坞」。</li>
          </ul>
        </>
      );
  }
  return (
    <div className="card set-card install-card">
      <h3>装到手机或平板</h3>
      {body}
    </div>
  );
}

/** 用户设置页的「装到手机或平板」卡片。 */
export function InstallCard({ publicUrl }: { publicUrl: string }) {
  const state = useInstallState();
  let host = publicUrl;
  try {
    host = new URL(publicUrl).host;
  } catch {
    /* 不是完整地址就原样显示 */
  }
  return <InstallCardView state={state} host={host} onInstall={() => void promptInstall()} />;
}
