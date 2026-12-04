/** 邀请申请的服务函数：提交、申请人查询进度、管理员列表和处理。路由在 routes/web-invite-requests.ts。 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import type { InviteRequestRow, UserRow } from '../auth/rows';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors';
import { newId, randomToken, sha256Hex } from '../lib/ids';
import { RateLimiter } from '../lib/rate-limit';
import {
  checkExpiresInDays,
  checkInviteNote,
  checkInviteRequest,
  checkMaxUses,
  checkRejectReason,
  formatInviteCode,
  INVITE_DEFAULT_MAX_USES,
  INVITE_NOTE_MAX,
  REQUEST_INVITE_DEFAULT_EXPIRES_IN_DAYS,
  type InviteRequestForm,
} from '../../shared/invite-code';
import type { InviteRequestDTO, InviteRequestStatusResponse, InviteStatusDTO } from '../../shared/web-api';
import { createInviteCode, expiresAtDTO, inviteStatus } from './invite-codes';
import { normalizeIp } from './login-limit';

/** 按 IP 限速的窗口。 */
export const INVITE_REQUEST_WINDOW_MS = 60 * 60 * 1000;
/** 同一 IP 窗口内最多提交几次（校验通过的提交和机器人提交都算）。 */
export const INVITE_REQUEST_MAX_PER_IP = 3;
/** 待处理的申请总数上限，到了就暂停接收新申请。 */
export const INVITE_REQUEST_MAX_PENDING = 50;
/** 查询令牌的长度上限（randomToken 是 43 个字符），超过的直接当作查不到。 */
export const INVITE_REQUEST_TOKEN_MAX = 200;

/**
 * 提交申请的按 IP 限速，IP 先经过 normalizeIp。
 * 先用 check() 挡掉已经超限的 IP（不计数），校验通过后再用 hit() 记一次；
 * 两者之间没有 await，并发请求也绕不过去。
 */
export class InviteRequestLimiter {
  private readonly byIp: RateLimiter;

  constructor(now: () => number) {
    this.byIp = new RateLimiter(INVITE_REQUEST_MAX_PER_IP, INVITE_REQUEST_WINDOW_MS, now);
  }

  check(rawIp: string): { ok: true } | { ok: false; retryAfterSec: number } {
    return this.byIp.check(normalizeIp(rawIp));
  }

  hit(rawIp: string): { ok: true } | { ok: false; retryAfterSec: number } {
    return this.byIp.hit(normalizeIp(rawIp));
  }
}

/* ---------------- 提交与查询 ---------------- */

export function requestsClosed(): ApiError {
  return new ApiError(403, 'requests_closed', '申请邀请码的入口暂时关闭', {
    hint: '请过些时候再来，或者直接向管理员索取邀请码',
  });
}

/** trim 后按 checkInviteRequest 校验，不通过时抛 400 invalid_request（带 field，errors 列出每个字段）。 */
export function validateInviteRequestForm(input: InviteRequestForm): InviteRequestForm {
  const form = { name: input.name.trim(), contact: input.contact.trim(), reason: input.reason.trim() };
  const fieldErrors = checkInviteRequest(form);
  const errors = (Object.keys(form) as (keyof InviteRequestForm)[])
    .filter((key) => fieldErrors[key])
    .map((key) => ({ code: 'invalid_request', message: fieldErrors[key]!, field: key }));
  if (errors.length) {
    throw new ApiError(400, 'invalid_request', errors[0]!.message, { field: errors[0]!.field, errors });
  }
  return form;
}

export function countPendingRequests(db: Db): number {
  return db.get<{ n: number }>("SELECT COUNT(*) AS n FROM invite_requests WHERE status = 'pending'")?.n ?? 0;
}

/** 待处理的申请到上限时抛 429 too_many_pending。 */
export function assertPendingRoom(db: Db): void {
  if (countPendingRequests(db) >= INVITE_REQUEST_MAX_PENDING) {
    throw new ApiError(429, 'too_many_pending', '待处理的申请太多了，请过些时候再来', {
      hint: '管理员处理掉一部分申请后就可以提交',
    });
  }
}

export function statusUrlFor(deps: AppDeps, token: string): string {
  return `${deps.config.publicUrl}/apply/${token}`;
}

/** 保存一条已校验的申请，返回查询令牌（库里只存它的 SHA-256）。 */
export function insertInviteRequest(deps: AppDeps, form: InviteRequestForm): string {
  const token = randomToken();
  deps.db.run(
    `INSERT INTO invite_requests (id, status_token_hash, name, contact, reason, status, reject_reason, invite_id, decided_by, created_at, decided_at)
     VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?, NULL)`,
    newId('rq'),
    sha256Hex(token),
    form.name,
    form.contact,
    form.reason,
    deps.now().toISOString(),
  );
  return token;
}

type JoinedRequest = InviteRequestRow & {
  decided_by_username: string | null;
  i_id: string | null;
  i_code: string | null;
  i_used_at: string | null;
  i_revoked_at: string | null;
  i_expires_at: string | null;
  i_max_uses: number | null;
  i_use_count: number | null;
};

const REQUEST_SELECT = `SELECT r.*, u.username AS decided_by_username,
  i.id AS i_id, i.code AS i_code, i.used_at AS i_used_at, i.revoked_at AS i_revoked_at,
  i.expires_at AS i_expires_at, i.max_uses AS i_max_uses, i.use_count AS i_use_count
FROM invite_requests r
LEFT JOIN users u ON u.id = r.decided_by
LEFT JOIN invites i ON i.id = r.invite_id`;

/** 申请绑定的邀请码（被删除后为 null）。 */
function joinedInvite(row: JoinedRequest, now: Date) {
  if (!row.i_id || !row.i_code || row.i_expires_at === null) return null;
  const status: InviteStatusDTO = inviteStatus(
    {
      used_at: row.i_used_at,
      revoked_at: row.i_revoked_at,
      expires_at: row.i_expires_at,
      max_uses: row.i_max_uses ?? 1,
      use_count: row.i_use_count ?? 0,
    },
    now,
  );
  return {
    id: row.i_id,
    code: formatInviteCode(row.i_code),
    status,
    expiresAt: expiresAtDTO(row.i_expires_at),
    useCount: row.i_use_count ?? 0,
    maxUses: row.i_max_uses ?? 1,
  };
}

function requestNotFound(): ApiError {
  return notFound('request_not_found', '找不到这条申请', { hint: '查询链接不对，或者申请已被删除' });
}

/** 申请人用查询令牌查看进度。不返回联系方式和申请理由。 */
export function getInviteRequestStatus(deps: AppDeps, token: string): InviteRequestStatusResponse {
  if (!token || token.length > INVITE_REQUEST_TOKEN_MAX) throw requestNotFound();
  const row = deps.db.get<JoinedRequest>(`${REQUEST_SELECT} WHERE r.status_token_hash = ?`, sha256Hex(token));
  if (!row) throw requestNotFound();
  const invite = joinedInvite(row, deps.now());
  return {
    status: row.status,
    name: row.name,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    rejectReason: row.status === 'rejected' ? row.reject_reason : null,
    invite: invite && {
      code: invite.code,
      status: invite.status,
      expiresAt: invite.expiresAt,
      registerUrl: `${deps.config.publicUrl}/register?code=${invite.code}`,
    },
  };
}

/* ---------------- 管理员 ---------------- */

function toInviteRequestDTO(row: JoinedRequest, now: Date): InviteRequestDTO {
  const invite = joinedInvite(row, now);
  return {
    id: row.id,
    name: row.name,
    contact: row.contact,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    decidedByUsername: row.decided_by_username,
    rejectReason: row.reject_reason,
    invite: invite && {
      id: invite.id,
      code: invite.code,
      status: invite.status,
      useCount: invite.useCount,
      maxUses: invite.maxUses,
    },
  };
}

/** 全部申请：待处理的在前（按提交时间升序），其余按处理时间倒序。 */
export function listInviteRequests(deps: AppDeps): InviteRequestDTO[] {
  const now = deps.now();
  return deps.db
    .all<JoinedRequest>(
      `${REQUEST_SELECT}
       ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END,
         CASE WHEN r.status = 'pending' THEN r.created_at END ASC,
         r.decided_at DESC, r.rowid ASC`,
    )
    .map((row) => toInviteRequestDTO(row, now));
}

export function getInviteRequestDTO(deps: AppDeps, requestId: string): InviteRequestDTO {
  const row = deps.db.get<JoinedRequest>(`${REQUEST_SELECT} WHERE r.id = ?`, requestId);
  if (!row) throw requestNotFound();
  return toInviteRequestDTO(row, deps.now());
}

/**
 * 把待处理的申请改成 status，抢不到时区分 404（不存在）和 409（已经处理过）。
 * 在事务里调用；带条件的 UPDATE 保证同一条申请只会被处理一次。
 */
function claimPending(
  deps: AppDeps,
  requestId: string,
  admin: UserRow,
  status: 'approved' | 'rejected',
  rejectReason: string | null,
): InviteRequestRow {
  const claimed = deps.db.run(
    `UPDATE invite_requests SET status = ?, reject_reason = ?, decided_by = ?, decided_at = ?
     WHERE id = ? AND status = 'pending'`,
    status,
    rejectReason,
    admin.id,
    deps.now().toISOString(),
    requestId,
  );
  const row = deps.db.get<InviteRequestRow>('SELECT * FROM invite_requests WHERE id = ?', requestId);
  if (!row) throw requestNotFound();
  if (claimed.changes !== 1) throw conflict('request_decided', '这条申请已经处理过了', { hint: '刷新列表查看最新状态' });
  return row;
}

function invalidField(field: string, message: string): ApiError {
  return badRequest('invalid_request', message, { field });
}

/** 把字符串截到最多 max 个字符（按码点，不切断代理对）。 */
function truncateChars(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('') : s;
}

export interface ApproveInput {
  maxUses?: number;
  /** null 表示长期；不传用 REQUEST_INVITE_DEFAULT_EXPIRES_IN_DAYS。 */
  expiresInDays?: number | null;
  /** 不传或为空白时用「申请：<称呼>」。 */
  note?: string;
}

/** 通过申请：生成一个绑定这条申请的邀请码。只能处理待处理的申请。 */
export function approveInviteRequest(deps: AppDeps, admin: UserRow, requestId: string, input: ApproveInput): InviteRequestDTO {
  const maxUses = input.maxUses ?? INVITE_DEFAULT_MAX_USES;
  const maxUsesErr = checkMaxUses(maxUses);
  if (maxUsesErr) throw invalidField('maxUses', maxUsesErr);
  const expiresInDays = input.expiresInDays === undefined ? REQUEST_INVITE_DEFAULT_EXPIRES_IN_DAYS : input.expiresInDays;
  const expiresErr = checkExpiresInDays(expiresInDays);
  if (expiresErr) throw invalidField('expiresInDays', expiresErr);
  const customNote = (input.note ?? '').trim();
  const noteErr = checkInviteNote(customNote);
  if (noteErr) throw invalidField('note', noteErr);

  deps.db.tx(() => {
    const row = claimPending(deps, requestId, admin, 'approved', null);
    const note = customNote || truncateChars(`申请：${row.name}`, INVITE_NOTE_MAX);
    const invite = createInviteCode(deps, admin.id, { note, maxUses, expiresInDays });
    deps.db.run('UPDATE invite_requests SET invite_id = ? WHERE id = ?', invite.id, requestId);
  });
  return getInviteRequestDTO(deps, requestId);
}

/** 拒绝申请，原因可为空（显示给申请人）。只能处理待处理的申请。 */
export function rejectInviteRequest(deps: AppDeps, admin: UserRow, requestId: string, reason: string | undefined): InviteRequestDTO {
  const trimmed = (reason ?? '').trim();
  const err = checkRejectReason(trimmed);
  if (err) throw invalidField('reason', err);
  deps.db.tx(() => claimPending(deps, requestId, admin, 'rejected', trimmed || null));
  return getInviteRequestDTO(deps, requestId);
}

/** 删除申请（任何状态都可以）。已生成的邀请码保留。 */
export function deleteInviteRequest(deps: AppDeps, requestId: string): void {
  const deleted = deps.db.run('DELETE FROM invite_requests WHERE id = ?', requestId);
  if (deleted.changes !== 1) throw requestNotFound();
}
