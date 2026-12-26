import { DEFAULT_DASHBOARD_SLUG } from '../../shared/dashboard/types';

/** 工作台的名字：默认那一个就叫「工作台」，别的带上标识，几个放在一起分得清。 */
export function dashboardName(slug: string): string {
  return slug === DEFAULT_DASHBOARD_SLUG ? '工作台' : `工作台 · ${slug}`;
}
