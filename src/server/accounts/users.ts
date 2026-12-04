/** 账号相关的服务函数：邀请、注册、改密码。路由在 routes/web-invites.ts、routes/web-auth.ts。 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import { destroyUserSessions } from '../auth/session';
import { hashPassword, verifyPassword } from '../auth/password';
import { findUserByUsername, insertUserRow } from '../auth/users';
import type { InviteRow, UserRow } from '../auth/rows';
import { badRequest, conflict, notFound } from '../lib/errors';
import { newId, sha256Hex } from '../lib/ids';
import { checkNewPassword, checkUsername } from '../../shared/account';
import type { InviteDTO } from '../../shared/web-api';
import { toInviteDTO } from './dto';
import { consumeInvite, inviteStatus } from './invite-codes';
import { normalizeInviteCode } from '../../shared/invite-code';
import { rateLimited } from '../lib/rate-limit';
import type { PasswordChangeLimiter } from './login-limit';
import type { RegisterLimiter } from './register-limit';

const EMAIL_MAX = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;

type InviteWithCreator = InviteRow & { created_by_username: string | null };

const INVITE_SELECT = `SELECT i.*, u.username AS created_by_username FROM invites i LEFT JOIN users u ON u.id = i.created_by`;

/* ---------------- 邀请 ---------------- */

/** 按邀请码或旧邀请链接的令牌查邀请（旧令牌库里只存 SHA-256）。 */
export function findInviteByToken(db: Db, token: string): InviteRow | undefined {
  if (!token || token.length > 200) return undefined;
  const code = normalizeInviteCode(token);
  if (code) return db.get<InviteRow>('SELECT * FROM invites WHERE code = ?', code);
  return db.get<InviteRow>('SELECT * FROM invites WHERE token_hash = ? AND code IS NULL', sha256Hex(token));
}

/**
 * 查邀请并带上用它注册的用户和来源申请。不传 inviteId 时查全部（按创建时间倒序）。
 * 固定三条查询，不随条数增长。
 */
function queryInvites(deps: AppDeps, inviteId?: string): InviteDTO[] {
  const one = inviteId !== undefined;
  const params = one ? [inviteId] : [];
  const rows = deps.db.all<InviteWithCreator>(
    `${INVITE_SELECT} ${one ? 'WHERE i.id = ?' : ''} ORDER BY i.created_at DESC, i.rowid DESC`,
    ...params,
  );
  if (rows.length === 0) return [];
  const users = deps.db.all<{ invite_id: string; id: string; username: string; created_at: string }>(
    `SELECT invite_id, id, username, created_at FROM users
     WHERE ${one ? 'invite_id = ?' : 'invite_id IS NOT NULL'} ORDER BY created_at, rowid`,
    ...params,
  );
  const requests = deps.db.all<{ invite_id: string; id: string; name: string }>(
    `SELECT invite_id, id, name FROM invite_requests
     WHERE ${one ? 'invite_id = ?' : 'invite_id IS NOT NULL'} ORDER BY created_at, rowid`,
    ...params,
  );
  const usersByInvite = new Map<string, InviteDTO['users']>();
  for (const u of users) {
    let list = usersByInvite.get(u.invite_id);
    if (!list) usersByInvite.set(u.invite_id, (list = []));
    list.push({ id: u.id, username: u.username, createdAt: u.created_at });
  }
  const requestByInvite = new Map<string, NonNullable<InviteDTO['request']>>();
  for (const r of requests) if (!requestByInvite.has(r.invite_id)) requestByInvite.set(r.invite_id, { id: r.id, name: r.name });
  const now = deps.now();
  return rows.map((row) =>
    toInviteDTO(row, now, deps.config.publicUrl, {
      users: usersByInvite.get(row.id) ?? [],
      request: requestByInvite.get(row.id) ?? null,
    }),
  );
}

export function listInvites(deps: AppDeps): InviteDTO[] {
  return queryInvites(deps);
}

export function getInviteDTO(deps: AppDeps, inviteId: string): InviteDTO {
  const dto = queryInvites(deps, inviteId)[0];
  if (!dto) throw notFound('invite_not_found', '邀请码不存在');
  return dto;
}

/** 吊销邀请码。已吊销、已用完、已过期的原样返回当前状态。 */
export function revokeInvite(deps: AppDeps, inviteId: string): InviteDTO {
  getInviteDTO(deps, inviteId);
  const now = deps.now().toISOString();
  deps.db.run(
    `UPDATE invites SET revoked_at = ?
     WHERE id = ? AND revoked_at IS NULL AND used_at IS NULL AND use_count < max_uses AND expires_at > ?`,
    now,
    inviteId,
    now,
  );
  return getInviteDTO(deps, inviteId);
}

/** 删除邀请码。还有效的要先吊销（409 invite_active）；用它注册的用户、来源申请的 invite_id 由外键置空。 */
export function deleteInvite(deps: AppDeps, inviteId: string): void {
  deps.db.tx(() => {
    const row = deps.db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', inviteId);
    if (!row) throw notFound('invite_not_found', '邀请码不存在');
    if (inviteStatus(row, deps.now()) === 'active') {
      throw conflict('invite_active', '这个邀请码还有效，不能删除', { hint: '先吊销再删除' });
    }
    deps.db.run('DELETE FROM invites WHERE id = ?', inviteId);
  });
}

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
 * 用邀请码（或旧邀请链接的令牌）注册：先过猜码限速并校验邀请，再校验用户名、密码、邮箱和用户名占用；
 * 建用户和扣邀请次数在同一个事务里完成，次数被并发用掉时整体回滚。拿出的码无效时记一次猜码失败。
 */
export async function registerWithInvite(
  deps: AppDeps,
  input: { code: string; username: string; password: string; email?: string | null },
  limiter: RegisterLimiter,
  clientIp: string,
): Promise<UserRow> {
  if (!input.code.trim()) throw badRequest('invalid_request', '请填写邀请码', { field: 'code' });
  // 限速检查、查码、记失败在同一段同步代码里，并发请求绕不过去
  limiter.checkCode(clientIp);
  const invite = findInviteByToken(deps.db, input.code);
  if (!invite || inviteStatus(invite, deps.now()) !== 'active') {
    limiter.badCode(clientIp);
    throw invalidInvite();
  }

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
      invite_id: invite.id,
    };
    insertUserRow(deps.db, row);
    if (!consumeInvite(deps, invite.id, row.id)) {
      limiter.badCode(clientIp);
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
