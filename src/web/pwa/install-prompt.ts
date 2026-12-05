/**
 * 浏览器的安装事件（beforeinstallprompt、appinstalled）：只有状态和监听，没有界面。
 * main.tsx 在 React 渲染之前就要收事件，放在单独的文件里，免得把安装界面的代码和样式带进入口包。
 */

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

export function subscribeInstallPrompt(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function getInstallPromptSnapshot(): PromptSnapshot {
  return snapshot;
}

/** 只给测试用：回到页面刚打开、什么事件都没收到的状态。 */
export function resetInstallForTest(): void {
  deferred = null;
  snapshot = { canPrompt: false, installed: false };
}
