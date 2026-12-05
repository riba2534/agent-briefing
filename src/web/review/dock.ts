/**
 * 批阅页底部提交栏（dock）和程序滚动的配合。
 *
 * 提交栏贴底悬浮（position: sticky），正文在它后面滚过。跳到某一题、某条批注时，浏览器自带的 scrollIntoView 只认视口，
 * 会把目标摆到提交栏后面；这里按「顶栏以下、提交栏以上」这段没被挡住的区域来算滚动位置。
 * 提交栏的高度写到 <html> 的 CSS 变量 --dock-h 上，轻提示和 scroll-padding-bottom（键盘 Tab、浏览器自己滚到焦点处）按它让位。
 */
import { useEffect, type RefObject } from 'react';

/** 视口里没被顶栏和提交栏挡住的一段（视口坐标，单位 px）。 */
export interface ClearBand {
  top: number;
  bottom: number;
}

/** 目标离这段区域的上下边至少留出的距离。 */
const MARGIN = 12;

/**
 * 把一个元素（rect 是它当前的视口坐标）放进 band 时，页面应该滚到的位置；已经完整露出、不用滚时返回 null。
 * - center：放在区域中间；比区域高时顶端对齐区域上沿（先看到开头）。
 * - nearest：只滚到刚好露出：在区域上面就对齐上沿，在下面就对齐下沿；比区域高时对齐上沿。
 */
export function clearScrollTop(rect: { top: number; bottom: number }, scrollY: number, band: ClearBand, mode: 'center' | 'nearest'): number | null {
  const height = rect.bottom - rect.top;
  const room = band.bottom - band.top - 2 * MARGIN;
  const alignTop = scrollY + rect.top - (band.top + MARGIN);
  const inside = rect.top >= band.top + MARGIN - 0.5 && rect.bottom <= band.bottom - MARGIN + 0.5;
  if (height > room) return Math.abs(rect.top - (band.top + MARGIN)) < 1 ? null : Math.max(0, alignTop);
  if (mode === 'nearest') {
    if (inside) return null;
    return Math.max(0, rect.top < band.top + MARGIN ? alignTop : scrollY + rect.bottom - (band.bottom - MARGIN));
  }
  const target = scrollY + rect.top - (band.top + (band.bottom - band.top - height) / 2);
  return Math.abs(target - scrollY) < 1 ? null : Math.max(0, target);
}

/** 提交栏贴底时挡住的高度：提交栏的高度加上它离屏幕底边的距离。提交栏没有悬浮（例如页面被放大）或让开了时为 0。 */
export function dockClearance(): number {
  const dock = document.querySelector<HTMLElement>('.review-page .dock');
  const bar = dock?.querySelector<HTMLElement>('.submit-bar');
  if (!dock || !bar) return 0;
  const cs = getComputedStyle(dock);
  if ((cs.position !== 'sticky' && cs.position !== 'fixed') || cs.visibility === 'hidden') return 0;
  return bar.getBoundingClientRect().height + (Number.parseFloat(cs.bottom) || 0);
}

/** 当前视口里没被挡住的区域：上沿是顶栏的下沿，下沿是提交栏贴底时的上沿；键盘打开时不超过可视视口。 */
export function clearBand(): ClearBand {
  const topbar = document.querySelector('.topbar');
  const vv = window.visualViewport;
  const visTop = vv ? vv.offsetTop : 0;
  const visBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const top = Math.max(topbar ? topbar.getBoundingClientRect().bottom : 0, visTop);
  return { top, bottom: Math.min(window.innerHeight - dockClearance(), visBottom) };
}

/** 平滑滚动，让 target（元素或一段文字）完整露在顶栏和提交栏之间。 */
export function scrollIntoClearView(target: Element | Range, mode: 'center' | 'nearest' = 'center'): void {
  const top = clearScrollTop(target.getBoundingClientRect(), window.scrollY, clearBand(), mode);
  if (top !== null) window.scrollTo({ top, behavior: 'smooth' });
}

/** 量提交栏的高度，写到 <html> 的 --dock-h 上；卸载时去掉。 */
export function useDockHeight(barRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const bar = barRef.current;
    const root = document.documentElement;
    if (!bar) return;
    const write = () => root.style.setProperty('--dock-h', `${Math.round(bar.getBoundingClientRect().height)}px`);
    write();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(write) : null;
    ro?.observe(bar);
    return () => {
      ro?.disconnect();
      root.style.removeProperty('--dock-h');
    };
  }, [barRef]);
}

/**
 * 用 Tab 键把焦点移到被顶栏或提交栏挡住的控件上时，把它滚出来。Chrome 滚到焦点处时认 scroll-padding-bottom，
 * Safari 不认，所以等浏览器自己滚完（下一帧）再看一次。只管 Tab：跳题、J/K 等程序聚焦有自己的滚动，不能被打断。
 */
export function useRevealTabFocus(): void {
  useEffect(() => {
    let tabAt = -Infinity;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') tabAt = performance.now();
    };
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target;
      if (performance.now() - tabAt > 500 || !(el instanceof HTMLElement) || !el.closest('.review-main') || el.closest('.dock')) return;
      requestAnimationFrame(() => {
        // 选项的单选、多选框很小，按整个选项（含说明文字）算
        if (document.activeElement === el) scrollIntoClearView(el.closest('.opt') ?? el, 'nearest');
      });
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, []);
}
