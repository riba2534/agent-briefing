/**
 * 本机上和当前用户有关的数据：退出登录时清掉（批阅草稿、应用角标），退出前可以先数一数还没同步的草稿。
 * Service Worker 的缓存里只有应用外壳和静态资源，不含用户数据，退出登录时不用清。
 */
import { DRAFT_KEY_PREFIX, USER_STORAGE_PREFIX } from '../../shared/pwa';
import { browserStorage } from '../ui/storage';

type KeyedStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'removeItem'>;

function storages(): KeyedStorage[] {
  return [browserStorage('localStorage'), browserStorage('sessionStorage')].filter((s) => s !== null);
}

function userKeys(storage: KeyedStorage): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null && k.startsWith(USER_STORAGE_PREFIX)) keys.push(k);
    }
  } catch {
    /* 读不了就当没有 */
  }
  return keys;
}

/** 本机还没同步到服务器的批阅草稿有几份（草稿的 synced 为 false）。 */
export function countUnsyncedDrafts(list: KeyedStorage[] = storages()): number {
  let n = 0;
  for (const s of list) {
    for (const k of userKeys(s)) {
      if (!k.startsWith(DRAFT_KEY_PREFIX)) continue;
      try {
        const v = JSON.parse(s.getItem(k) ?? 'null') as { synced?: unknown } | null;
        if (v && v.synced === false) n++;
      } catch {
        /* 坏数据不算 */
      }
    }
  }
  return n;
}

/** 删掉本机上属于当前用户的数据：localStorage / sessionStorage 里 USER_STORAGE_PREFIX 开头的键，并清掉应用角标。 */
export function clearLocalUserData(list: KeyedStorage[] = storages()): void {
  for (const s of list) {
    for (const k of userKeys(s)) {
      try {
        s.removeItem(k);
      } catch {
        /* 忽略 */
      }
    }
  }
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { clearAppBadge?: () => Promise<void> }) : null;
  if (nav?.clearAppBadge) nav.clearAppBadge().catch(() => {});
}
