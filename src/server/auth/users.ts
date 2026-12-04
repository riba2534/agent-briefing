import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import { newId } from '../lib/ids';
import { checkNewPassword, checkUsername } from '../../shared/account';
import { hashPassword } from './password';
import type { UserRow } from './rows';

export function findUserByUsername(deps: AppDeps, username: string): UserRow | undefined {
  return deps.db.get<UserRow>('SELECT * FROM users WHERE username_lower = ?', username.trim().toLowerCase());
}

export function insertUserRow(db: Db, row: UserRow): void {
  db.run(
    `INSERT INTO users (id, username, username_lower, email, password_hash, is_admin, disabled_at, created_at, password_changed_at, invite_id)
     VALUES (:id, :username, :username_lower, :email, :password_hash, :is_admin, :disabled_at, :created_at, :password_changed_at, :invite_id)`,
    { ...row },
  );
}

/** 建用户。调用方负责先校验用户名、密码格式和用户名是否已被占用。 */
export async function insertUser(
  deps: AppDeps,
  input: { username: string; password: string; email?: string | null; isAdmin?: boolean },
): Promise<UserRow> {
  const now = deps.now().toISOString();
  const row: UserRow = {
    id: newId('us'),
    username: input.username.trim(),
    username_lower: input.username.trim().toLowerCase(),
    email: input.email?.trim() || null,
    password_hash: await hashPassword(input.password),
    is_admin: input.isAdmin ? 1 : 0,
    disabled_at: null,
    created_at: now,
    password_changed_at: now,
    invite_id: null,
  };
  insertUserRow(deps.db, row);
  return row;
}

/**
 * 首次启动：库里没有任何用户时，用 ADMIN_USERNAME / ADMIN_PASSWORD 创建管理员。
 * 已有用户时什么都不做（之后改环境变量不会改密码）。日志里不打印密码。
 */
export async function ensureAdmin(deps: AppDeps, log: (msg: string) => void = console.log): Promise<'created' | 'exists' | 'missing_env'> {
  const count = deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')?.n ?? 0;
  if (count > 0) return 'exists';
  const { adminUsername, adminPassword } = deps.config;
  if (!adminUsername || !adminPassword) {
    log('库里还没有用户。设置环境变量 ADMIN_USERNAME 和 ADMIN_PASSWORD 后重启，会自动创建管理员。');
    return 'missing_env';
  }
  const userErr = checkUsername(adminUsername);
  if (userErr) throw new Error(`ADMIN_USERNAME 不合法：${userErr}`);
  const pwErr = checkNewPassword(adminPassword);
  if (pwErr) throw new Error(`ADMIN_PASSWORD 不合法：${pwErr}`);
  await insertUser(deps, { username: adminUsername, password: adminPassword, isAdmin: true });
  log(`已创建管理员 ${adminUsername}。`);
  return 'created';
}
