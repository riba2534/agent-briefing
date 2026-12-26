/**
 * 工作台的滚动位置：换到另一块、再换回来（含浏览器后退），回到原来看到的地方；看的时候来了新数据，正在看的内容不动。
 * 记在模块里：去批阅页处理完一件事再后退回来，也能回到原位；从别处点进来的从头看起。
 */
import { Component, useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useNavigationType } from 'react-router';

const saved = new Map<string, number>();

/** 内容还不够高（自定义视图要等它报高度）时，最多等这么久再滚。 */
const WAIT_MS = 5000;

/** 滚到 y；页面还没那么高就等它长高，期间用户自己动了就不再管。返回取消的函数。 */
function scrollWhenTall(y: number): () => void {
  const reach = () => {
    window.scrollTo(0, y);
    return Math.abs(window.scrollY - y) < 2;
  };
  if (reach()) return () => {};
  const watch = new ResizeObserver(() => {
    if (reach()) stop();
  });
  const stop = () => {
    watch.disconnect();
    window.clearTimeout(timer);
    for (const type of ['wheel', 'touchstart', 'keydown'] as const) window.removeEventListener(type, stop);
  };
  const timer = window.setTimeout(stop, WAIT_MS);
  for (const type of ['wheel', 'touchstart', 'keydown'] as const) window.addEventListener(type, stop, { passive: true });
  watch.observe(document.body);
  return stop;
}

/**
 * key 是现在看的这一块（含空间和工作台）。content 是导航条下面的内容：第一次换到一块时，如果页头已经滚出去了，
 * 就停在内容开头，不把页头再拉出来。hold 为 true 时不动滚动位置（那一块自己要滚到某一条）。
 */
export function useTabScroll(key: string, content: RefObject<HTMLElement | null>, hold: boolean): void {
  const type = useNavigationType();
  const current = useRef<string | null>(null);

  useEffect(() => {
    const onScroll = () => {
      if (current.current !== null) saved.set(current.current, window.scrollY);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    // 浏览器自己的恢复会赶在新内容画出来之前，把位置记到错的那一块上
    const mode = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    return () => {
      window.removeEventListener('scroll', onScroll);
      history.scrollRestoration = mode;
    };
  }, []);

  useLayoutEffect(() => {
    const first = current.current === null;
    if (current.current === key) return;
    current.current = key;
    if (hold) return;
    const el = content.current;
    // 按导航条粘住以后的下沿算。不读 scroll-padding：点导航时焦点在导航条里，那时它是 0（见 dashboard.css）
    const nav = document.querySelector<HTMLElement>('.db-nav');
    const edge = nav ? parseFloat(getComputedStyle(nav).top) + nav.offsetHeight + parseFloat(getComputedStyle(nav).marginBottom) : 0;
    const top = el ? Math.max(0, el.getBoundingClientRect().top + window.scrollY - edge) : 0;
    if (first && type !== 'POP') saved.clear();
    const back = saved.get(key);
    return scrollWhenTall(back ?? (first ? 0 : Math.min(window.scrollY, top)));
  }, [key, content, hold, type]);
}

interface HoldScrollProps {
  /** 正在看的这一块；换了块由 useTabScroll 管。 */
  view: string;
  /** 数据、顶部提示变了就换一个值。 */
  stamp: string;
  children: ReactNode;
}

/**
 * 新内容插在上面时，正在看的那一条留在原处。多数浏览器自带滚动锚定，这里只补不支持的（Safari）：
 * 更新前记下视口里最上面那一条的位置，更新后把差的那一段滚回来。
 */
export class HoldScroll extends Component<HoldScrollProps> {
  override getSnapshotBeforeUpdate(prev: HoldScrollProps): { el: Element; top: number } | null {
    if (prev.view !== this.props.view || prev.stamp === this.props.stamp) return null;
    if (window.scrollY === 0 || CSS.supports('overflow-anchor', 'auto')) return null;
    const edge = document.querySelector('.db-nav')?.getBoundingClientRect().bottom ?? 0;
    for (const el of document.querySelectorAll('.db-content :is(h2, h3, li, p)')) {
      const { top } = el.getBoundingClientRect();
      if (top >= edge) return { el, top };
    }
    return null;
  }
  override componentDidUpdate(_props: HoldScrollProps, _state: unknown, held: { el: Element; top: number } | null): void {
    if (held?.el.isConnected) window.scrollBy(0, held.el.getBoundingClientRect().top - held.top);
  }
  override render() {
    return this.props.children;
  }
}
