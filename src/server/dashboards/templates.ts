/** 自定义视图的模板。 */
import type { AppDeps } from '../context';
import { BOX_PATH_PREFIX } from '../../shared/box';

/** 某一版模板在沙箱里的地址。占位：还没有令牌和对应的路由，打不开。 */
export function issueDashboardUrl(_deps: AppDeps, dashboardId: string, version: number): string {
  return `${BOX_PATH_PREFIX}${dashboardId}.${version}/view`;
}
