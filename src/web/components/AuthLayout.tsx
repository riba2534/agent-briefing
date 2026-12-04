import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { LogoMark } from './Logo';
import '../styles/app.css';

export interface AuthLayoutProps {
  /** 大标题，可以写成两行的一句话 */
  title: ReactNode;
  /** 标题下的一句话说明 */
  lead?: ReactNode;
  /** 色板下半部分：白纸表单卡或按钮 */
  children?: ReactNode;
  /** 显示时把焦点移到大标题上：提交后整页换成结果时用，读屏会读出新标题 */
  focusTitle?: boolean;
}

/**
 * 登录、注册、申请邀请码这类未登录页面的版式：离页面边缘留一点的大色板，居中放大号 logo、大标题和一句话，
 * 下面一张白纸表单卡。手机上色板占满宽度、圆角收小。
 */
export function AuthLayout({ title, lead, children, focusTitle = false }: AuthLayoutProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusTitle) titleRef.current?.focus();
  }, [focusTitle]);
  return (
    <main className="auth">
      <section className="auth-plate plate">
        <div className="auth-hero">
          <LogoMark className="auth-logo" />
          <div className="auth-brand">Agent Briefing</div>
          <h1 className="display auth-title" ref={titleRef} tabIndex={focusTitle ? -1 : undefined}>
            {title}
          </h1>
          {lead ? <p className="auth-lead">{lead}</p> : null}
        </div>
        {children}
      </section>
    </main>
  );
}

/** 限速时还要等多久：不到一分钟按秒，否则按分钟（向上取整）。 */
export function waitText(sec: number): string {
  const s = Math.max(1, Math.ceil(sec));
  return s < 60 ? `${s} 秒` : `${Math.ceil(s / 60)} 分钟`;
}

/** 被限速后的倒计时：lock(秒数) 之后 waitSec 每秒减一，减到 0 解除。 */
export function useRetryLock(): { waitSec: number; lock: (sec: number) => void } {
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (lockedUntil <= now) return;
    const t = window.setTimeout(() => setNow(Date.now()), 1000);
    return () => window.clearTimeout(t);
  }, [lockedUntil, now]);
  const lock = useCallback((sec: number) => {
    const t = Date.now();
    setNow(t);
    setLockedUntil(t + sec * 1000);
  }, []);
  return { waitSec: Math.max(0, Math.ceil((lockedUntil - now) / 1000)), lock };
}
