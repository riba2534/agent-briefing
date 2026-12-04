import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../../api';
import { useSession } from '../../session';
import type { InviteRequestSummaryResponse } from '../../../shared/web-api';

/**
 * 管理员的待处理申请数（头像、头像菜单、账号页、后台的分段控件共用一份）：
 * 页面加载后第一次用到时拉一次 GET /admin/invite-requests/summary；后台拿到申请列表、处理完申请后直接写进来。
 * 按用户 id 区分，换了账号会重新拉。
 */
interface Snapshot {
  userId: string;
  summary: InviteRequestSummaryResponse;
}

let current: Snapshot | null = null;
/** 每次写入加一：拉取期间有更新的写入（后台的列表）时，丢弃拉回来的旧数据。 */
let seq = 0;
let loadingFor: string | null = null;
const listeners = new Set<() => void>();

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const read = () => current;

export function setAdminSummary(userId: string, summary: InviteRequestSummaryResponse): void {
  if (current && current.userId === userId && current.summary.pending === summary.pending && current.summary.open === summary.open) return;
  seq++;
  current = { userId, summary };
  for (const fn of listeners) fn();
}

function load(userId: string): void {
  if (loadingFor === userId) return;
  loadingFor = userId;
  const started = seq;
  api<InviteRequestSummaryResponse>('GET', '/api/web/admin/invite-requests/summary').then(
    (s) => {
      if (seq === started) setAdminSummary(userId, { pending: s.pending, open: s.open });
    },
    () => {
      /* 拉不到就不显示数字，不打扰 */
    },
  ).finally(() => {
    if (loadingFor === userId) loadingFor = null;
  });
}

/** 当前管理员的待处理数和入口开关；不是管理员、还没拉到时为 null。 */
export function useAdminSummary(): InviteRequestSummaryResponse | null {
  const { user } = useSession();
  const userId = user?.isAdmin ? user.id : null;
  const snap = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    if (userId && current?.userId !== userId) load(userId);
  }, [userId]);
  return userId && snap?.userId === userId ? snap.summary : null;
}
