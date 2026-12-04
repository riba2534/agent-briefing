/**
 * 邀请码：生成和新建（含参数校验）、状态、按码查找（带猜码限速）、注册时扣次数，以及管理员接口用的列表、吊销、删除和 DTO。
 * 路由在 routes/web-invites.ts；用邀请码注册在 accounts/users.ts，通过申请时生成邀请码在 accounts/invite-requests.ts。
 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import type { InviteRow } from '../auth/rows';
import { badRequest, conflict, notFound } from '../lib/errors';
import { newId, randomString, randomToken, sha256Hex } from '../lib/ids';
import {
  checkExpiresInDays,
  checkInviteNote,
  checkMaxUses,
  formatInviteCode,
  INVITE_CODE_ALPHABET,
  INVITE_CODE_LENGTH,
  INVITE_DEFAULT_MAX_USES,
  normalizeInviteCode,
} from '../../shared/invite-code';
import type { InviteDTO, InviteStatusDTO } from '../../shared/web-api';

/** 「长期有效」在 expires_at 里的写法（这一列是 NOT NULL）。DTO 里转成 null。 */
export const NEVER_EXPIRES = '9999-12-31T23:59:59.999Z';

const DAY_MS = 24 * 3600 * 1000;

/** 生成一个规范化形式的邀请码。 */
export function generateInviteCode(): string {
  return randomString(INVITE_CODE_ALPHABET, INVITE_CODE_LENGTH);
}

/** 有效期天数 → expires_at；null 表示长期。 */
export function expiresAtFor(now: Date, expiresInDays: number | null): string {
  return expiresInDays === null ? NEVER_EXPIRES : new Date(now.getTime() + expiresInDays * DAY_MS).toISOString();
}

/** expires_at → DTO 里的 expiresAt（长期为 null）。 */
export function expiresAtDTO(expiresAt: string): string | null {
  return expiresAt === NEVER_EXPIRES ? null : expiresAt;
}

/** 带邀请码预填的注册链接。code 用显示形式（XXXX-XXXX-XXXX）。 */
export function registerUrlFor(publicUrl: string, code: string): string {
  return `${publicUrl}/register?code=${code}`;
}

/** 状态：已吊销 > 已用完 > 已过期 > 有效。旧邀请链接用过后 used_at 非空，按已用完算。 */
export function inviteStatus(
  row: Pick<InviteRow, 'used_at' | 'revoked_at' | 'expires_at' | 'max_uses' | 'use_count'>,
  now: Date,
): InviteStatusDTO {
  if (row.revoked_at) return 'revoked';
  if (row.used_at || row.use_count >= row.max_uses) return 'exhausted';
  if (row.expires_at <= now.toISOString()) return 'expired';
  return 'active';
}

/* ---------------- 新建 ---------------- */

/** 新建邀请码的三项参数（请求体里的原样，次数和有效期的类型交给 parseInviteTerms 检查）。 */
export interface InviteTermsInput {
  note?: string;
  maxUses?: unknown;
  expiresInDays?: unknown;
}

interface InviteTerms {
  note: string;
  maxUses: number;
  /** null 表示长期。 */
  expiresInDays: number | null;
}

/**
 * 校验新建邀请码的参数：备注 trim，次数不传用 INVITE_DEFAULT_MAX_USES，有效期不传用 defaults.expiresInDays；
 * 按 备注 → 次数 → 有效期 的顺序用 shared 的 check 函数校验（和前端同一套规则、同样的文案），
 * 第一个不合格的抛 400 invalid_request（带 field）。
 */
export function parseInviteTerms(input: InviteTermsInput, defaults: { expiresInDays: number | null }): InviteTerms {
  const note = (input.note ?? '').trim();
  const maxUses = input.maxUses === undefined ? INVITE_DEFAULT_MAX_USES : input.maxUses;
  const expiresInDays = input.expiresInDays === undefined ? defaults.expiresInDays : input.expiresInDays;
  const errors: [keyof InviteTerms, string | null][] = [
    ['note', checkInviteNote(note)],
    ['maxUses', checkMaxUses(maxUses)],
    ['expiresInDays', checkExpiresInDays(expiresInDays)],
  ];
  for (const [field, err] of errors) if (err) throw badRequest('invalid_request', err, { field });
  return { note, maxUses: maxUses as number, expiresInDays: expiresInDays as number | null };
}

/**
 * 新建邀请码。input 先经过 parseInviteTerms 校验。
 * token_hash 这一列是 NOT NULL UNIQUE：填一个随机令牌的哈希，邀请码本身只按 code 查，
 * 上一版程序（只认 /invite/<token>）回滚后也用不了新邀请码。
 * 邀请码撞上已有的（概率可以忽略）时重新生成。可以在外层事务里调用。
 */
export function createInviteCode(deps: AppDeps, createdById: string, input: InviteTerms): InviteRow {
  const now = deps.now();
  for (let attempt = 0; ; attempt++) {
    const code = generateInviteCode();
    if (attempt < 5 && deps.db.get('SELECT 1 FROM invites WHERE code = ?', code)) continue;
    const row: InviteRow = {
      id: newId('iv'),
      token_hash: sha256Hex(`code:${randomToken()}`),
      created_by: createdById,
      note: input.note,
      created_at: now.toISOString(),
      expires_at: expiresAtFor(now, input.expiresInDays),
      used_at: null,
      used_by: null,
      revoked_at: null,
      code,
      max_uses: input.maxUses,
      use_count: 0,
    };
    deps.db.run(
      `INSERT INTO invites (id, token_hash, created_by, note, created_at, expires_at, used_at, used_by, revoked_at, code, max_uses, use_count)
       VALUES (:id, :token_hash, :created_by, :note, :created_at, :expires_at, :used_at, :used_by, :revoked_at, :code, :max_uses, :use_count)`,
      { ...row },
    );
    return row;
  }
}

/* ---------------- 查码与注册时扣次数 ---------------- */

/** 按邀请码或旧邀请链接的令牌查邀请（旧令牌库里只存 SHA-256）。 */
function findInviteByToken(db: Db, token: string): InviteRow | undefined {
  if (!token || token.length > 200) return undefined;
  const code = normalizeInviteCode(token);
  if (code) return db.get<InviteRow>('SELECT * FROM invites WHERE code = ?', code);
  return db.get<InviteRow>('SELECT * FROM invites WHERE token_hash = ? AND code IS NULL', sha256Hex(token));
}

/** 猜码限速（见 accounts/register-limit.ts 的 RegisterLimiter.guard）：check() 超限时抛 429，fail() 记一次失败。 */
export interface InviteGuessGuard {
  check(): void;
  fail(): void;
}

/**
 * 按邀请码或旧邀请链接的令牌找一条有效的邀请。先过猜码限速；拿出的码不是有效邀请
 * （格式不对、不存在、已用完、已过期、已吊销）时记一次猜码失败，返回 undefined。
 * 检查限速、查码、记失败在同一段同步代码里，并发请求绕不过去。
 */
export function findActiveInvite(deps: AppDeps, code: string, guard: InviteGuessGuard): InviteRow | undefined {
  guard.check();
  const invite = findInviteByToken(deps.db, code);
  if (invite && inviteStatus(invite, deps.now()) === 'active') return invite;
  guard.fail();
  return undefined;
}

/**
 * 注册时扣一次邀请次数，必须在建用户的同一个事务里调用。带条件的 UPDATE 保证并发注册不会超用，
 * WHERE 里的条件就是 inviteStatus 判为 active 的条件（未吊销、未用完、未过期）。
 * 最后一次用掉时同时写 used_at / used_by（上一版程序只认 used_at）。返回是否扣成功，失败时调用方整体回滚。
 * SET 里的 use_count 取的是更新前的值。
 */
export function consumeInvite(deps: AppDeps, inviteId: string, userId: string): boolean {
  const now = deps.now().toISOString();
  const r = deps.db.run(
    `UPDATE invites SET
       use_count = use_count + 1,
       used_at = CASE WHEN use_count + 1 >= max_uses THEN ? ELSE NULL END,
       used_by = CASE WHEN use_count + 1 >= max_uses THEN ? ELSE NULL END
     WHERE id = ? AND revoked_at IS NULL AND used_at IS NULL AND use_count < max_uses AND expires_at > ?`,
    now,
    userId,
    inviteId,
    now,
  );
  return r.changes === 1;
}

/* ---------------- 管理员：列表、吊销、删除 ---------------- */

type InviteWithCreator = InviteRow & { created_by_username: string | null };

const INVITE_SELECT = `SELECT i.*, u.username AS created_by_username FROM invites i LEFT JOIN users u ON u.id = i.created_by`;

/** 邀请码 → DTO。users、request 由调用方查好传入（见 queryInvites）。 */
export function toInviteDTO(
  row: InviteWithCreator,
  now: Date,
  publicUrl: string,
  extra: Pick<InviteDTO, 'users' | 'request'>,
): InviteDTO {
  const code = row.code ? formatInviteCode(row.code) : null;
  return {
    id: row.id,
    kind: row.code ? 'code' : 'link',
    code,
    registerUrl: code ? registerUrlFor(publicUrl, code) : null,
    note: row.note,
    createdAt: row.created_at,
    createdByUsername: row.created_by_username,
    expiresAt: expiresAtDTO(row.expires_at),
    maxUses: row.max_uses,
    useCount: row.use_count,
    revokedAt: row.revoked_at,
    status: inviteStatus(row, now),
    ...extra,
  };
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

function inviteNotFound() {
  return notFound('invite_not_found', '邀请码不存在');
}

/** 按 id 取邀请的行，不存在时 404 invite_not_found。 */
function getInviteRow(db: Db, inviteId: string): InviteRow {
  const row = db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', inviteId);
  if (!row) throw inviteNotFound();
  return row;
}

export function listInvites(deps: AppDeps): InviteDTO[] {
  return queryInvites(deps);
}

export function getInviteDTO(deps: AppDeps, inviteId: string): InviteDTO {
  const dto = queryInvites(deps, inviteId)[0];
  if (!dto) throw inviteNotFound();
  return dto;
}

/** 吊销邀请码。只改还有效的；已吊销、已用完、已过期的原样返回当前状态。 */
export function revokeInvite(deps: AppDeps, inviteId: string): InviteDTO {
  deps.db.tx(() => {
    const row = getInviteRow(deps.db, inviteId);
    const now = deps.now();
    if (inviteStatus(row, now) === 'active') {
      deps.db.run('UPDATE invites SET revoked_at = ? WHERE id = ?', now.toISOString(), inviteId);
    }
  });
  return getInviteDTO(deps, inviteId);
}

/** 删除邀请码。还有效的要先吊销（409 invite_active）；用它注册的用户、来源申请的 invite_id 由外键置空。 */
export function deleteInvite(deps: AppDeps, inviteId: string): void {
  deps.db.tx(() => {
    const row = getInviteRow(deps.db, inviteId);
    if (inviteStatus(row, deps.now()) === 'active') {
      throw conflict('invite_active', '这个邀请码还有效，不能删除', { hint: '先吊销再删除' });
    }
    deps.db.run('DELETE FROM invites WHERE id = ?', inviteId);
  });
}
