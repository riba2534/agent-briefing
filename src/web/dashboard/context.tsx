/**
 * 工作台各块共用的数据：DashboardPage 取数、合并之后放进来，各块只读，不自己取快照。
 */
import { createContext, useContext } from 'react';
import type { DashboardModel } from '../../shared/dashboard/model';
import type { DashboardData, DashboardSection } from '../../shared/dashboard/types';
import type { DashboardFallback, DashboardPageRef, DashboardPendingPage, DashboardRead, DashboardTemplateRef } from '../../shared/dashboard/web';
import type { DashboardQuery } from './url';

/** 合并好的工作台：增量更新时没变的节保持同一个对象，界面不用重画。 */
export interface DashboardState {
  slug: string;
  revision: number;
  checkedAt: string | null;
  updatedAt: string | null;
  data: DashboardData;
  fallback: Partial<Record<DashboardSection, DashboardFallback>>;
  unread: Partial<Record<DashboardSection, string[]>>;
  read: DashboardRead | null;
  refs: Record<string, DashboardPageRef>;
  pending: DashboardPendingPage[];
  eventsCursor: string | null;
  template: DashboardTemplateRef | null;
}

export interface DashboardContextValue {
  spaceId: string;
  slug: string;
  state: DashboardState;
  model: DashboardModel;
  /** 按服务器的钟走的「现在」，每分钟更新一次。 */
  now: Date;
  /** 超过 15 分钟没核对。 */
  stale: boolean;
  query: DashboardQuery;
  /** 这个工作台里的地址；没写的参数不带。 */
  href: (query?: Partial<DashboardQuery>) => string;
  /** 改地址栏里的几个参数（筛选、搜索用），不新增历史记录，不动滚动位置。 */
  setQuery: (patch: Partial<DashboardQuery>) => void;
  /** 已读之后变过或新出现。 */
  isUnread: (section: DashboardSection, id: string) => boolean;
}

const DashboardContext = createContext<DashboardContextValue | null>(null);
export const DashboardProvider = DashboardContext.Provider;

export function useDashboard(): DashboardContextValue {
  const v = useContext(DashboardContext);
  if (!v) throw new Error('useDashboard 必须在工作台页面里使用');
  return v;
}
