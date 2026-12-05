/**
 * Service Worker 的注册、更新检查和「有新版本」提示的状态（子项 sw-update 实现）。
 *
 * 更新怎么生效：Service Worker 里页面导航是网络优先，打开应用拿到的总是服务器上的当前版本。
 * 新的 Service Worker 装好后不自动接管（开着的旧页面还要从旧缓存里取懒加载的代码），由这里判断：
 * - 等待中的和页面是同一次构建（页面本身已经是新版）→ 让它立即接管，用户无感；
 * - 不是 → 提示「有新版本」，点刷新重新加载即可。
 * 回滚：服务器换回没有 Service Worker 的版本后，/sw.js 返回的是 HTML，registration.update() 只会失败。
 * 这时取一次入口 HTML，没有 X-Briefing-Sw 头就注销、清缓存，并提示刷新。
 */
import { useSyncExternalStore } from 'react';
import { BUILD_META_NAME, CACHE_PREFIX, DEVICE_STORAGE_PREFIX, SW_URL, type SwBuildReply, type SwRequest } from '../../shared/pwa';
import { isRollbackResponse } from '../sw/shell';
import { isOnline, subscribeNetwork } from '../ui/network';

/* ---------- 「有新版本」提示的状态 ---------- */

// 提示对应的那一次更新（新版本的构建号，或 'rollback'），以及用户关掉的那一次
let prompted: string | null = null;
let dismissed: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** 显示「有新版本」提示。key 区分是哪一次更新：用户关掉之后同一次更新不再提示，再有更新的版本照常提示。 */
export function showUpdatePrompt(key: string): void {
  if (key === prompted || key === dismissed) return;
  prompted = key;
  emit();
}

/** 关掉提示。 */
export function dismissUpdatePrompt(): void {
  dismissed = prompted;
  prompted = null;
  emit();
}

/** 当前是否显示「有新版本」提示。 */
export function isUpdatePromptVisible(): boolean {
  return prompted !== null;
}

export function subscribeUpdatePrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React：当前是否显示「有新版本」提示。 */
export function useUpdatePrompt(): boolean {
  return useSyncExternalStore(subscribeUpdatePrompt, isUpdatePromptVisible, isUpdatePromptVisible);
}

/** 点「刷新」：重新加载。导航是网络优先，重新加载就拿到服务器上的当前版本，新页面再让等待中的 Service Worker 接管。 */
export function reloadForUpdate(): void {
  window.location.reload();
}

/** 只给测试用：重置提示状态。 */
export function resetUpdatePromptForTest(): void {
  prompted = null;
  dismissed = null;
  listeners.clear();
}

/* ---------- 判断：等待中的新版本、回滚 ---------- */

/** 用到的 ServiceWorker 能力（浏览器的 ServiceWorker 直接满足，测试里换成假的）。 */
export interface WorkerLike extends Pick<EventTarget, 'addEventListener' | 'removeEventListener'> {
  readonly state: string;
  postMessage(message: SwRequest, transfer: Transferable[]): void;
}

export interface RegistrationLike {
  readonly installing: WorkerLike | null;
  readonly waiting: WorkerLike | null;
  update(): Promise<unknown>;
  unregister(): Promise<boolean>;
}

export interface UpdateDeps {
  /** 页面自己的构建号（入口 HTML 里的 ab-build）。 */
  pageBuild: string;
  askBuild(worker: WorkerLike): Promise<string | null>;
  /** 取一次入口 HTML，不经过 HTTP 缓存和 Service Worker 缓存。 */
  fetchEntry(): Promise<Response>;
  online(): boolean;
  /** 删掉 ab-shell-* 缓存。 */
  clearCaches(): Promise<void>;
  prompt(key: string): void;
}

export type UpdateOutcome = 'none' | 'activated' | 'prompted' | 'rolled-back' | 'failed';

/** 问一个 Service Worker 的构建号。超时（被浏览器挂起、不认识这条消息）返回 null。 */
export function askBuild(worker: WorkerLike, timeoutMs = 3000): Promise<string | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const done = (build: string | null) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(build);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    channel.port1.onmessage = (e: MessageEvent<Partial<SwBuildReply> | null>) =>
      done(e.data?.type === 'ab:build' && typeof e.data.build === 'string' ? e.data.build : null);
    worker.postMessage({ type: 'ab:get-build' }, [channel.port2]);
  });
}

function untilInstalled(worker: WorkerLike): Promise<void> {
  return new Promise((resolve) => {
    const pending = () => worker.state === 'parsed' || worker.state === 'installing';
    if (!pending()) return resolve();
    const onChange = () => {
      if (pending()) return;
      worker.removeEventListener('statechange', onChange);
      resolve();
    };
    worker.addEventListener('statechange', onChange);
  });
}

/**
 * 看等待中的 Service Worker（有正在安装的先等它装完）：
 * 和页面同一次构建 → 页面本身已经是新版（导航网络优先拿到的），让它立即接管；不同 → 提示刷新。
 */
export async function settleWaiting(reg: RegistrationLike, deps: UpdateDeps): Promise<UpdateOutcome> {
  if (reg.installing) await untilInstalled(reg.installing);
  const waiting = reg.waiting;
  if (!waiting) return 'none';
  const build = await deps.askBuild(waiting);
  if (build === deps.pageBuild) {
    waiting.postMessage({ type: 'ab:skip-waiting' }, []);
    return 'activated';
  }
  deps.prompt(build ?? 'unknown');
  return 'prompted';
}

/**
 * 检查更新。registration.update() 失败且在线时探一次入口 HTML：
 * 200 的 HTML 却没有 X-Briefing-Sw → 服务器回滚到了没有 Service Worker 的版本，注销、清缓存、提示刷新。
 * 5xx、网络错误不算回滚（服务器暂时不可用），下次再查。
 */
export async function checkForUpdate(reg: RegistrationLike, deps: UpdateDeps): Promise<UpdateOutcome> {
  try {
    await reg.update();
  } catch {
    if (!deps.online()) return 'failed';
    let res: Response;
    try {
      res = await deps.fetchEntry();
    } catch {
      return 'failed';
    }
    if (!isRollbackResponse(res)) return 'failed';
    await reg.unregister().catch(() => false);
    await deps.clearCaches().catch(() => undefined);
    deps.prompt('rollback');
    return 'rolled-back';
  }
  return settleWaiting(reg, deps);
}

/* ---------- 懒加载的代码取不到 ---------- */

export const PRELOAD_RELOAD_GAP_MS = 30_000;
const PRELOAD_RELOAD_KEY = `${DEVICE_STORAGE_PREFIX}preload-reload-at`;

/** 懒加载失败后要不要重新加载：30 秒内最多一次，服务器真的缺文件时不会无限刷新。 */
export function shouldReloadAfterPreloadError(now: number, lastReloadAt: number | null): boolean {
  return lastReloadAt === null || now - lastReloadAt >= PRELOAD_RELOAD_GAP_MS || now < lastReloadAt;
}

function onPreloadError(): void {
  const now = Date.now();
  try {
    const last = Number(sessionStorage.getItem(PRELOAD_RELOAD_KEY));
    if (!shouldReloadAfterPreloadError(now, last > 0 ? last : null)) return;
    sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(now));
  } catch {
    // 记不下时间就不自动刷新：宁可让页面显示加载失败，也不能无限刷新
    return;
  }
  window.location.reload();
}

/* ---------- 启动 ---------- */

/** 回到前台时检查更新的最小间隔；前台时定期检查的间隔。 */
export const VISIBLE_CHECK_GAP_MS = 60_000;
export const PERIODIC_CHECK_MS = 30 * 60_000;

/** 页面的构建号；没有（PWA=off 的构建）返回 null。 */
export function readPageBuild(doc: Pick<Document, 'querySelector'>): string | null {
  return doc.querySelector<HTMLMetaElement>(`meta[name="${BUILD_META_NAME}"]`)?.content || null;
}

async function clearShellCaches(): Promise<void> {
  if (typeof caches === 'undefined') return;
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX)).map((k) => caches.delete(k)));
}

/**
 * Trusted Types 策略名：页面的 CSP 是 require-trusted-types-for 'script'，register() 只收 TrustedScriptURL；
 * CSP 的 trusted-types 只允许建这一个策略（src/server/app.ts），不允许重复建，也没有 default 策略。
 */
export const SW_TRUSTED_TYPES_POLICY = 'ab-sw';

/** 用到的 window.trustedTypes 能力（浏览器的直接满足）。 */
export interface ScriptUrlPolicyFactory {
  createPolicy(name: string, rules: { createScriptURL(input: string): string }): { createScriptURL(input: string): unknown };
}

/** 策略的规则：只放行 Service Worker 的地址，其他一律拒绝。 */
export function allowOnlySwUrl(input: string): string {
  if (input !== SW_URL) throw new TypeError(`${SW_TRUSTED_TYPES_POLICY} 只放行 ${SW_URL}，拒绝 ${input}`);
  return input;
}

/**
 * register() 要用的脚本地址：不支持 Trusted Types 的浏览器直接用字符串；支持的用 ab-sw 策略生成 TrustedScriptURL。
 * 建策略失败（CSP 不允许、已经建过）返回 null：这时不注册，也不把错误抛给页面。
 */
export function swScriptUrl(tt: ScriptUrlPolicyFactory | undefined): unknown {
  if (!tt) return SW_URL;
  try {
    return tt.createPolicy(SW_TRUSTED_TYPES_POLICY, { createScriptURL: allowOnlySwUrl }).createScriptURL(SW_URL);
  } catch {
    return null;
  }
}

/**
 * 注册 /sw.js，返回注册；注册失败（离线、服务器上的 sw.js 不是脚本即回滚了）或拿不到可信地址时，返回已有的注册，
 * 已有的照样检查更新，回滚要靠 checkForUpdate 的探测发现。
 */
export async function registerWorker<R>(
  container: { register(scriptURL: string, options: RegistrationOptions): Promise<R>; getRegistration(): Promise<R | undefined> },
  tt: ScriptUrlPolicyFactory | undefined,
): Promise<R | undefined> {
  const url = swScriptUrl(tt);
  if (url !== null) {
    try {
      // TrustedScriptURL 在运行时是对象，register() 认得；updateViaCache: 'none'：检查更新时 sw.js 不走 HTTP 缓存
      return await container.register(url as string, { updateViaCache: 'none' });
    } catch {
      /* 落到下面取已有的注册 */
    }
  }
  return container.getRegistration().catch(() => undefined);
}

async function register(pageBuild: string): Promise<void> {
  const container = navigator.serviceWorker;
  // 只调用一次（startServiceWorker 有 started 守卫），策略也就只建一次：CSP 不允许重复建同名策略
  const tt = (window as { trustedTypes?: ScriptUrlPolicyFactory }).trustedTypes;
  const reg = await registerWorker(container, tt);
  if (!reg) return;
  const registration = reg;
  const deps: UpdateDeps = {
    pageBuild,
    askBuild: (w) => askBuild(w),
    fetchEntry: () => fetch('/', { cache: 'no-store', credentials: 'same-origin' }),
    online: isOnline,
    clearCaches: clearShellCaches,
    prompt: showUpdatePrompt,
  };
  let lastCheck = 0;
  const check = () => {
    lastCheck = Date.now();
    void checkForUpdate(registration, deps);
  };

  // 浏览器自己发现了新版本（导航后的例行检查等）：同样判断
  registration.addEventListener('updatefound', () => void settleWaiting(registration, deps));
  // 别的标签页让新版本接管了这一页：这一页不是新版就提示刷新
  container.addEventListener('controllerchange', () => {
    const controller = container.controller;
    if (!controller) return;
    void askBuild(controller).then((build) => {
      if (build && build !== pageBuild) showUpdatePrompt(build);
    });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck >= VISIBLE_CHECK_GAP_MS) check();
  });
  subscribeNetwork(() => {
    if (isOnline()) check();
  });
  window.setInterval(() => {
    if (document.visibilityState === 'visible') check();
  }, PERIODIC_CHECK_MS);
  check();
}

let started = false;

/** 启动时调用一次（main.tsx）：生产构建里注册 /sw.js，之后按需检查更新。开发服务器上不注册。 */
export function startServiceWorker(): void {
  if (started || !import.meta.env.PROD || typeof window === 'undefined') return;
  started = true;
  // 部署之后，开着的旧页面再懒加载自己那一版的代码会 404：重新加载拿新版
  window.addEventListener('vite:preloadError', onPreloadError);
  if (!('serviceWorker' in navigator)) return;
  const pageBuild = readPageBuild(document);
  if (!pageBuild) {
    // PWA=off 的应急构建：注销这台设备上已有的 Service Worker，退回普通网页
    void navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .then(clearShellCaches)
      .catch(() => undefined);
    return;
  }
  // 等页面加载完再注册：第一次安装要预缓存全部静态资源，不和首屏抢带宽
  if (document.readyState === 'complete') void register(pageBuild);
  else window.addEventListener('load', () => void register(pageBuild), { once: true });
}
