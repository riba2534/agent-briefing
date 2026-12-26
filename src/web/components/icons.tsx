/** 线框图标（内联 SVG 元素，随文字颜色变化）。 */
import type { ReactNode } from 'react';

interface IconProps {
  className?: string;
}

function Svg({ className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      className={`svg-ico${className ? ` ${className}` : ''}`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function IconMenu(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
    </Svg>
  );
}

export function IconCaretDown(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </Svg>
  );
}

export function IconArrowUp(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M8 13V3.4M3.8 7.4 8 3.2l4.2 4.2" />
    </Svg>
  );
}

export function IconCaretRight(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M6.5 4.5 10 8l-3.5 3.5" />
    </Svg>
  );
}

export function IconMore(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.4" />
    </Svg>
  );
}

export function IconPlus(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M8 3v10M3 8h10" />
    </Svg>
  );
}

/** Agent 的推荐用的四角星（✦）。实心，随文字颜色。 */
export function IconSparkle({ className }: IconProps) {
  return (
    <svg className={`svg-ico${className ? ` ${className}` : ''}`} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 1.5c.4 3.3 1.9 5 5.5 6.5-3.6 1.5-5.1 3.2-5.5 6.5-.4-3.3-1.9-5-5.5-6.5 3.6-1.5 5.1-3.2 5.5-6.5z" fill="currentColor" />
    </svg>
  );
}

export function IconCheck(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3.2 8.4l2.9 2.9 6.7-6.7" />
    </Svg>
  );
}

export function IconClose(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Svg>
  );
}

/** 「不归我管，别跟了」：一道横线（不往下走了）。 */
export function IconMinus(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3.5 8h9" />
    </Svg>
  );
}

/** 「先放着」：暂停。 */
export function IconPause(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M5.8 4v8M10.2 4v8" />
    </Svg>
  );
}

/* ---------- 应用页面用到的图标 ---------- */

export function IconFolder(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2.2 4.6c0-.8.6-1.4 1.4-1.4h2.6l1.4 1.5h4.8c.8 0 1.4.6 1.4 1.4v5.5c0 .8-.6 1.4-1.4 1.4H3.6c-.8 0-1.4-.6-1.4-1.4z" />
    </Svg>
  );
}

/** 根目录：托盘 */
export function IconTray(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2.3 9.2 4 3.9c.2-.5.6-.8 1.1-.8h5.8c.5 0 .9.3 1.1.8l1.7 5.3v2.6c0 .7-.5 1.2-1.2 1.2H3.5c-.7 0-1.2-.5-1.2-1.2z" />
      <path d="M2.4 9.2h3l.9 1.6h3.4l.9-1.6h3" />
    </Svg>
  );
}

/** 工作台：一块分好格的面板 */
export function IconDashboard(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" />
      <path d="M2.2 6.3h11.6M6.6 6.3v6.9" />
    </Svg>
  );
}

/** 全部页面：叠放的纸 */
export function IconStack(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="m8 2.4 5.6 2.9L8 8.2 2.4 5.3z" />
      <path d="m2.4 8.1 5.6 2.9 5.6-2.9M2.4 10.8 8 13.7l5.6-2.9" />
    </Svg>
  );
}

export function IconArchive(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="2" y="2.8" width="12" height="3.2" rx="1" />
      <path d="M3.2 6v6c0 .7.5 1.2 1.2 1.2h7.2c.7 0 1.2-.5 1.2-1.2V6M6.5 8.8h3" />
    </Svg>
  );
}

export function IconSettings(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="8" cy="8" r="2" />
      <path d="M8 1.8v1.6M8 12.6v1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M1.8 8h1.6M12.6 8h1.6M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" />
    </Svg>
  );
}

export function IconKey(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="5.4" cy="10.6" r="2.8" />
      <path d="m7.4 8.6 5.4-5.4M10.6 5.4l1.6 1.6M12 4l1.4 1.4" />
    </Svg>
  );
}

export function IconCopy(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="5.4" y="5.4" width="8" height="8" rx="1.8" />
      <path d="M10.6 5.4V4c0-.9-.7-1.6-1.6-1.6H4c-.9 0-1.6.7-1.6 1.6v5c0 .9.7 1.6 1.6 1.6h1.4" />
    </Svg>
  );
}

export function IconUser(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="8" cy="5.6" r="2.7" />
      <path d="M2.8 13.6c.6-2.4 2.7-3.9 5.2-3.9s4.6 1.5 5.2 3.9" />
    </Svg>
  );
}

export function IconLogout(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M6.4 13.4H4c-.8 0-1.4-.6-1.4-1.4V4c0-.8.6-1.4 1.4-1.4h2.4M10.4 11l3-3-3-3M13.2 8H6.2" />
    </Svg>
  );
}

/** 出错：圆圈里一个感叹号 */
export function IconAlert(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="8" cy="8" r="5.9" />
      <path d="M8 5v3.4M8 10.9h.01" />
    </Svg>
  );
}

/** 离线：信号弧线 + 一道斜线 */
export function IconOffline(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M1.8 6.1a8.8 8.8 0 0 1 3.3-1.9M8.9 4a8.8 8.8 0 0 1 5.3 2.1M4.2 8.6a5.4 5.4 0 0 1 1.9-1.1M10.9 7.9a5.4 5.4 0 0 1 .9.7M6.5 11a2.1 2.1 0 0 1 3 0" />
      <path d="m2.6 2.6 10.8 10.8" />
    </Svg>
  );
}

/** 找不到：放大镜 */
export function IconSearch(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="7.2" cy="7.2" r="4.4" />
      <path d="m10.4 10.4 3.2 3.2" />
    </Svg>
  );
}

/** 移动到…：箭头进目录 */
export function IconMove(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2.2 6.4V4.6c0-.8.6-1.4 1.4-1.4h2.6l1.4 1.5h4.8c.8 0 1.4.6 1.4 1.4v5.5c0 .8-.6 1.4-1.4 1.4H8.6" />
      <path d="M2.2 10.2h4.6M5.2 8.4l1.8 1.8-1.8 1.8" />
    </Svg>
  );
}

/** 恢复：逆时针箭头 */
export function IconRestore(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3.2 6.2A5 5 0 1 1 3 9.4" />
      <path d="M2.8 2.8v3.6h3.6" />
    </Svg>
  );
}

export function IconPencil(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="m10.4 2.9 2.7 2.7-7.6 7.6H2.8v-2.7z" />
    </Svg>
  );
}

export function IconTrash(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2.8 4.4h10.4M6.4 4.4V3c0-.4.3-.7.7-.7h1.8c.4 0 .7.3.7.7v1.4M4 4.4l.6 8.2c.1.7.6 1.2 1.3 1.2h4.2c.7 0 1.2-.5 1.3-1.2l.6-8.2" />
    </Svg>
  );
}

/** 待批阅：收件托盘里一张纸 */
export function IconInbox(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M5 2.6h6c.5 0 .9.4.9.9v4.6M4.1 8.1V3.5c0-.5.4-.9.9-.9" />
      <path d="M2.2 8.6h3.2l1 1.6h3.2l1-1.6h3.2v3.6c0 .7-.5 1.2-1.2 1.2H3.4c-.7 0-1.2-.5-1.2-1.2z" />
    </Svg>
  );
}

/** 等 Agent 取走：时钟 */
export function IconClock(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="8" cy="8" r="5.9" />
      <path d="M8 4.8V8l2.2 1.4" />
    </Svg>
  );
}
