import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { burnPasswordCheck, verifyPassword } from '../auth/password';
import { createSession, currentUser, destroySession, requireUser } from '../auth/session';
import { findUserByUsername } from '../auth/users';
import { unauthorized } from '../lib/errors';
import { bodyObject, readJson, requiredField, textField } from '../lib/validate';
import type { UserRow } from '../auth/rows';
import { toUserDTO } from '../accounts/dto';
import { inviteRequestsOpen } from '../accounts/settings';
import { rateLimited } from '../lib/rate-limit';
import { LoginLimiter, PasswordChangeLimiter } from '../accounts/login-limit';
import { changePassword, dropSession } from '../accounts/users';
import { PASSWORD_MAX } from '../../shared/account';
import type { AuthResponse, OkResponse, SessionResponse } from '../../shared/web-api';

const text = textField;
const required = requiredField;

const loginSchema = z.object(
  { username: required('username', 200), password: required('password', PASSWORD_MAX * 4) },
  bodyObject,
);
const changePasswordSchema = z.object(
  { currentPassword: required('currentPassword', PASSWORD_MAX * 4), newPassword: text('newPassword', PASSWORD_MAX * 4) },
  bodyObject,
);

/**
 * 账号相关的网页接口：会话、登录、退出、改密码。
 * 邀请码与注册在 web-invites.ts，邀请申请在 web-invite-requests.ts，管理员的用户管理在 web-users.ts。
 */
export function webAuthRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const limiter = new LoginLimiter(() => deps.now().getTime());
  const passwordLimiter = new PasswordChangeLimiter(() => deps.now().getTime());

  app.get('/session', (c) => {
    const user = c.get('user');
    const session = c.get('session');
    return c.json({
      user: user ? toUserDTO(user) : null,
      csrfToken: user && session ? session.csrf_token : null,
      publicUrl: deps.config.publicUrl,
      version: deps.config.commit,
      inviteRequestsOpen: inviteRequestsOpen(deps.db),
    } satisfies SessionResponse);
  });

  app.post('/login', async (c) => {
    const body = await readJson(c, loginSchema);
    // 限速在校验密码之前：被限速时即使密码正确也返回 429
    const gate = limiter.begin(body.username.trim().toLowerCase(), c.get('clientIp') || 'unknown');
    if (!gate.ok) throw rateLimited('登录尝试过于频繁，请稍后再试', gate.retryAfterSec, '忘记密码请联系管理员');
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
    dropSession(deps.db, c.get('session')?.id, deps.now());
    const session = createSession(deps, c, user);
    return c.json({ user: toUserDTO(user), csrfToken: session.csrf_token } satisfies AuthResponse);
  });

  app.post('/logout', (c) => {
    destroySession(deps, c);
    return c.json({ ok: true } satisfies OkResponse);
  });

  app.post('/account/password', requireUser, async (c) => {
    const body = await readJson(c, changePasswordSchema);
    const session = c.get('session');
    if (!session) throw unauthorized('not_logged_in', '请先登录');
    await changePassword(deps, currentUser(c), session.id, body, passwordLimiter);
    return c.json({ ok: true } satisfies OkResponse);
  });

  return app;
}
