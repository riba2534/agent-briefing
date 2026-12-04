import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { currentUser, requireAdmin } from '../auth/session';
import { randomToken } from '../lib/ids';
import { bodyObject, readJson, textField } from '../lib/validate';
import { ipBlock, normalizeIp, rateLimited, RateLimiter } from '../lib/rate-limit';
import { inviteRequestsOpen, setInviteRequestsOpen } from '../accounts/settings';
import {
  approveInviteRequest,
  assertPendingRoom,
  countPendingRequests,
  deleteInviteRequest,
  getInviteRequestStatus,
  insertInviteRequest,
  INVITE_REQUEST_MAX_PER_BLOCK,
  INVITE_REQUEST_MAX_PER_IP,
  INVITE_REQUEST_WINDOW_MS,
  listInviteRequests,
  rejectInviteRequest,
  requestsClosed,
  statusUrlFor,
  validateInviteRequestForm,
} from '../accounts/invite-requests';
import {
  INVITE_NOTE_MAX,
  REQUEST_CONTACT_MAX,
  REQUEST_NAME_MAX,
  REQUEST_REASON_MAX,
  REQUEST_REJECT_REASON_MAX,
} from '../../shared/invite-code';
import type {
  CreateInviteRequestResponse,
  InviteRequestListResponse,
  InviteRequestResponse,
  InviteRequestSettings,
  InviteRequestStatusResponse,
  InviteRequestSummaryResponse,
  OkResponse,
} from '../../shared/web-api';

// 原始长度的上限（留出首尾空白和代理对的余量），挡住超大字段；精确的字符数在 trim 后由 checkInviteRequest 校验
const createSchema = z.object(
  {
    name: textField('name', REQUEST_NAME_MAX * 4).optional(),
    contact: textField('contact', REQUEST_CONTACT_MAX * 4).optional(),
    reason: textField('reason', REQUEST_REASON_MAX * 4).optional(),
    website: textField('website', 1000).optional(),
  },
  bodyObject,
);
// 次数和有效期的类型、范围交给 parseInviteTerms（shared 的 check 函数），错误信息和前端一致
const approveSchema = z.object(
  {
    note: textField('note', INVITE_NOTE_MAX * 4).optional(),
    maxUses: z.unknown().optional(),
    expiresInDays: z.unknown().optional(),
  },
  bodyObject,
);
const rejectSchema = z.object({ reason: textField('reason', REQUEST_REJECT_REASON_MAX * 4).optional() }, bodyObject);
const settingsSchema = z.object({ open: z.boolean({ error: 'open 必须是 true 或 false' }) }, bodyObject);

/**
 * 邀请申请的网页接口：
 * POST   /invite-requests                         公开，提交申请
 * GET    /invite-requests/status/:token           公开，申请人查看进度
 * GET    /admin/invite-requests                   管理员：申请列表
 * GET    /admin/invite-requests/summary           管理员：待处理数、入口开关
 * PUT    /admin/invite-requests/settings          管理员：打开或关闭申请入口
 * POST   /admin/invite-requests/:requestId/approve
 * POST   /admin/invite-requests/:requestId/reject
 * DELETE /admin/invite-requests/:requestId
 * 请求和响应类型见 src/shared/web-api.ts。
 */
export function webInviteRequestRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  // 按 IP（先经过 normalizeIp）限速，IPv6 再按 /48 汇总一层：已超限的先挡掉（不计数），校验通过后两层一起记一次
  const now = () => deps.now().getTime();
  const byIp = new RateLimiter(INVITE_REQUEST_MAX_PER_IP, INVITE_REQUEST_WINDOW_MS, now);
  const byBlock = new RateLimiter(INVITE_REQUEST_MAX_PER_BLOCK, INVITE_REQUEST_WINDOW_MS, now);
  const limits = (clientIp: string) => [
    { limiter: byIp, key: normalizeIp(clientIp), hint: `同一网络每小时最多提交 ${INVITE_REQUEST_MAX_PER_IP} 次申请` },
    { limiter: byBlock, key: ipBlock(clientIp), hint: `同一网段每小时最多提交 ${INVITE_REQUEST_MAX_PER_BLOCK} 次申请` },
  ];
  /** 任何一层到上限就 429（不计数）。 */
  const assertRoom = (list: ReturnType<typeof limits>) => {
    for (const { limiter, key, hint } of list) {
      const r = limiter.check(key);
      if (!r.ok) throw rateLimited('提交申请过于频繁，请稍后再试', r.retryAfterSec, hint);
    }
  };

  /*
   * 顺序：入口开关 → 已超限的 IP 直接 429 → 读请求体 → 再看一次入口开关 → 字段校验 → 待处理上限 → 计入限速 → 保存。
   * 机器人（隐藏字段 website 非空）走同样的流程，只是最后不保存、返回随机令牌。
   * readJson 之后全是同步代码，并发请求不会越过限速和待处理上限。
   */
  app.post('/invite-requests', async (c) => {
    if (!inviteRequestsOpen(deps.db)) throw requestsClosed();
    const list = limits(c.get('clientIp'));
    assertRoom(list);
    const body = await readJson(c, createSchema);
    // 读请求体期间入口可能刚被关掉：读完再看一次
    if (!inviteRequestsOpen(deps.db)) throw requestsClosed();
    const form = validateInviteRequestForm({ name: body.name ?? '', contact: body.contact ?? '', reason: body.reason ?? '' });
    assertPendingRoom(deps.db);
    // 读请求体期间别的请求可能已经用掉额度：两层都再查一次，都有余量才一起记（同步代码，中间不会被插队）
    assertRoom(list);
    for (const { limiter, key } of list) limiter.hit(key);
    const token = (body.website ?? '').trim() ? randomToken() : insertInviteRequest(deps, form);
    return c.json({ statusUrl: statusUrlFor(deps, token), token } satisfies CreateInviteRequestResponse, 201);
  });

  app.get('/invite-requests/status/:token', (c) =>
    c.json(getInviteRequestStatus(deps, c.req.param('token')) satisfies InviteRequestStatusResponse),
  );

  app.get('/admin/invite-requests', requireAdmin, (c) => {
    const items = listInviteRequests(deps);
    return c.json({
      items,
      pending: items.filter((r) => r.status === 'pending').length,
      open: inviteRequestsOpen(deps.db),
    } satisfies InviteRequestListResponse);
  });

  app.get('/admin/invite-requests/summary', requireAdmin, (c) =>
    c.json({ pending: countPendingRequests(deps.db), open: inviteRequestsOpen(deps.db) } satisfies InviteRequestSummaryResponse),
  );

  app.put('/admin/invite-requests/settings', requireAdmin, async (c) => {
    const body = await readJson(c, settingsSchema);
    setInviteRequestsOpen(deps, body.open);
    return c.json({ open: body.open } satisfies InviteRequestSettings);
  });

  app.post('/admin/invite-requests/:requestId/approve', requireAdmin, async (c) => {
    const body = await readJson(c, approveSchema);
    const request = approveInviteRequest(deps, currentUser(c), c.req.param('requestId'), body);
    return c.json({ request } satisfies InviteRequestResponse);
  });

  app.post('/admin/invite-requests/:requestId/reject', requireAdmin, async (c) => {
    const body = await readJson(c, rejectSchema);
    const request = rejectInviteRequest(deps, currentUser(c), c.req.param('requestId'), body.reason);
    return c.json({ request } satisfies InviteRequestResponse);
  });

  app.delete('/admin/invite-requests/:requestId', requireAdmin, (c) => {
    deleteInviteRequest(deps, c.req.param('requestId'));
    return c.json({ ok: true } satisfies OkResponse);
  });

  return app;
}
