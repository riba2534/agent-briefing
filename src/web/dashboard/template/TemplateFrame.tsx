/** 自定义视图：在沙箱 iframe 里显示发布的（或正在预览的）模板。 */
import type { DashboardTemplateRef } from '../../../shared/dashboard/web';

export interface TemplateFrameProps {
  template: DashboardTemplateRef;
  /** 没有加载出来或画的时候出错：页面换回默认视图，reason 是一句给人看的原因。 */
  onFailed: (reason: string) => void;
}

export function TemplateFrame(_props: TemplateFrameProps) {
  return null;
}
