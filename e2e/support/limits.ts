/**
 * 顶栏、提交栏、轻提示等悬浮元素合计挡住正文这一列的高度，占视口高度的上限（方案页和汇报页共用）。
 * 门槛略高于 49f1e84（PR #10 合并后）量到的值：手机 19.9%、iPad mini 10.6%、平板竖屏 10.2%、iPad Pro 8.8%、
 * 平板横屏 14.6%、电脑 12.9%、2050 宽 10.5%（三种引擎一致）。PR #8 之前（6501429）手机 31%、平板竖屏 20%。
 * 改了提交栏、顶栏的高度要调这里时，在 PR 里写明量到的新值。
 */
export const MAX_COVER: Record<string, number> = {
  phone: 0.21,
  'ipad-mini': 0.12,
  'tablet-portrait': 0.115,
  'ipad-pro': 0.1,
  'tablet-landscape': 0.16,
  desktop: 0.14,
  wide: 0.115,
};
