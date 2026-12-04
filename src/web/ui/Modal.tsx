import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface ModalProps {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** 底部按钮区 */
  footer?: ReactNode;
  /** 宽度，默认 520 */
  width?: number;
}

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * 居中弹窗：Esc 和点遮罩关闭；打开时把焦点放进弹窗，Tab 只在弹窗内循环，关闭后焦点回到打开前的位置。
 */
export function Modal({ title, onClose, children, footer, width = 520 }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // onClose 放进 ref：调用方每次渲染传入新函数时，不重新挂监听、不抢走输入框的焦点
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // 打开弹窗的元素：在渲染时记下（弹窗里的输入框 autoFocus 之前）；它已不在页面上时（从上一个弹窗接着打开），用挂载时的焦点
  const [renderOpener] = useState(() => (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useEffect(() => {
    const current = document.activeElement instanceof HTMLElement && !ref.current?.contains(document.activeElement) ? document.activeElement : null;
    const opener = renderOpener?.isConnected ? renderOpener : current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      const box = ref.current;
      if (e.key !== 'Tab' || !box) return;
      const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
      if (items.length === 0) {
        e.preventDefault();
        box.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === box || !box.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !box.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    if (ref.current && !ref.current.contains(document.activeElement)) ref.current.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      // 打开弹窗的按钮还在页面上时，把焦点还给它（提交成功后按钮可能已经换掉，就不管）
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [renderOpener]);
  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onCloseRef.current()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={ref} style={{ width }}>
        <h3 className="modal-title" id={titleId}>
          {title}
        </h3>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}
