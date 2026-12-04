/** 账号的服务函数：用邀请码注册、改密码、建新会话前清理旧会话。路由在 routes/web-invites.ts（注册）、routes/web-auth.ts。 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import { destroyUserSessions } from '../auth/session';
import { hashPassword, verifyPassword } from '../auth/password';
import { findUserByUsername, insertUserRow } from '../auth/users';
import type { UserRow } from '../auth/rows';
import { badRequest, conflict } from '../lib/errors';
import { newId } from '../lib/ids';
import { rateLimited } from '../lib/rate-limit';
import { checkNewPassword, checkUsername } from '../../shared/account';
import { consumeInvite, findActiveInvite, type InviteGuessGuard } from './invite-codes';
import type { PasswordChangeLimiter } from './login-limit';

const EMAIL_MAX = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;

/* ---------------- 注册 ---------------- */

function invalidInvite() {
  return badRequest('invalid_invite', '邀请码无效、已用完、已过期或已吊销', {
    field: 'code',
    hint: '请向管理员索取新的邀请码，或者申请一个',
  });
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
 * 用邀请码（或旧邀请链接的令牌）注册：先过猜码限速并校验邀请（findActiveInvite），再校验用户名、密码、邮箱和用户名占用；
 * 建用户和扣邀请次数在同一个事务里完成，次数被并发用掉时整体回滚，并记一次猜码失败。
 */
export async function registerWithInvite(
  deps: AppDeps,
  input: { code: string; username: string; password: string; email?: string | null },
  guard: InviteGuessGuard,
): Promise<UserRow> {
  if (!input.code.trim()) throw badRequest('invalid_request', '请填写邀请码', { field: 'code' });
  const invite = findActiveInvite(deps, input.code, guard);
  if (!invite) throw invalidInvite();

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
    // 哈希密码期间邀请码可能被删掉：先确认它还在，否则插入用户时 invite_id 的外键会报错（变成 500）
    if (!deps.db.get('SELECT 1 FROM invites WHERE id = ?', invite.id)) {
      guard.fail();
      throw invalidInvite();
    }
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
      invite_id: invite.id,
    };
    insertUserRow(deps.db, row);
    if (!consumeInvite(deps, invite.id, row.id)) {
      guard.fail();
      throw invalidInvite();
    }
    return row;
  });
}

/* ---------------- 改密码、会话 ---------------- */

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

/**
 * 登录、注册成功、建新会话之前调用：删掉浏览器里的旧会话（新会话的 cookie 会覆盖旧的），
 * 并顺带清理全部已过期的会话，避免 sessions 表只增不减（没有 expires_at 索引，数据量小，全表扫描可以接受）。
 */
export function dropSession(db: Db, sessionId: string | undefined, now: Date): void {
  if (sessionId) db.run('DELETE FROM sessions WHERE id = ?', sessionId);
  db.run('DELETE FROM sessions WHERE expires_at <= ?', now.toISOString());
}
