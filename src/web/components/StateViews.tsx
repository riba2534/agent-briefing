import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { errorMessage, errorStatus, networkProblemText } from '../api';
import { isNetworkError, useOnline } from '../ui/network';
import { AppShell } from './AppShell';
import { EmptyState, Loading } from './EmptyState';
import { IconAlert, IconOffline, IconSearch } from './icons';

export { EmptyState, Loading };

/** 加载失败后要不要自动重试：没连上服务器（网络错误）、而现在已经在线。服务器返回的错误不自动重试。 */
export function shouldAutoRetry(error: unknown, online: boolean): boolean {
  return online && isNetworkError(error);
}

/** 同一份数据两次自动重试之间至少隔这么久。 */
export const AUTO_RETRY_GAP_MS = 3000;

/** 距离上一次自动重试（lastAt）还要等多久才能再试；从没试过或已经隔够了为 0。 */
export function autoRetryDelay(lastAt: number | undefined, now: number, gap = AUTO_RETRY_GAP_MS): number {
  if (lastAt === undefined) return 0;
  return Math.max(0, lastAt + gap - now);
}

/** 每个重试函数（各页面 useApiGet 的 reload，引用稳定）上一次自动重试的时间。LoadError 会随加载反复挂上卸下，所以记在模块里。 */
const lastAutoRetry = new WeakMap<() => void, number>();

/**
 * 加载失败：一句话 + 重试按钮。没连上服务器（离线）时说清楚，并在联网后自动重新加载
 * （独立窗口里没有浏览器的刷新按钮）；服务器出错时显示错误本身。
 * 「联网后」按当前在线状态判断，而不是只等离线→在线的那一刻：页面里有的列表要等上一层数据回来才挂上，那时可能早已联网。
 */
export function LoadError({ error, onRetry, compact = false }: { error: unknown; onRetry: () => void; compact?: boolean }) {
  const offline = isNetworkError(error);
  const online = useOnline();
  const retry = useRef(onRetry);
  retry.current = onRetry;
  const auto = shouldAutoRetry(error, online);
  // 自动重试前先看离上一次过了多久：哪怕「在线 + 网络错误」一直成立（例如探测能通、这个接口不通），也不会连续不停地重试
  useEffect(() => {
    if (!auto) return;
    const fn = retry.current;
    const t = window.setTimeout(() => {
      lastAutoRetry.set(fn, Date.now());
      fn();
    }, autoRetryDelay(lastAutoRetry.get(fn), Date.now()));
    return () => window.clearTimeout(t);
  }, [auto]);
  return (
    <EmptyState
      icon={offline ? <IconOffline /> : <IconAlert />}
      className={offline ? 'is-offline' : 'is-error'}
      compact={compact}
      title={offline ? '现在离线' : '没能加载出来'}
      actions={
        <button type="button" className="btn" onClick={onRetry}>
          重试
        </button>
      }
    >
      <span role="alert">{offline ? `${networkProblemText()}。联网后会自动重新加载。` : errorMessage(error)}</span>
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
