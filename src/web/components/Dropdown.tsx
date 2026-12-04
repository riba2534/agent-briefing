import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

export interface DropdownProps {
  /** 触发按钮里的内容 */
  button: ReactNode;
  buttonClassName: string;
  /** 触发按钮的无障碍名称 */
  label: string;
  title?: string;
  align?: 'left' | 'right';
  className?: string;
  /** 每次打开时调用（例如按需加载空间列表） */
  onOpen?: () => void;
  /** 菜单内容；点菜单项后调用 close() */
  children: (close: () => void) => ReactNode;
}

/** 下拉菜单：点按钮开关，点外面或按 Esc 关闭。点击事件不冒泡到外层（列表行可以整体点击）。 */
export function Dropdown({ button, buttonClassName, label, title, align = 'left', className, onOpen, children }: DropdownProps) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className={`dropdown${className ? ` ${className}` : ''}`} ref={wrap} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={buttonClassName}
        aria-label={label}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {button}
      </button>
      {open ? (
        <div className={`menu${align === 'right' ? ' right' : ''}`} role="menu">
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}
