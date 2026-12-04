/** 账号相关的服务函数：邀请、注册、改密码、用户列表。路由在 routes/web-auth.ts。 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import { destroyUserSessions } from '../auth/session';
import { hashPassword, verifyPassword } from '../auth/password';
import { findUserByUsername, insertUserRow } from '../auth/users';
import type { InviteRow, UserRow } from '../auth/rows';
import { badRequest, conflict, notFound } from '../lib/errors';
import { newId, randomToken, sha256Hex } from '../lib/ids';
import { checkNewPassword, checkUsername } from '../../shared/account';
import type { InviteDTO, UserDTO } from '../../shared/web-api';
import { inviteStatus, toInviteDTO, toUserDTO } from './dto';
import { rateLimited, type PasswordChangeLimiter } from './login-limit';

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
const EMAIL_MAX = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;

type InviteWithUser = InviteRow & { used_by_username: string | null };

const INVITE_SELECT = `SELECT i.*, u.username AS used_by_username FROM invites i LEFT JOIN users u ON u.id = i.used_by`;

/* ---------------- 邀请 ---------------- */

/** 按令牌原文查邀请（库里只存 SHA-256）。 */
export function findInviteByToken(db: Db, token: string): InviteRow | undefined {
  if (!token || token.length > 200) return undefined;
  return db.get<InviteRow>('SELECT * FROM invites WHERE token_hash = ?', sha256Hex(token));
}

/** 新建邀请。返回 DTO 和令牌原文（令牌只在这里出现一次）。 */
export function createInvite(deps: AppDeps, createdBy: UserRow, note: string): { invite: InviteDTO; token: string } {
  const token = randomToken();
  const now = deps.now();
  const row: InviteRow = {
    id: newId('iv'),
    token_hash: sha256Hex(token),
    created_by: createdBy.id,
    note,
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + INVITE_TTL_MS).toISOString(),
    used_at: null,
    used_by: null,
    revoked_at: null,
  };
  deps.db.run(
    `INSERT INTO invites (id, token_hash, created_by, note, created_at, expires_at, used_at, used_by, revoked_at)
     VALUES (:id, :token_hash, :created_by, :note, :created_at, :expires_at, :used_at, :used_by, :revoked_at)`,
    { ...row },
  );
  return { invite: toInviteDTO({ ...row, used_by_username: null }, now), token };
}

export function listInvites(deps: AppDeps): InviteDTO[] {
  const now = deps.now();
  return deps.db
    .all<InviteWithUser>(`${INVITE_SELECT} ORDER BY i.created_at DESC, i.rowid DESC`)
    .map((row) => toInviteDTO(row, now));
}

function getInviteDTO(deps: AppDeps, inviteId: string): InviteDTO {
  const row = deps.db.get<InviteWithUser>(`${INVITE_SELECT} WHERE i.id = ?`, inviteId);
  if (!row) throw notFound('invite_not_found', '邀请不存在');
  return toInviteDTO(row, deps.now());
}

/** 撤销邀请。已用或已撤销的直接返回当前状态。 */
export function revokeInvite(deps: AppDeps, inviteId: string): InviteDTO {
  getInviteDTO(deps, inviteId);
  deps.db.run(
    'UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
    deps.now().toISOString(),
    inviteId,
  );
  return getInviteDTO(deps, inviteId);
}

/* ---------------- 注册 ---------------- */

function invalidInvite() {
  return badRequest('invalid_invite', '邀请链接无效、已使用或已过期', { hint: '请联系管理员重新生成邀请链接' });
}

function normalizeEmail(email: string | null | undefined): string | null {
  const e = (email ?? '').trim();
  if (!e) return null;
  if (e.length > EMAIL_MAX || !EMAIL_RE.test(e)) {
    throw badRequest('invalid_request', '邮箱格式不正确', { field: 'email' });
  }
  return e;
}

function usernameTaken() {
  return conflict('username_taken', '这个用户名已被占用', { field: 'username', hint: '换一个用户名（不区分大小写）' });
}

/**
 * 用邀请注册：先校验邀请，再校验用户名、密码、邮箱和用户名占用；
 * 建用户和标记邀请已用在同一个事务里完成，邀请被并发用掉时整体回滚。
 */
export async function registerWithInvite(
  deps: AppDeps,
  input: { token: string; username: string; password: string; email?: string | null },
): Promise<UserRow> {
  const invite = findInviteByToken(deps.db, input.token);
  if (!invite || inviteStatus(invite, deps.now()) !== 'active') throw invalidInvite();

  const username = input.username.trim();
  const usernameErr = checkUsername(username);
  if (usernameErr) throw badRequest('invalid_request', usernameErr, { field: 'username' });
  const passwordErr = checkNewPassword(input.password);
  if (passwordErr) throw badRequest('invalid_request', passwordErr, { field: 'password' });
  const email = normalizeEmail(input.email);
  if (findUserByUsername(deps, username)) throw usernameTaken();

  const passwordHash = await hashPassword(input.password);

  return deps.db.tx(() => {
    if (findUserByUsername(deps, username)) throw usernameTaken();
    const now = deps.now().toISOString();
    const row: UserRow = {
      id: newId('us'),
      username,
      username_lower: username.toLowerCase(),
      email,
      password_hash: passwordHash,
      is_admin: 0,
      disabled_at: null,
      created_at: now,
      password_changed_at: now,
    };
    insertUserRow(deps.db, row);
    const used = deps.db.run(
      `UPDATE invites SET used_at = ?, used_by = ?
       WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
      now,
      row.id,
      invite.id,
      now,
    );
    if (used.changes !== 1) throw invalidInvite();
    return row;
  });
}

/* ---------------- 改密码、用户列表 ---------------- */

/**
 * 校验旧密码后换成新密码，并删除该用户除 keepSessionId 以外的全部会话。
 * 先检查新密码规则（不计次数），再经过 limiter 校验旧密码：错 5 次后 429，改成功后清零。
 */
export async function changePassword(
  deps: AppDeps,
  user: UserRow,
  keepSessionId: string,
  input: { currentPassword: string; newPassword: string },
  limiter: PasswordChangeLimiter,
): Promise<void> {
  const err = checkNewPassword(input.newPassword);
  if (err) throw badRequest('invalid_request', err, { field: 'newPassword' });
  const gate = limiter.begin(user.id);
  if (!gate.ok) throw rateLimited('当前密码错误次数过多，请稍后再试', gate.retryAfterSec, '忘记密码请联系管理员');
  let ok = false;
  try {
    ok = await verifyPassword(input.currentPassword, user.password_hash);
  } finally {
    gate.finish(ok);
  }
  if (!ok) throw badRequest('wrong_password', '当前密码不正确', { field: 'currentPassword' });
  const passwordHash = await hashPassword(input.newPassword);
  deps.db.tx(() => {
    deps.db.run(
      'UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?',
      passwordHash,
      deps.now().toISOString(),
      user.id,
    );
    destroyUserSessions(deps, user.id, keepSessionId);
  });
}

export function listUsers(db: Db): UserDTO[] {
  return db.all<UserRow>('SELECT * FROM users ORDER BY created_at ASC, rowid ASC').map(toUserDTO);
}

/**
 * 登录、注册成功、建新会话之前调用：删掉浏览器里的旧会话（新会话的 cookie 会覆盖旧的），
 * 并顺带清理全部已过期的会话，避免 sessions 表只增不减（没有 expires_at 索引，数据量小，全表扫描可以接受）。
 */
export function dropSession(db: Db, sessionId: string | undefined, now: Date): void {
  if (sessionId) db.run('DELETE FROM sessions WHERE id = ?', sessionId);
  db.run('DELETE FROM sessions WHERE expires_at <= ?', now.toISOString());
}
