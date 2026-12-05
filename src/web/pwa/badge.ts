/**
 * 应用角标（待批阅数，子项 install 实现）：平台支持 navigator.setAppBadge、并且不需要通知权限时才显示；
 * 从不请求通知权限。
 */

/** 启动时调用一次（main.tsx）：登录后按需刷新角标。 */
export function startBadgeSync(): void {
  // 子项 install 实现
}

/** 待批阅数可能变了（提交、撤回批阅之后）时调用，角标随后刷新。 */
export function notifyPendingChanged(): void {
  // 子项 install 实现
}
