import type { InviteDTO } from '../../../shared/web-api';

// 规则与服务端 src/server/auth/password.ts 保持一致（那边依赖 node:crypto，前端不能直接引用）。
export const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 256;

export function checkUsername(username: string): string | null {
  return USERNAME_RE.test(username) ? null : '用户名为 3–32 位字母、数字、下划线、点或连字符';
}

export function checkNewPassword(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `密码至少 ${PASSWORD_MIN} 个字符`;
  if (password.length > PASSWORD_MAX) return `密码最多 ${PASSWORD_MAX} 个字符`;
  return null;
}

export interface RegisterForm {
  username: string;
  password: string;
  confirm: string;
  email: string;
}

export type FieldErrors<K extends string> = Partial<Record<K, string>>;

/** 注册表单的前端校验，返回各字段的错误（没有错误返回空对象）。 */
export function validateRegister(f: RegisterForm): FieldErrors<keyof RegisterForm> {
  const errors: FieldErrors<keyof RegisterForm> = {};
  const u = checkUsername(f.username.trim());
  if (u) errors.username = u;
  const p = checkNewPassword(f.password);
  if (p) errors.password = p;
  else if (f.confirm !== f.password) errors.confirm = '两次输入的密码不一致';
  const email = f.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = '邮箱格式不对';
  return errors;
}

export interface PasswordForm {
  current: string;
  next: string;
  confirm: string;
}

export function validatePasswordChange(f: PasswordForm): FieldErrors<keyof PasswordForm> {
  const errors: FieldErrors<keyof PasswordForm> = {};
  if (!f.current) errors.current = '请输入当前密码';
  const p = checkNewPassword(f.next);
  if (p) errors.next = p;
  else if (f.confirm !== f.next) errors.confirm = '两次输入的新密码不一致';
  return errors;
}

/** 邀请的状态文字和颜色（chip 的类名）。 */
export function inviteStatus(invite: InviteDTO, now: Date = new Date()): { label: string; tone: 'pending' | 'reviewed' | 'archived' } {
  switch (invite.status) {
    case 'used':
      return { label: invite.usedByUsername ? `已使用 · ${invite.usedByUsername}` : '已使用', tone: 'reviewed' };
    case 'revoked':
      return { label: '已撤销', tone: 'archived' };
    case 'expired':
      return { label: '已过期', tone: 'archived' };
    default: {
      const ms = new Date(invite.expiresAt).getTime() - now.getTime();
      if (!Number.isFinite(ms)) return { label: '未使用', tone: 'pending' };
      if (ms <= 0) return { label: '已过期', tone: 'archived' };
      const hours = Math.ceil(ms / 3600_000);
      const left = hours < 24 ? `${hours} 小时后过期` : `${Math.ceil(hours / 24)} 天后过期`;
      return { label: `未使用 · ${left}`, tone: 'pending' };
    }
  }
}
