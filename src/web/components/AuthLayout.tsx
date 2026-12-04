import type { ReactNode } from 'react';
import { LogoMark } from './Logo';
import '../styles/app.css';

export interface AuthLayoutProps {
  /** 大标题，可以写成两行的一句话 */
  title: ReactNode;
  /** 标题下的一句话说明 */
  lead?: ReactNode;
  /** 色板下半部分：白纸表单卡或按钮 */
  children?: ReactNode;
}

/**
 * 登录、注册这类未登录页面的版式：离页面边缘留一点的大色板，居中放大号 logo、大标题和一句话，
 * 下面一张白纸表单卡。手机上色板占满宽度、圆角收小。
 */
export function AuthLayout({ title, lead, children }: AuthLayoutProps) {
  return (
    <main className="auth">
      <section className="auth-plate plate">
        <div className="auth-hero">
          <LogoMark className="auth-logo" />
          <div className="auth-brand">Agent Briefing</div>
          <h1 className="display auth-title">{title}</h1>
          {lead ? <p className="auth-lead">{lead}</p> : null}
        </div>
        {children}
      </section>
    </main>
  );
}
