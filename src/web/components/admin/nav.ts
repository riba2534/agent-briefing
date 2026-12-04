/** 管理后台的地址和待处理数的读法。顶栏头像菜单也用，所以不依赖管理后台的其他代码。 */

export type AdminTab = 'requests' | 'invites' | 'users';

/** 地址里的 ?tab=，不认识的一律回到「申请」。 */
export function parseAdminTab(v: string | null): AdminTab {
  return v === 'invites' || v === 'users' ? v : 'requests';
}

export function adminHref(tab: AdminTab = 'requests'): string {
  return tab === 'requests' ? '/admin' : `/admin?tab=${tab}`;
}

/** 读屏念的待处理数：「3 条待处理申请」。 */
export function pendingLabel(n: number): string {
  return `${n} 条待处理申请`;
}
