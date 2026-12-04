/** 用户名和密码规则：网页表单先校验一遍，服务端再按同一套规则校验。 */
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 256;

/** 校验新密码，返回错误信息或 null。 */
export function checkNewPassword(password: string): string | null {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return `密码至少 ${PASSWORD_MIN} 个字符`;
  if (password.length > PASSWORD_MAX) return `密码最多 ${PASSWORD_MAX} 个字符`;
  return null;
}

export function checkUsername(username: string): string | null {
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    return '用户名为 3–32 位字母、数字、下划线、点或连字符';
  }
  return null;
}
