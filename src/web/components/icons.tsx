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

export function IconKey(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="5.5" cy="10.5" r="2.5" />
      <path d="m7.3 8.7 5.2-5.2M10.5 5.5l1.5 1.5M12 4l1 1" />
    </Svg>
  );
}

/** 目录图标沿用样张的 CSS 画法。 */
export function FolderIcon() {
  return <i className="folder-ico" aria-hidden="true" />;
}
