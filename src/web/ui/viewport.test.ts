import { describe, expect, it } from 'vitest';
import { isZoomed, keyboardState } from './viewport';

const base = { layoutHeight: 800, visualHeight: 800, visualOffsetTop: 0, scale: 1, textFocused: true };

describe('keyboardState', () => {
  it('可视视口被键盘挡住时算作打开，贴底元素抬高挡住的高度', () => {
    expect(keyboardState({ ...base, visualHeight: 460 })).toEqual({ open: true, inset: 340 });
  });
  it('键盘打开时滚动页面（offsetTop 变化）：一直算作打开，抬高的距离跟着可视视口底边变，最小到 0', () => {
    expect(keyboardState({ ...base, visualHeight: 460, visualOffsetTop: 120 })).toEqual({ open: true, inset: 220 });
    // 挡住的部分不到 120px 了，键盘还是开着的（以前会被当成收起，让开的提交栏冒出来）
    expect(keyboardState({ ...base, visualHeight: 460, visualOffsetTop: 300 })).toEqual({ open: true, inset: 40 });
    expect(keyboardState({ ...base, visualHeight: 460, visualOffsetTop: 340 })).toEqual({ open: true, inset: 0 });
    expect(keyboardState({ ...base, visualHeight: 460, visualOffsetTop: 400 })).toEqual({ open: true, inset: 0 });
  });
  it('可视视口只矮了工具栏、快捷栏那么一点（不到 120px）时不算键盘', () => {
    expect(keyboardState({ ...base, visualHeight: 730 })).toEqual({ open: false, inset: 0 });
    expect(keyboardState({ ...base, visualHeight: 745, visualOffsetTop: 30 })).toEqual({ open: false, inset: 0 });
  });
  it('工具栏收起、窗口变大小时布局视口和可视视口一起变，不算键盘', () => {
    expect(keyboardState({ ...base, layoutHeight: 860, visualHeight: 860 })).toEqual({ open: false, inset: 0 });
    expect(keyboardState({ ...base, layoutHeight: 600, visualHeight: 600, textFocused: false })).toEqual({ open: false, inset: 0 });
  });
  it('键盘收起后 offsetTop 没归零（iOS 26 的问题）也不算键盘', () => {
    expect(keyboardState({ ...base, visualOffsetTop: 260 })).toEqual({ open: false, inset: 0 });
  });
  it('焦点不在输入框里、或页面被双指放大时不算键盘', () => {
    expect(keyboardState({ ...base, visualHeight: 460, textFocused: false })).toEqual({ open: false, inset: 0 });
    expect(keyboardState({ ...base, visualHeight: 400, scale: 2 })).toEqual({ open: false, inset: 0 });
  });
});

describe('isZoomed', () => {
  it('比例超过 1 一点点以上才算放大', () => {
    expect(isZoomed(1)).toBe(false);
    expect(isZoomed(1.005)).toBe(false);
    expect(isZoomed(1.5)).toBe(true);
  });
});
