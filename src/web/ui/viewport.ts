/**
 * 视口与输入方式（全站共用，启动时 main.tsx 调用一次 startViewportObserver）。在 <html> 上维护：
 *
 * - CSS 变量 --kb-inset：软键盘挡住的高度（px，没有键盘时为 0px）。iOS Safari 和安卓 Chrome 默认只缩小「可视视口」，
 *   布局视口不变，position: fixed; bottom: 0 的元素会落在键盘后面；贴底的元素改用 bottom: var(--kb-inset, 0px)，
 *   就停在键盘上方。
 * - data-kb="open"：软键盘打开（焦点在文字输入框里，并且可视视口被挡住 120px 以上）。没打开时没有这个属性。
 * - data-input="touch" | "mouse"：最近一次指针操作是手指（含触控笔）还是鼠标、触控板。同一台设备可能两种都有
 *   （iPad 接妙控键盘、触屏笔记本），所以按最近一次操作算，不按设备猜。
 * - data-display="standalone" | "browser"：从主屏幕 / 桌面图标打开的独立窗口，还是在浏览器标签页里。
 */
import { useSyncExternalStore } from 'react';

export type InputModality = 'touch' | 'mouse';
export type DisplayMode = 'standalone' | 'browser';

/** 可视视口比布局视口矮这么多以上，才算软键盘打开（排除浏览器工具栏伸缩带来的几十像素变化）。 */
export const KEYBOARD_MIN_INSET = 120;

interface ViewportState {
  kbInset: number;
  kbOpen: boolean;
  input: InputModality;
  display: DisplayMode;
}

let state: ViewportState = { kbInset: 0, kbOpen: false, input: 'mouse', display: 'browser' };
const listeners = new Set<() => void>();
let started = false;

function writeAttributes(): void {
  const root = document.documentElement;
  root.style.setProperty('--kb-inset', `${state.kbInset}px`);
  if (state.kbOpen) root.setAttribute('data-kb', 'open');
  else root.removeAttribute('data-kb');
  root.setAttribute('data-input', state.input);
  root.setAttribute('data-display', state.display);
}

function setState(patch: Partial<ViewportState>): void {
  const next = { ...state, ...patch };
  if (next.kbInset === state.kbInset && next.kbOpen === state.kbOpen && next.input === state.input && next.display === state.display) return;
  state = next;
  writeAttributes();
  for (const l of listeners) l();
}

/** 元素是不是会弹出软键盘的文字输入框。 */
export function isTextEntry(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    const nonText = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'];
    return !nonText.includes(el.type) && !el.readOnly && !el.disabled;
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

/**
 * 软键盘挡住的高度：布局视口底边到可视视口底边的距离。焦点不在文字输入框里、或页面被双指放大时按 0 算
 * （放大时可视视口本来就比布局视口小，那不是键盘）。
 */
export function keyboardInset(input: {
  layoutHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
  scale: number;
  textFocused: boolean;
}): number {
  if (!input.textFocused || input.scale > 1.01) return 0;
  return Math.max(0, Math.round(input.layoutHeight - input.visualHeight - input.visualOffsetTop));
}

function measureKeyboard(): void {
  const vv = window.visualViewport;
  const inset = vv
    ? keyboardInset({
        layoutHeight: window.innerHeight,
        visualHeight: vv.height,
        visualOffsetTop: vv.offsetTop,
        scale: vv.scale,
        textFocused: isTextEntry(document.activeElement),
      })
    : 0;
  const kbOpen = inset >= KEYBOARD_MIN_INSET;
  setState({ kbInset: kbOpen ? inset : 0, kbOpen });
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
    frame = requestAnimationFrame(measureKeyboard);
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

/** 软键盘是否打开。 */
export function isKeyboardOpen(): boolean {
  return state.kbOpen;
}

export function useInputModality(): InputModality {
  return useSyncExternalStore(subscribe, inputModality, () => 'mouse' as const);
}

export function useStandalone(): boolean {
  return useSyncExternalStore(subscribe, isStandalone, () => false);
}

export function useKeyboardOpen(): boolean {
  return useSyncExternalStore(subscribe, isKeyboardOpen, () => false);
}
