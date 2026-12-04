import { useEffect, useRef, type ReactNode } from 'react';

export interface ModalProps {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** 底部按钮区 */
  footer?: ReactNode;
  /** 宽度，默认 520 */
  width?: number;
}

/** 居中弹窗：Esc 和点遮罩关闭，打开时把焦点放进弹窗。 */
export function Modal({ title, onClose, children, footer, width = 520 }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  // onClose 放进 ref：调用方每次渲染传入新函数时，不重新挂监听、不抢走输入框的焦点
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onCloseRef.current()}>
      <div className="modal" role="dialog" aria-modal="true" tabIndex={-1} ref={ref} style={{ width }}>
        <h3 className="modal-title">{title}</h3>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}
