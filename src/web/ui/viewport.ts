/**
 * 视口与输入方式（全站共用，启动时 main.tsx 调用一次 startViewportObserver）。在 <html> 上维护：
 *
 * - CSS 变量 --kb-inset：贴底的元素要抬高多少才停在键盘上方（px，键盘没打开时为 0px）。iOS Safari 和安卓 Chrome 默认只缩小
 *   「可视视口」，布局视口不变，position: fixed; bottom: 0 的元素会落在键盘后面；贴底的元素改用 bottom: var(--kb-inset, 0px)，
 *   就停在键盘上方。键盘打开时滚动页面，可视视口会在布局视口里上下移动（offsetTop 变化），这个值跟着变，最小到 0。
 * - data-kb="open"：软键盘打开（焦点在文字输入框里，没有被双指放大，并且可视视口比布局视口矮 120px 以上）。只看键盘的高度，
 *   不看页面滚到哪，所以键盘打开时滚动页面不会在「打开」「收起」之间来回跳。没打开时没有这个属性。
 * - data-zoom="in"：页面被双指放大了。贴底悬浮的元素是按布局视口摆放的，放大后会跟着页面一起移动、还会被放大，挡住更多内容，
 *   所以这时让它们回到文档流里（见 review.css）。没放大时没有这个属性。
 * - data-input="touch" | "mouse"：最近一次指针操作是手指（含触控笔）还是鼠标、触控板。同一台设备可能两种都有
 *   （iPad 接妙控键盘、触屏笔记本），所以按最近一次操作算，不按设备猜。
 * - data-display="standalone" | "browser"：从主屏幕 / 桌面图标打开的独立窗口，还是在浏览器标签页里。
 */
import { useSyncExternalStore } from 'react';

export type InputModality = 'touch' | 'mouse';
type DisplayMode = 'standalone' | 'browser';

/** 可视视口比布局视口矮这么多以上，才算软键盘打开（排除浏览器工具栏伸缩带来的几十像素变化）。 */
const KEYBOARD_MIN_INSET = 120;
/** 可视视口的缩放比例超过它就算被双指放大了。 */
const ZOOM_MIN_SCALE = 1.01;

interface ViewportState {
  /** 软键盘是否打开。 */
  kbOpen: boolean;
  /** 贴底的元素要抬高的距离（见 keyboardState）；键盘没打开时为 0。 */
  kbInset: number;
  /** 页面是否被双指放大。 */
  zoomed: boolean;
  input: InputModality;
  display: DisplayMode;
}

let state: ViewportState = { kbOpen: false, kbInset: 0, zoomed: false, input: 'mouse', display: 'browser' };
const listeners = new Set<() => void>();
let started = false;

function writeAttributes(): void {
  const root = document.documentElement;
  root.style.setProperty('--kb-inset', `${state.kbInset}px`);
  if (state.kbOpen) root.setAttribute('data-kb', 'open');
  else root.removeAttribute('data-kb');
  if (state.zoomed) root.setAttribute('data-zoom', 'in');
  else root.removeAttribute('data-zoom');
  root.setAttribute('data-input', state.input);
  root.setAttribute('data-display', state.display);
}

function setState(patch: Partial<ViewportState>): void {
  const next = { ...state, ...patch };
  if ((Object.keys(next) as (keyof ViewportState)[]).every((k) => next[k] === state[k])) return;
  state = next;
  writeAttributes();
  for (const l of listeners) l();
}

/** 元素是不是会弹出软键盘的文字输入框。 */
function isTextEntry(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    const nonText = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'];
    return !nonText.includes(el.type) && !el.readOnly && !el.disabled;
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

export interface ViewportMetrics {
  /** 布局视口的高度（window.innerHeight）。 */
  layoutHeight: number;
  visualHeight: number;
  /** 可视视口的上沿在布局视口里的位置（键盘打开时滚动页面会变）。 */
  visualOffsetTop: number;
  scale: number;
  /** 焦点在会弹出软键盘的文字输入框里。 */
  textFocused: boolean;
}

/**
 * 软键盘的状态。
 * - open：键盘的高度（布局视口比可视视口高出的部分）够 KEYBOARD_MIN_INSET，并且焦点在文字输入框里、页面没有被放大
 *   （放大时可视视口本来就比布局视口小，那不是键盘）。只看高度、不看 offsetTop：键盘打开时滚动页面，可视视口在布局视口里
 *   上下移动，offsetTop 跟着变，用它判断会在「打开」「收起」之间来回跳，让开的提交栏会突然冒出来。
 * - inset：布局视口底边到可视视口底边的距离，贴底的元素抬高这么多就停在键盘上方；随页面滚动变化，最小到 0。
 */
export function keyboardState(m: ViewportMetrics): { open: boolean; inset: number } {
  if (!m.textFocused || isZoomed(m.scale)) return { open: false, inset: 0 };
  const height = m.layoutHeight - m.visualHeight;
  if (height < KEYBOARD_MIN_INSET) return { open: false, inset: 0 };
  return { open: true, inset: Math.max(0, Math.round(height - m.visualOffsetTop)) };
}

/** 页面是否被双指放大。 */
export function isZoomed(scale: number): boolean {
  return scale > ZOOM_MIN_SCALE;
}

function measureViewport(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const kb = keyboardState({
    layoutHeight: window.innerHeight,
    visualHeight: vv.height,
    visualOffsetTop: vv.offsetTop,
    scale: vv.scale,
    textFocused: isTextEntry(document.activeElement),
  });
  setState({ kbOpen: kb.open, kbInset: kb.inset, zoomed: isZoomed(vv.scale) });
}

function detectDisplay(): DisplayMode {
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: fullscreen)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return standalone ? 'standalone' : 'browser';
}

/** 启动监听。重复调用无效。 */
export function startViewportObserver(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const coarse = window.matchMedia?.('(hover: none), (pointer: coarse)').matches ?? false;
  state = { ...state, input: coarse ? 'touch' : 'mouse', display: detectDisplay() };
  writeAttributes();

  window.addEventListener(
    'pointerdown',
    (e) => {
      setState({ input: e.pointerType === 'mouse' ? 'mouse' : 'touch' });
    },
    { capture: true, passive: true },
  );

  let frame = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(measureViewport);
  };
  window.visualViewport?.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  // 焦点进出输入框时键盘随之开合，可视视口的 resize 有时晚到或不来，焦点变化时也量一次，过一会儿再量一次
  const onFocusChange = () => {
    schedule();
    window.setTimeout(schedule, 350);
  };
  document.addEventListener('focusin', onFocusChange);
  document.addEventListener('focusout', onFocusChange);
  // 打开页面时可能已经是放大的（例如刷新前放大过）
  schedule();

  const mq = window.matchMedia?.('(display-mode: standalone)');
  mq?.addEventListener?.('change', () => setState({ display: detectDisplay() }));
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** 最近一次是用手指还是鼠标操作。 */
export function inputModality(): InputModality {
  return state.input;
}

/** 是否在独立窗口（从主屏幕、桌面图标打开）里运行。 */
export function isStandalone(): boolean {
  return state.display === 'standalone';
}

export function useInputModality(): InputModality {
  return useSyncExternalStore(subscribe, inputModality, () => 'mouse' as const);
}

export function useStandalone(): boolean {
  return useSyncExternalStore(subscribe, isStandalone, () => false);
}
