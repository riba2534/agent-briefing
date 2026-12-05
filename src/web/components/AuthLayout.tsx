import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useReconnect } from '../ui/network';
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

/**
 * 公开页的出错页：标题 + 一句话 + 重试按钮，旁边留一个去登录的出口（独立窗口里没有地址栏和后退）。
 * 断网导致的失败在联网后自动重试。
 */
export function AuthRetry({ title, lead, onRetry }: { title: ReactNode; lead: ReactNode; onRetry: () => void }) {
  useReconnect(onRetry);
  return (
    <AuthLayout title={title} lead={lead}>
      <div className="auth-acts">
        <button type="button" className="btn primary lg" onClick={onRetry}>
          重试
        </button>
        <Link to="/login" className="btn lg">
          去登录
        </Link>
      </div>
    </AuthLayout>
  );
}
