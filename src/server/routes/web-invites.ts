import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { createSession, currentUser, requireAdmin } from '../auth/session';
import { badRequest } from '../lib/errors';
import { bodyObject, readJson, textField } from '../lib/validate';
import { toUserDTO } from '../accounts/dto';
import { createInviteCode, expiresAtDTO, inviteStatus } from '../accounts/invite-codes';
import {
  deleteInvite,
  dropSession,
  findInviteByToken,
  getInviteDTO,
  listInvites,
  registerWithInvite,
  revokeInvite,
} from '../accounts/users';
import { RegisterLimiter } from '../accounts/register-limit';
import { PASSWORD_MAX } from '../../shared/account';
import {
  INVITE_DEFAULT_EXPIRES_IN_DAYS,
  INVITE_DEFAULT_MAX_USES,
  checkExpiresInDays,
  checkInviteNote,
  checkMaxUses,
} from '../../shared/invite-code';
import type {
  AuthResponse,
  CreateInviteResponse,
  InviteCheckResponse,
  InviteListResponse,
  InviteResponse,
  OkResponse,
} from '../../shared/web-api';

const registerSchema = z.object(
  {
    code: textField('code', 200).optional(),
    token: textField('token', 200).optional(),
    username: textField('username', 200),
    password: textField('password', PASSWORD_MAX * 4),
    email: textField('email', 1000).nullable().optional(),
  },
  bodyObject,
);
// 次数和有效期的类型、范围交给 shared 的 check 函数，错误信息和前端一致
const createInviteSchema = z.object(
  { note: textField('note', 1000).optional(), maxUses: z.unknown().optional(), expiresInDays: z.unknown().optional() },
  bodyObject,
);

/**
 * 邀请码与注册的网页接口：
 * GET    /invites/:code                 公开，检查邀请码（或旧邀请链接的令牌），按 IP 限速
 * POST   /register                      公开，用邀请码注册，按 IP 限速
 * GET    /admin/invites                 管理员：邀请码列表
 * POST   /admin/invites                 管理员：新建邀请码
 * POST   /admin/invites/:inviteId/revoke
 * DELETE /admin/invites/:inviteId
 * 请求和响应类型见 src/shared/web-api.ts。
 */
export function webInviteRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const limiter = new RegisterLimiter(() => deps.now().getTime());

  app.get('/invites/:code', (c) => {
    const ip = c.get('clientIp') || 'unknown';
    limiter.checkCode(ip);
    const invite = findInviteByToken(deps.db, c.req.param('code'));
    const valid = !!invite && inviteStatus(invite, deps.now()) === 'active';
    if (!valid) limiter.badCode(ip);
    return c.json({ valid, expiresAt: valid ? expiresAtDTO(invite.expires_at) : null } satisfies InviteCheckResponse);
  });

  app.post('/register', async (c) => {
    const ip = c.get('clientIp') || 'unknown';
    // 解析请求体之前：不论成败都记一次注册；猜码已到上限时直接拒绝
    limiter.enterRegister(ip);
    const body = await readJson(c, registerSchema);
    const user = await registerWithInvite(
      deps,
      { code: body.code ?? body.token ?? '', username: body.username, password: body.password, email: body.email },
      limiter,
      ip,
    );
    dropSession(deps.db, c.get('session')?.id, deps.now());
    const session = createSession(deps, c, user);
    return c.json({ user: toUserDTO(user), csrfToken: session.csrf_token } satisfies AuthResponse);
  });

  app.get('/admin/invites', requireAdmin, (c) => c.json({ items: listInvites(deps) } satisfies InviteListResponse));

  app.post('/admin/invites', requireAdmin, async (c) => {
    const body = await readJson(c, createInviteSchema);
    const note = (body.note ?? '').trim();
    const maxUses = body.maxUses === undefined ? INVITE_DEFAULT_MAX_USES : body.maxUses;
    const expiresInDays = body.expiresInDays === undefined ? INVITE_DEFAULT_EXPIRES_IN_DAYS : body.expiresInDays;
    const errors: [string, string | null][] = [
      ['note', checkInviteNote(note)],
      ['maxUses', checkMaxUses(maxUses)],
      ['expiresInDays', checkExpiresInDays(expiresInDays)],
    ];
    for (const [field, err] of errors) if (err) throw badRequest('invalid_request', err, { field });
    const row = createInviteCode(deps, currentUser(c).id, {
      note,
      maxUses: maxUses as number,
      expiresInDays: expiresInDays as number | null,
    });
    return c.json({ invite: getInviteDTO(deps, row.id) } satisfies CreateInviteResponse, 201);
  });

  app.post('/admin/invites/:inviteId/revoke', requireAdmin, (c) =>
    c.json({ invite: revokeInvite(deps, c.req.param('inviteId')) } satisfies InviteResponse),
  );

  app.delete('/admin/invites/:inviteId', requireAdmin, (c) => {
    deleteInvite(deps, c.req.param('inviteId'));
    return c.json({ ok: true } satisfies OkResponse);
  });

  return app;
}
