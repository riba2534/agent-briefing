import { IconClose } from '../components/icons';
import { dismissUpdatePrompt, reloadForUpdate, useUpdatePrompt } from './register';
import './update.css';

/** 「有新版本，刷新」的提示（子项 sw-update 实现）。在 AppStatus 里渲染，全站共用。 */
export function UpdatePrompt() {
  const visible = useUpdatePrompt();
  if (!visible) return null;
  return (
    <div className="update-prompt" role="status">
      <span className="update-prompt-text">有新版本</span>
      <button type="button" className="btn sm primary" onClick={reloadForUpdate}>
        刷新
      </button>
      <button type="button" className="icon-btn update-prompt-close" aria-label="关闭提示" onClick={dismissUpdatePrompt}>
        <IconClose />
      </button>
    </div>
  );
}
