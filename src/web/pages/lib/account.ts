import { checkNewPassword, checkUsername } from '../../../shared/account';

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
