import { Link } from 'react-router';
import { errorMessage } from '../api';
import { errorStatus } from '../pages/lib/nav';

/** 加载失败：一句话 + 重试按钮。 */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="card empty-state">
      <p className="error-text">{errorMessage(error)}</p>
      <button type="button" className="btn" onClick={onRetry}>
        重试
      </button>
    </div>
  );
}

/** 空间不存在或不属于当前用户（接口一律 404）。 */
export function SpaceMissing() {
  return (
    <div className="page-pad">
      <div className="card empty-state">
        <h2>找不到这个空间</h2>
        <p className="muted">空间可能已被删除，或者不属于当前账号。</p>
        <Link to="/" className="btn">
          回到空间列表
        </Link>
      </div>
    </div>
  );
}

/** 拉空间失败时：404 显示「找不到」，其他错误给重试。 */
export function SpaceLoadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (errorStatus(error) === 404) return <SpaceMissing />;
  return (
    <div className="page-pad">
      <LoadError error={error} onRetry={onRetry} />
    </div>
  );
}
