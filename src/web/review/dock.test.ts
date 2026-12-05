import { describe, expect, it } from 'vitest';
import { clearScrollTop } from './dock';

// 平板竖屏：视口 1180 高，顶栏下沿 64，提交栏贴底时上沿 1100（一行 64 + 离底 16）
const band = { top: 64, bottom: 1100 };

describe('clearScrollTop：跳到题目、批注时摆在顶栏和提交栏之间', () => {
  it('center：放在没被挡住的区域中间，而不是整个视口的中间（视口中间会让卡片底部落到提交栏后面）', () => {
    // 一张 600 高的卡片，现在在 2000–2600（视口坐标），页面滚在 3000
    const top = clearScrollTop({ top: 2000, bottom: 2600 }, 3000, band, 'center');
    // 区域中间：上沿 64 + (1036 - 600) / 2 = 282
    expect(top).toBe(3000 + 2000 - 282);
    const after = { top: 282, bottom: 882 };
    expect(after.top).toBeGreaterThanOrEqual(band.top);
    expect(after.bottom).toBeLessThanOrEqual(band.bottom);
  });

  it('center：比区域还高的卡片顶端对齐区域上沿（先看到题干），不会把开头藏到顶栏后面', () => {
    // 手机：视口 844，顶栏 56，提交栏贴底占 112
    const phone = { top: 56, bottom: 732 };
    expect(clearScrollTop({ top: 900, bottom: 1620 }, 500, phone, 'center')).toBe(500 + 900 - 68);
    // 已经对齐了就不再滚
    expect(clearScrollTop({ top: 68, bottom: 788 }, 500, phone, 'center')).toBeNull();
  });

  it('nearest：完整露出就不滚；在提交栏后面就滚到刚好露在提交栏上方；在顶栏后面就滚到顶栏下方', () => {
    expect(clearScrollTop({ top: 300, bottom: 400 }, 1000, band, 'nearest')).toBeNull();
    // 选项在 1050–1120：被提交栏挡住，往下滚到底边离提交栏 12px
    expect(clearScrollTop({ top: 1050, bottom: 1120 }, 1000, band, 'nearest')).toBe(1000 + 1120 - (1100 - 12));
    expect(clearScrollTop({ top: 20, bottom: 90 }, 1000, band, 'nearest')).toBe(1000 + 20 - (64 + 12));
  });

  it('不会算出负的滚动位置', () => {
    expect(clearScrollTop({ top: 70, bottom: 120 }, 0, band, 'center')).toBe(0);
    expect(clearScrollTop({ top: 10, bottom: 40 }, 0, band, 'nearest')).toBe(0);
  });

  it('提交栏没有悬浮（页面放大后回到文档流）时，区域下沿就是视口底边', () => {
    const open = { top: 64, bottom: 1180 };
    expect(clearScrollTop({ top: 1100, bottom: 1150 }, 0, open, 'nearest')).toBeNull();
    expect(clearScrollTop({ top: 1100, bottom: 1150 }, 0, band, 'nearest')).toBe(1150 - 1088);
  });
});
