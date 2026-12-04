import { Link } from 'react-router';
import { errorMessage, errorStatus } from '../api';
import { AppShell } from './AppShell';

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
function SpaceMissing() {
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

/** 空间还没拿到时的整页：加载中；失败时 404 显示「找不到」，其他错误给重试。 */
export function SpaceNotReady({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  let body = <div className="center-pad">加载中…</div>;
  if (errorStatus(error) === 404) body = <SpaceMissing />;
  else if (error) {
    body = (
      <div className="page-pad">
        <LoadError error={error} onRetry={onRetry} />
      </div>
    );
  }
  return <AppShell>{body}</AppShell>;
}
