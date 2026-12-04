import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { createSession, currentUser, requireAdmin } from '../auth/session';
import { bodyObject, readJson, textField } from '../lib/validate';
import { toUserDTO } from '../accounts/dto';
import { createInviteCode, expiresAtDTO, inviteStatus } from '../accounts/invite-codes';
import { dropSession, findInviteByToken, getInviteDTO, listInvites, registerWithInvite, revokeInvite } from '../accounts/users';
import { PASSWORD_MAX } from '../../shared/account';
import type {
  AuthResponse,
  CreateInviteResponse,
  InviteCheckResponse,
  InviteListResponse,
  InviteResponse,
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
const createInviteSchema = z.object({ note: textField('note', 200).trim().optional() }, bodyObject);

/**
 * 邀请码与注册的网页接口（子项 S1 实现）：
 * GET  /invites/:code                 公开，检查邀请码（或旧邀请链接的令牌）
 * POST /register                      公开，用邀请码注册
 * GET  /admin/invites                 管理员：邀请码列表
 * POST /admin/invites                 管理员：新建邀请码
 * POST /admin/invites/:inviteId/revoke
 * DELETE /admin/invites/:inviteId
 * 请求和响应类型见 src/shared/web-api.ts。
 */
export function webInviteRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/invites/:code', (c) => {
    const invite = findInviteByToken(deps.db, c.req.param('code'));
    const valid = !!invite && inviteStatus(invite, deps.now()) === 'active';
    return c.json({ valid, expiresAt: valid ? expiresAtDTO(invite.expires_at) : null } satisfies InviteCheckResponse);
  });

  app.post('/register', async (c) => {
    const body = await readJson(c, registerSchema);
    const user = await registerWithInvite(deps, { ...body, token: body.code ?? body.token ?? '' });
    dropSession(deps.db, c.get('session')?.id, deps.now());
    const session = createSession(deps, c, user);
    return c.json({ user: toUserDTO(user), csrfToken: session.csrf_token } satisfies AuthResponse);
  });

  app.get('/admin/invites', requireAdmin, (c) => c.json({ items: listInvites(deps) } satisfies InviteListResponse));

  app.post('/admin/invites', requireAdmin, async (c) => {
    const body = await readJson(c, createInviteSchema);
    // TODO(S1)：次数、有效期参数
    const row = createInviteCode(deps, currentUser(c).id, { note: body.note ?? '', maxUses: 1, expiresInDays: 7 });
    return c.json({ invite: getInviteDTO(deps, row.id) } satisfies CreateInviteResponse, 201);
  });

  app.post('/admin/invites/:inviteId/revoke', requireAdmin, (c) =>
    c.json({ invite: revokeInvite(deps, c.req.param('inviteId')) } satisfies InviteResponse),
  );

  return app;
}
