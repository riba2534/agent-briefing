import { describe, expect, it } from 'vitest';
import { keyboardInset } from './viewport';

const base = { layoutHeight: 800, visualHeight: 800, visualOffsetTop: 0, scale: 1, textFocused: true };

describe('keyboardInset', () => {
  it('可视视口被键盘挡住时返回挡住的高度', () => {
    expect(keyboardInset({ ...base, visualHeight: 460 })).toBe(340);
  });
  it('可视视口被页面滚动推上去时扣掉 offsetTop', () => {
    expect(keyboardInset({ ...base, visualHeight: 460, visualOffsetTop: 120 })).toBe(220);
  });
  it('焦点不在输入框里、或页面被放大时按 0 算', () => {
    expect(keyboardInset({ ...base, visualHeight: 460, textFocused: false })).toBe(0);
    expect(keyboardInset({ ...base, visualHeight: 400, scale: 2 })).toBe(0);
  });
  it('不会是负数', () => {
    expect(keyboardInset({ ...base, visualHeight: 900 })).toBe(0);
  });
});
