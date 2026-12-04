import { Link } from 'react-router';
import { errorMessage, errorStatus } from '../api';
import { AppShell } from './AppShell';
import { EmptyState, Loading } from './EmptyState';
import { IconAlert, IconSearch } from './icons';

export { EmptyState, Loading };

/** 加载失败：一句话 + 重试按钮。 */
export function LoadError({ error, onRetry, compact = false }: { error: unknown; onRetry: () => void; compact?: boolean }) {
  return (
    <EmptyState
      icon={<IconAlert />}
      className="is-error"
      compact={compact}
      title="没能加载出来"
      actions={
        <button type="button" className="btn" onClick={onRetry}>
          重试
        </button>
      }
    >
      <span role="alert">{errorMessage(error)}</span>
    </EmptyState>
  );
}

/** 空间不存在或不属于当前用户（接口一律 404）。 */
function SpaceMissing() {
  return (
    <div className="page-pad">
      <EmptyState
        className="is-page"
        icon={<IconSearch />}
        title="找不到这个空间"
        actions={
          <Link to="/" className="btn primary">
            回到空间列表
          </Link>
        }
      >
        空间可能已被删除，或者不属于当前账号。
      </EmptyState>
    </div>
  );
}

/** 空间还没拿到时的整页：加载中；失败时 404 显示「找不到」，其他错误给重试。 */
export function SpaceNotReady({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  let body = <Loading block />;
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
