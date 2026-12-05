/**
 * 应用角标（待批阅数，子项 install 实现）：平台支持 navigator.setAppBadge、并且不需要通知权限时才显示；
 * 从不请求通知权限。
 *
 * 能显示的只有安装后在独立窗口里打开的桌面 Chromium（Windows、ChromeOS 等）：iOS、iPadOS、macOS 上
 * Safari 和 Chrome 都要先有通知权限才显示角标，安卓不支持，这些平台一律不做。
 * 数字是各空间待批阅数之和。刷新时机：启动时、空间列表加载完、回到前台（节流）、notifyPendingChanged()；
 * 未登录或没有待批阅时清掉。退出登录时 user-data.ts 的 clearLocalUserData() 也会清。
 */
import type { SpaceDTO } from '../../shared/web-api';
import { isStandalone } from '../ui/viewport';

/** 回到前台时，距上次刷新不到这么久就不再请求。 */
export const VISIBLE_THROTTLE_MS = 60_000;

export interface BadgeEnv {
  userAgent: string;
  /** navigator.setAppBadge 和 clearAppBadge 都在。 */
  hasBadgeApi: boolean;
  /** 在独立窗口（安装后的应用）里。 */
  standalone: boolean;
}

/** 这个平台能不能显示角标、又不需要通知权限。 */
export function badgeAllowed(env: BadgeEnv): boolean {
  if (!env.hasBadgeApi || !env.standalone) return false;
  // Apple 的系统（含用桌面版 UA 的 iPadOS）要通知权限，安卓不支持
  return !/\b(iPhone|iPad|iPod|Macintosh|Android)\b/.test(env.userAgent);
}

/** 各空间待批阅数之和。 */
export function pendingTotal(spaces: readonly Pick<SpaceDTO, 'counts'>[]): number {
  return spaces.reduce((n, s) => n + Math.max(0, s.counts.pending), 0);
}

export interface BadgeDeps {
  /** 当前能不能显示（平台、是否在独立窗口）；每次刷新前都看一次。 */
  enabled: () => boolean;
  /** 拉空间列表；未登录返回 null；网络不通、服务器出错时抛错。 */
  fetchSpaces: () => Promise<readonly Pick<SpaceDTO, 'counts'>[] | null>;
  setBadge: (count: number) => Promise<void>;
  clearBadge: () => Promise<void>;
  now: () => number;
}

export interface BadgeSync {
  /** 拉一次空间列表并更新角标。正在拉时再调用，会在这次结束后再拉一次，保证用的是最新的数。 */
  refresh: () => Promise<void>;
  /** 页面回到前台：节流后刷新。 */
  onVisible: () => void;
  /** 空间列表页已经拿到了数据：直接用，不再请求。 */
  report: (spaces: readonly Pick<SpaceDTO, 'counts'>[]) => void;
}

export function createBadgeSync(deps: BadgeDeps): BadgeSync {
  let lastRefresh = -Infinity;
  let inflight: Promise<void> | null = null;
  let again = false;

  const show = (count: number) => {
    (count > 0 ? deps.setBadge(count) : deps.clearBadge()).catch(() => {
      /* 系统不让显示就算了 */
    });
  };

  const refresh = (): Promise<void> => {
    if (!deps.enabled()) return Promise.resolve();
    if (inflight) {
      again = true;
      return inflight;
    }
    lastRefresh = deps.now();
    inflight = (async () => {
      try {
        const spaces = await deps.fetchSpaces();
        show(spaces ? pendingTotal(spaces) : 0);
      } catch {
        /* 网络不通或服务器出错：角标保持原样，下次再刷新 */
      } finally {
        inflight = null;
        if (again) {
          again = false;
          void refresh();
        }
      }
    })();
    return inflight;
  };

  return {
    refresh,
    onVisible() {
      if (deps.now() - lastRefresh >= VISIBLE_THROTTLE_MS) void refresh();
    },
    report(spaces) {
      if (!deps.enabled()) return;
      lastRefresh = deps.now();
      show(pendingTotal(spaces));
    },
  };
}

type BadgeNavigator = Navigator & {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

/**
 * 直接 fetch，不走 api()：角标是后台的被动刷新，会话过期时不该由它触发全站的「跳回登录页」，
 * 也不该由它报告离线、在线。
 */
async function fetchSpaces(): Promise<SpaceDTO[] | null> {
  const res = await fetch('/api/web/spaces', { credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { items: SpaceDTO[] }).items;
}

let sync: BadgeSync | null = null;

/** 启动时调用一次（main.tsx）：登录后按需刷新角标。 */
export function startBadgeSync(): void {
  if (sync || typeof window === 'undefined') return;
  const nav = navigator as BadgeNavigator;
  const hasBadgeApi = typeof nav.setAppBadge === 'function' && typeof nav.clearAppBadge === 'function';
  // 平台根本做不了的（没有这个接口、Apple 系统、安卓）连监听都不挂
  if (!badgeAllowed({ userAgent: nav.userAgent, hasBadgeApi, standalone: true })) return;
  sync = createBadgeSync({
    enabled: () => isStandalone(),
    fetchSpaces,
    setBadge: (n) => nav.setAppBadge!(n),
    clearBadge: () => nav.clearAppBadge!(),
    now: () => Date.now(),
  });
  void sync.refresh();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync?.onVisible();
  });
}

/** 待批阅数可能变了（提交、撤回批阅之后）时调用，角标随后刷新。 */
export function notifyPendingChanged(): void {
  void sync?.refresh();
}

/** 空间列表页拿到数据后调用：角标直接用这份数据更新，不再另外请求。 */
export function reportPendingSpaces(spaces: readonly Pick<SpaceDTO, 'counts'>[]): void {
  sync?.report(spaces);
}
