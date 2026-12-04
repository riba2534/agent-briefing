import type { ReactNode } from 'react';

// 空状态和加载中。不依赖顶栏（AppShell）和图标集，登录、注册页只引这个文件，首屏不必带上登录后才用的代码。

export interface EmptyStateProps {
  /** 小色板里的记号或图标 */
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  /** 底部按钮 */
  actions?: ReactNode;
  /** 列表里的小号空状态（不放色板，留白更少） */
  compact?: boolean;
  /** 额外类名：is-page 整页、is-error 出错（色板里的图标用红墨色） */
  className?: string;
}

/** 安静的空状态：居中，一小块色板承载记号，下面标题、一句话和按钮。 */
export function EmptyState({ icon, title, children, actions, compact = false, className }: EmptyStateProps) {
  const cls = ['empty', compact ? 'compact' : null, className ?? null].filter(Boolean).join(' ');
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
        {/* 和 StatusMark 的光环同一套样式；这里直接写类名，免得登录页带上图标集 */}
        <span className="mark halo spin" aria-hidden="true" />
        {text}
      </span>
    </div>
  );
}
