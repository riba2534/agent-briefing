import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { errorMessage, errorStatus } from '../api';
import { StatusMark } from '../ui/StatusChip';
import { AppShell } from './AppShell';
import { IconAlert, IconSearch } from './icons';

export interface EmptyStateProps {
  /** 小色板里的记号或图标 */
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  /** 底部按钮 */
  actions?: ReactNode;
  /** 列表里的小号空状态（不放色板，留白更少） */
  compact?: boolean;
  /** 出错时色板里的图标用红墨色 */
  tone?: 'error';
  className?: string;
}

/** 安静的空状态：居中，一小块色板承载记号，下面标题、一句话和按钮。 */
export function EmptyState({ icon, title, children, actions, compact = false, tone, className }: EmptyStateProps) {
  const cls = ['empty', compact ? 'compact' : null, tone ? `is-${tone}` : null, className ?? null].filter(Boolean).join(' ');
  return (
    <div className={cls}>
      {icon ? (
        <div className="empty-tile plate-soft" aria-hidden="true">
          {icon}
        </div>
      ) : null}
      {title ? <h2 className="empty-title">{title}</h2> : null}
      {children ? <div className="empty-text">{children}</div> : null}
      {actions ? <div className="empty-acts">{actions}</div> : null}
    </div>
  );
}

/** 加载中：转动的光环 + 一句话。 */
export function Loading({ text = '加载中…', block = false }: { text?: string; block?: boolean }) {
  return (
    <div className={block ? 'center-pad' : 'loading-line'} role="status">
      <span className="loading-inner">
        <StatusMark kind="halo" spin />
        {text}
      </span>
    </div>
  );
}

/** 加载失败：一句话 + 重试按钮。 */
export function LoadError({ error, onRetry, compact = false }: { error: unknown; onRetry: () => void; compact?: boolean }) {
  return (
    <EmptyState
      icon={<IconAlert />}
      tone="error"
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
