import { checkNewPassword, checkUsername } from '../../../shared/account';
import { formatInviteCode, normalizeInviteCode } from '../../../shared/invite-code';
import type { InviteCheckResponse } from '../../../shared/web-api';
import { ApiRequestError, errorMessage } from '../../api';
import { formatDateTime } from '../../ui/format';
import { retryAfterSeconds } from './nav';

export interface RegisterForm {
  /** 邀请码（旧邀请链接模式下不显示，也不校验） */
  code: string;
  username: string;
  password: string;
  confirm: string;
  email: string;
}

export type FieldErrors<K extends string> = Partial<Record<K, string>>;

/** 上一版邀请链接里的令牌（base64url）：也能填进邀请码一栏注册。 */
const LEGACY_TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;

/** 邀请码一栏的前端校验：12 位邀请码（不区分大小写，空格和连字符忽略），或旧邀请链接里的令牌。 */
export function checkInviteCodeInput(raw: string): string | null {
  const v = raw.trim();
  if (!v) return '请填写邀请码';
  if (normalizeInviteCode(v) || LEGACY_TOKEN_RE.test(v)) return null;
  return '邀请码是 12 位字母和数字，例如 7KQM-W4XR-9HZD';
}

/** 邀请码一栏失去焦点时整理成显示形式 XXXX-XXXX-XXXX；不是合法邀请码时只去掉首尾空白。 */
export function tidyInviteCodeInput(raw: string): string {
  const code = normalizeInviteCode(raw);
  return code ? formatInviteCode(code) : raw.trim();
}

/** 注册表单的前端校验，返回各字段的错误（没有错误返回空对象）。旧邀请链接模式下不校验邀请码。 */
export function validateRegister(f: RegisterForm, opts: { code?: boolean } = {}): FieldErrors<keyof RegisterForm> {
  const errors: FieldErrors<keyof RegisterForm> = {};
  if (opts.code !== false) {
    const c = checkInviteCodeInput(f.code);
    if (c) errors.code = c;
  }
  const u = checkUsername(f.username.trim());
  if (u) errors.username = u;
  const p = checkNewPassword(f.password);
  if (p) errors.password = p;
  else if (f.confirm !== f.password) errors.confirm = '两次输入的密码不一致';
  const email = f.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = '邮箱格式不对';
  return errors;
}

/** 注册页预填邀请码时，邀请码下面的检查结果。 */
export function inviteCheckText(check: InviteCheckResponse): { ok: boolean; text: string } {
  if (!check.valid) return { ok: false, text: '这个邀请码不能用：可能已用完、已过期或已吊销' };
  if (!check.expiresAt) return { ok: true, text: '长期有效' };
  return { ok: true, text: `有效，${formatDateTime(check.expiresAt)} 前可用` };
}

/** 提交注册失败后界面怎么处理。 */
export type RegisterFailure =
  | { kind: 'invite-gone' }
  | { kind: 'field'; field: keyof RegisterForm; message: string }
  | { kind: 'wait'; sec: number }
  | { kind: 'message'; message: string };

/** 把 POST /api/web/register 的错误归类。linkMode：旧邀请链接（没有邀请码输入框）。 */
export function registerFailure(err: unknown, linkMode: boolean): RegisterFailure {
  const message = errorMessage(err);
  if (!(err instanceof ApiRequestError)) return { kind: 'message', message };
  if (err.status === 429) {
    const sec = retryAfterSeconds(err);
    return sec ? { kind: 'wait', sec } : { kind: 'message', message: '尝试次数过多，请稍后再试' };
  }
  const field = err.body?.error?.field ?? null;
  if (err.code === 'invalid_invite' || field === 'code' || field === 'token') {
    return linkMode ? { kind: 'invite-gone' } : { kind: 'field', field: 'code', message };
  }
  if (err.code === 'username_taken') return { kind: 'field', field: 'username', message };
  if (field === 'username' || field === 'password' || field === 'email') return { kind: 'field', field, message };
  return { kind: 'message', message };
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
