import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';

export interface DropdownProps {
  /** 触发按钮里的内容 */
  button: ReactNode;
  buttonClassName: string;
  /** 触发按钮的无障碍名称 */
  label: string;
  title?: string;
  align?: 'left' | 'right';
  className?: string;
  /** 菜单额外的类名（例如更宽的空间切换菜单） */
  menuClassName?: string;
  /** 每次打开时调用（例如按需加载空间列表） */
  onOpen?: () => void;
  /** 菜单内容是否已就绪；按需加载的菜单在加载完之前传 false，键盘打开时等就绪后再把焦点放进第一项 */
  ready?: boolean;
  /** 菜单内容；点菜单项后调用 close() */
  children: (close: () => void) => ReactNode;
}

const ITEM = '[role="menuitem"]:not(:disabled)';

/**
 * 下拉菜单：点按钮开关，点外面、按 Esc 或 Tab 离开时关闭；Esc 关闭后焦点回到按钮。
 * 用键盘打开时焦点进第一项，上下方向键在菜单项之间移动。点击事件不冒泡到外层（列表行可以整体点击）。
 */
export function Dropdown({
  button,
  buttonClassName,
  label,
  title,
  align = 'left',
  className,
  menuClassName,
  onOpen,
  ready = true,
  children,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  /** 这次是用键盘打开的：打开后把焦点放进第一项 */
  const viaKeyboard = useRef(false);
  const close = useCallback(() => {
    // 焦点在菜单里（点了某一项）时先还给触发按钮：菜单项随后被移除，接着打开的弹窗关闭后也能把焦点还到这里
    if (wrap.current && wrap.current.contains(document.activeElement)) trigger.current?.focus();
    setOpen(false);
  }, []);

  // 键盘打开：菜单内容就绪后焦点进第一项
  useEffect(() => {
    if (!open || !ready || !viaKeyboard.current) return;
    viaKeyboard.current = false;
    menu.current?.querySelector<HTMLElement>(ITEM)?.focus();
  }, [open, ready]);

  useEffect(() => {
    if (!open) return;
    // pointerdown 而不是 mousedown：手指按下（包括开始滑动）就收起，不等触屏模拟出来的鼠标事件
    const onDown = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const inside = !!wrap.current && wrap.current.contains(document.activeElement);
      setOpen(false);
      if (inside) trigger.current?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const moveFocus = (e: ReactKeyboardEvent) => {
    if (!open || !menu.current) return;
    const items = Array.from(menu.current.querySelectorAll<HTMLElement>(ITEM));
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = at < 0 ? 0 : (at + 1) % items.length;
    else if (e.key === 'ArrowUp') next = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    items[next]!.focus();
  };

  return (
    <div
      className={`dropdown${className ? ` ${className}` : ''}`}
      ref={wrap}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={moveFocus}
      onBlur={(e) => {
        // Tab 离开整个下拉区域时收起
        if (open && wrap.current && e.relatedTarget && !wrap.current.contains(e.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={buttonClassName}
        aria-label={label}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          if (!open) {
            viaKeyboard.current = e.detail === 0;
            onOpen?.();
          }
          setOpen(!open);
        }}
      >
        {button}
      </button>
      {open ? (
        <div ref={menu} className={`menu${align === 'right' ? ' right' : ''}${menuClassName ? ` ${menuClassName}` : ''}`} role="menu">
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}
