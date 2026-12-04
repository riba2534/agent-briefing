import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { burnPasswordCheck, verifyPassword } from '../auth/password';
import { createSession, currentUser, destroySession, requireAdmin, requireUser } from '../auth/session';
import { findUserByUsername } from '../auth/users';
import { ApiError, unauthorized } from '../lib/errors';
import { bodyObject, readJson } from '../lib/validate';
import type { UserRow } from '../auth/rows';
import { inviteStatus, toUserDTO } from '../accounts/dto';
import { LoginLimiter } from '../accounts/login-limit';
import {
  changePassword,
  createInvite,
  dropSession,
  findInviteByToken,
  listInvites,
  listUsers,
  registerWithInvite,
  revokeInvite,
} from '../accounts/users';
import { PASSWORD_MAX } from '../../shared/account';
import type {
  AuthResponse,
  CreateInviteResponse,
  InviteCheckResponse,
  InviteDTO,
  OkResponse,
  SessionResponse,
  UserDTO,
} from '../../shared/web-api';

const text = (field: string, max: number) =>
  z.string({ error: `${field} 必须是字符串` }).max(max, `${field} 最多 ${max} 个字符`);
const required = (field: string, max: number) => text(field, max).min(1, `${field} 不能为空`);

const loginSchema = z.object(
  { username: required('username', 200), password: required('password', PASSWORD_MAX * 4) },
  bodyObject,
);
const registerSchema = z.object(
  {
    token: required('token', 200),
    username: text('username', 200),
    password: text('password', PASSWORD_MAX * 4),
    email: text('email', 1000).nullable().optional(),
  },
  bodyObject,
);
const changePasswordSchema = z.object(
  { currentPassword: required('currentPassword', PASSWORD_MAX * 4), newPassword: text('newPassword', PASSWORD_MAX * 4) },
  bodyObject,
);
const createInviteSchema = z.object({ note: text('note', 200).trim().optional() }, bodyObject);

/** 账号相关的网页接口（子项 B1）：会话、登录、退出、邀请注册、改密码、管理员的邀请和用户列表。 */
export function webAuthRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const limiter = new LoginLimiter(() => deps.now().getTime());

  app.get('/session', (c) => {
    const user = c.get('user');
    const session = c.get('session');
    return c.json({
      user: user ? toUserDTO(user) : null,
      csrfToken: user && session ? session.csrf_token : null,
      publicUrl: deps.config.publicUrl,
      version: deps.config.commit,
    } satisfies SessionResponse);
  });

  app.post('/login', async (c) => {
    const body = await readJson(c, loginSchema);
    // 限速在校验密码之前：被限速时即使密码正确也返回 429
    const gate = limiter.begin(body.username.trim().toLowerCase(), c.get('clientIp') || 'unknown');
    if (!gate.ok) {
      const minutes = Math.max(1, Math.ceil(gate.retryAfterSec / 60));
      throw new ApiError(429, 'rate_limited', '登录尝试过于频繁，请稍后再试', {
        headers: { 'Retry-After': String(gate.retryAfterSec) },
        hint: `请 ${minutes} 分钟后再试；忘记密码请联系管理员`,
      });
    }
    let user: UserRow | undefined;
    let ok = false;
    try {
      user = findUserByUsername(deps, body.username);
      if (user) ok = await verifyPassword(body.password, user.password_hash);
      else await burnPasswordCheck(body.password);
      ok = ok && !!user && !user.disabled_at;
    } finally {
      gate.finish(ok);
    }
    if (!ok || !user) throw unauthorized('invalid_credentials', '用户名或密码错误');
    dropSession(deps.db, c.get('session')?.id);
    const session = createSession(deps, c, user);
    return c.json({ user: toUserDTO(user), csrfToken: session.csrf_token } satisfies AuthResponse);
  });

  app.post('/logout', (c) => {
    destroySession(deps, c);
    return c.json({ ok: true } satisfies OkResponse);
  });

  app.get('/invites/:token', (c) => {
    const invite = findInviteByToken(deps.db, c.req.param('token'));
    const valid = !!invite && inviteStatus(invite, deps.now()) === 'active';
    return c.json({ valid, expiresAt: valid ? invite.expires_at : null } satisfies InviteCheckResponse);
  });

  app.post('/register', async (c) => {
    const body = await readJson(c, registerSchema);
    const user = await registerWithInvite(deps, body);
    dropSession(deps.db, c.get('session')?.id);
    const session = createSession(deps, c, user);
    return c.json({ user: toUserDTO(user), csrfToken: session.csrf_token } satisfies AuthResponse);
  });

  app.post('/account/password', requireUser, async (c) => {
    const body = await readJson(c, changePasswordSchema);
    const session = c.get('session');
    if (!session) throw unauthorized('not_logged_in', '请先登录');
    await changePassword(deps, currentUser(c), session.id, body);
    return c.json({ ok: true } satisfies OkResponse);
  });

  app.get('/admin/users', requireAdmin, (c) => c.json({ items: listUsers(deps.db) } satisfies { items: UserDTO[] }));

  app.get('/admin/invites', requireAdmin, (c) => c.json({ items: listInvites(deps) } satisfies { items: InviteDTO[] }));

  app.post('/admin/invites', requireAdmin, async (c) => {
    const body = await readJson(c, createInviteSchema);
    const { invite, token } = createInvite(deps, currentUser(c), body.note ?? '');
    const url = `${deps.config.publicUrl}/invite/${token}`;
    return c.json({ invite, url } satisfies CreateInviteResponse, 201);
  });

  app.post('/admin/invites/:inviteId/revoke', requireAdmin, (c) =>
    c.json({ invite: revokeInvite(deps, c.req.param('inviteId')) } satisfies { invite: InviteDTO }),
  );

  return app;
}
