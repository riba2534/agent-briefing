/**
 * 在服务器上重置密码（命令行 reset-password，见 cli.ts）：忘记密码时的唯一出路，网页上没有入口。
 * 临时密码只作为返回值交给调用方打印一次，不写日志、不落盘，库里只存它的 argon2id 哈希。
 */
import { randomInt } from 'node:crypto';
import type { Db } from '../db/db';
import { hashPassword } from '../auth/password';
import type { UserRow } from '../auth/rows';

/** 临时密码的字符表：小写字母和数字，去掉易混的 0、1、l、o（没有大写，也就没有 O、I），正好 32 个，每位 5 bit。 */
export const TEMP_PASSWORD_ALPHABET = '23456789abcdefghijkmnpqrstuvwxyz';
const GROUPS = 4;
const GROUP_LEN = 4;
/** 形如 k7wm-3hqa-9xer-tb2n：4 组 4 位，共 16 位随机字符、80 bit。 */
export const TEMP_PASSWORD_RE = /^[2-9a-km-np-z]{4}(-[2-9a-km-np-z]{4}){3}$/;

/** 用 node:crypto 的安全随机数生成临时密码，randomInt 没有取模偏差。 */
export function generateTempPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < GROUPS; g++) {
    let group = '';
    for (let i = 0; i < GROUP_LEN; i++) group += TEMP_PASSWORD_ALPHABET[randomInt(TEMP_PASSWORD_ALPHABET.length)];
    groups.push(group);
  }
  return groups.join('-');
}

export interface ResetPasswordResult {
  username: string;
  isAdmin: boolean;
  /** 用户已停用：密码照样重置，但仍不能登录。 */
  disabled: boolean;
  /** 临时密码原文，只交给调用方显示一次。 */
  password: string;
  /** 删掉的会话数。 */
  sessionsRevoked: number;
}

/**
 * 把用户的密码换成一个随机临时密码，并删掉这个用户的全部会话（所有设备都要重新登录）。
 * 用户名按登录同样的规则匹配（username_lower，不区分大小写）；找不到返回 null。
 * 不改 disabled_at，也不碰运行中服务进程内存里的登录限速。
 */
export async function resetPassword(db: Db, username: string, now: Date): Promise<ResetPasswordResult | null> {
  const lower = username.trim().toLowerCase();
  const found = db.get<UserRow>('SELECT * FROM users WHERE username_lower = ?', lower);
  if (!found) return null;

  const password = generateTempPassword();
  const passwordHash = await hashPassword(password);

  // 哈希期间用户可能被删掉：在事务里按 id 重新读一遍，以事务里看到的为准
  return db.tx(() => {
    const user = db.get<UserRow>('SELECT * FROM users WHERE id = ?', found.id);
    if (!user) return null;
    db.run('UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?', passwordHash, now.toISOString(), user.id);
    const { changes } = db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
    return {
      username: user.username,
      isAdmin: !!user.is_admin,
      disabled: !!user.disabled_at,
      password,
      sessionsRevoked: changes,
    };
  });
}
