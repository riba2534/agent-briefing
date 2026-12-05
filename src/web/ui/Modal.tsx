import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';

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

/** 弹窗宽度写进 CSS 变量 --modal-w：电脑上按它限宽，手机上（底部面板）由样式改成撑满。 */
export function modalStyle(width: number): CSSProperties {
  return { '--modal-w': `${width}px` } as CSSProperties;
}

/** 点遮罩关弹窗的时机：鼠标按下就关（和以前一样）；手指、触控笔等这次点按结束（click）再关，免得弹窗先消失、后续的 click 落到下面的页面上。 */
export function maskClosesOnPress(pointerType: string): boolean {
  return pointerType === 'mouse';
}

/**
 * 弹窗：电脑上居中，手机上（≤760，见 base.css）是从底部出现的面板。Esc 和点遮罩关闭；
 * 打开时把焦点放进弹窗，焦点只在弹窗内循环，关闭后焦点回到打开前的位置。
 */
export function Modal({ title, onClose, children, footer, width = 520 }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // onClose 放进 ref：调用方每次渲染传入新函数时，不重新挂监听、不抢走输入框的焦点
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // 打开弹窗的元素：在渲染时记下（弹窗里的输入框 autoFocus 之前）；它已不在页面上时（从上一个弹窗接着打开），用挂载时的焦点
  /** 这次按下是不是落在遮罩上（而不是弹窗里按下、拖到外面松开） */
  const maskDown = useRef(false);
  const [renderOpener] = useState(() => (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useEffect(() => {
    const current = document.activeElement instanceof HTMLElement && !ref.current?.contains(document.activeElement) ? document.activeElement : null;
    const opener = renderOpener?.isConnected ? renderOpener : current;
    /** 弹窗里能用 Tab 走到的元素（看得见、没禁用、tabindex 不是 -1） */
    const focusables = (box: HTMLElement) =>
      Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
    let backwards = false;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // 捕获阶段处理并拦下：Esc 只关最上面的弹窗，不连带关掉抽屉、底部面板
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      const box = ref.current;
      if (e.key !== 'Tab' || !box) return;
      backwards = e.shiftKey;
      const items = focusables(box);
      if (items.length === 0) {
        e.preventDefault();
        box.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === box)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    // 兜底：焦点不管怎么跑到了弹窗外（单选组只占一个 Tab 停靠点、可聚焦的滚动区等），都拉回弹窗的首个或末个元素
    const onFocusIn = (e: FocusEvent) => {
      const box = ref.current;
      if (!box || (e.target instanceof Node && box.contains(e.target))) return;
      const items = focusables(box);
      (items.length === 0 ? box : backwards ? items[items.length - 1]! : items[0]!).focus({ preventScroll: true });
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocusIn);
    if (ref.current && !ref.current.contains(document.activeElement)) ref.current.focus();
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocusIn);
      // 打开弹窗的按钮还在页面上时，把焦点还给它（提交成功后按钮可能已经换掉，就不管）
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [renderOpener]);
  return (
    <div
      className="modal-mask"
      onPointerDown={(e) => {
        maskDown.current = e.target === e.currentTarget;
        if (maskDown.current && maskClosesOnPress(e.pointerType)) onCloseRef.current();
      }}
      onClick={(e) => {
        if (maskDown.current && e.target === e.currentTarget) onCloseRef.current();
        maskDown.current = false;
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={ref} style={modalStyle(width)}>
        <h3 className="modal-title" id={titleId}>
          {title}
        </h3>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}
