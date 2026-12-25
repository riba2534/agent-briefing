/** 管理自定义视图：各版列表、编辑新的一版、预览、发布和回退。 */
export interface TemplateManagerProps {
  onClose: () => void;
  /** 换了发布的版本：页面重新取数。 */
  onChanged: () => void;
}

export function TemplateManager(_props: TemplateManagerProps) {
  return null;
}
