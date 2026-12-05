/**
 * 安装入口（子项 install 实现）：安卓和桌面 Chromium 的「安装」按钮（beforeinstallprompt），
 * iOS / iPadOS Safari 里还没添加到主屏幕时的引导。已经安装（独立窗口里打开）时都不显示。
 */

/** 启动时调用一次（main.tsx，早于 React 渲染）：记下浏览器发来的 beforeinstallprompt 事件，留给安装按钮用。 */
export function captureInstallPrompt(): void {
  // 子项 install 实现
}

/** 头像菜单里的「安装应用」一项；当前浏览器不能安装或已经安装时不渲染。点了之后调用 onDone 关闭菜单。 */
export function InstallMenuItem(_props: { onDone: () => void }) {
  return null;
}
