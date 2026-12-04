/** 管理后台（/admin）、账号页的管理后台卡片、头像菜单用到的纯函数。归 F2。 */
import type { AdminUserDTO, InviteDTO, InviteRequestDTO, InviteRequestStatusDTO, InviteStatusDTO } from '../../../shared/web-api';
import { checkExpiresInDays, checkInviteNote, checkMaxUses, INVITE_NOTE_MAX } from '../../../shared/invite-code';

/* ---------------- 分段 ---------------- */

export type AdminTab = 'requests' | 'invites' | 'users';

/** 地址里的 ?tab=，不认识的一律回到「申请」。 */
export function parseAdminTab(v: string | null): AdminTab {
  return v === 'invites' || v === 'users' ? v : 'requests';
}

export function adminHref(tab: AdminTab = 'requests'): string {
  return tab === 'requests' ? '/admin' : `/admin?tab=${tab}`;
}

/** 读屏念的待处理数：「3 条待处理申请」。 */
export function pendingLabel(n: number): string {
  return `${n} 条待处理申请`;
}

/* ---------------- 邀请码 ---------------- */

/** 状态记号（MarkKind 的子集）：有效=光环（等人来注册），已用完=对勾，过期或吊销=空心圈。 */
export type InviteMark = 'halo' | 'done' | 'idle';

export const INVITE_STATUS_TEXT: Record<InviteStatusDTO, { label: string; mark: InviteMark; dim: boolean }> = {
  active: { label: '有效', mark: 'halo', dim: false },
  exhausted: { label: '已用完', mark: 'done', dim: true },
  expired: { label: '已过期', mark: 'idle', dim: true },
  revoked: { label: '已吊销', mark: 'idle', dim: true },
};

/** 页面开着的时候也可能到期：服务端说有效、但已过了到期时间的，按已过期显示和处理。 */
export function effectiveInviteStatus(invite: Pick<InviteDTO, 'status' | 'expiresAt'>, now: Date = new Date()): InviteStatusDTO {
  if (invite.status !== 'active' || invite.expiresAt === null) return invite.status;
  const t = new Date(invite.expiresAt).getTime();
  return Number.isFinite(t) && t <= now.getTime() ? 'expired' : 'active';
}

/** 本地日期 2026-12-12。 */
export function formatDate(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

/** 离到期还有多久：「剩 6 天」「剩 5 小时」；已到期或长期有效为 null。 */
export function timeLeft(expiresAt: string | null, now: Date = new Date()): string | null {
  if (expiresAt === null) return null;
  const ms = new Date(expiresAt).getTime() - now.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const hours = Math.ceil(ms / 3600_000);
  return hours < 24 ? `剩 ${hours} 小时` : `剩 ${Math.ceil(hours / 24)} 天`;
}

/** 有效期一栏：长期，或到期日期（还有效时带剩余时间）。 */
export function expiryText(expiresAt: string | null, now: Date = new Date()): { text: string; left: string | null } {
  if (expiresAt === null) return { text: '长期', left: null };
  return { text: formatDate(expiresAt), left: timeLeft(expiresAt, now) };
}

/** 新建成功后的一句说明：「可用 3 次，30 天内有效」。 */
export function inviteTermsText(maxUses: number, expiresInDays: number | null): string {
  const uses = maxUses === 1 ? '只能注册一个账号' : `可以注册 ${maxUses} 个账号`;
  return `${expiresInDays === null ? '长期有效' : `${expiresInDays} 天内有效`}，${uses}`;
}

export function usesText(useCount: number, maxUses: number): string {
  return `${useCount} / ${maxUses}`;
}

/** 用邀请码注册的用户：最多列出 max 个，多了写「等 N 人」；没有为 null。 */
export function usersText(users: { username: string }[], max = 3): string | null {
  if (users.length === 0) return null;
  const names = users.slice(0, max).map((u) => u.username).join('、');
  return users.length > max ? `${names} 等 ${users.length} 人` : names;
}

/* ---------------- 新建、通过时的参数 ---------------- */

/** 可用次数输入框 → 整数；不合法时给出错误。 */
export function parseMaxUses(raw: string): { value: number; error: null } | { value: null; error: string } {
  const s = raw.trim();
  const n = /^\d{1,7}$/.test(s) ? Number(s) : Number.NaN;
  const error = checkMaxUses(n);
  return error ? { value: null, error } : { value: n, error: null };
}

/** 有效期下拉框的值：天数，长期为 never。 */
export function expiryValue(days: number | null): string {
  return days === null ? 'never' : String(days);
}

export function parseExpiryValue(v: string): number | null {
  return v === 'never' ? null : Number(v);
}

/** 新建邀请码、通过申请的表单：备注、可用次数（输入框原文）、有效期天数（null 为长期）。 */
export interface InviteTermsForm {
  note: string;
  maxUses: string;
  expiresInDays: number | null;
}

export type InviteTermsErrors = Partial<Record<keyof InviteTermsForm, string>>;

/** 用 shared 的规则校验；通过时给出请求体里的三项（备注已 trim）。 */
export function checkInviteTerms(
  form: InviteTermsForm,
): { ok: true; value: { note: string; maxUses: number; expiresInDays: number | null } } | { ok: false; errors: InviteTermsErrors } {
  const errors: InviteTermsErrors = {};
  const note = form.note.trim();
  const noteError = checkInviteNote(note);
  if (noteError) errors.note = noteError;
  const uses = parseMaxUses(form.maxUses);
  if (uses.error !== null) errors.maxUses = uses.error;
  const expiryError = checkExpiresInDays(form.expiresInDays);
  if (expiryError) errors.expiresInDays = expiryError;
  if (uses.value === null || Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { note, maxUses: uses.value, expiresInDays: form.expiresInDays } };
}

/** 通过申请时邀请码的默认备注「申请：<称呼>」，按字符（不是 UTF-16 码元）截到上限。 */
export function defaultApproveNote(name: string): string {
  return Array.from(`申请：${name}`).slice(0, INVITE_NOTE_MAX).join('');
}

/* ---------------- 申请 ---------------- */

export const REQUEST_STATUS_TEXT: Record<InviteRequestStatusDTO, { label: string; mark: 'needs' | 'done' | 'idle' }> = {
  pending: { label: '待处理', mark: 'needs' },
  approved: { label: '已通过', mark: 'done' },
  rejected: { label: '未通过', mark: 'idle' },
};

/** 分成待处理（按提交时间升序，先来的先处理）和已处理（按处理时间倒序）。 */
export function groupRequests(items: InviteRequestDTO[]): { pending: InviteRequestDTO[]; decided: InviteRequestDTO[] } {
  const time = (s: string | null) => (s ? new Date(s).getTime() || 0 : 0);
  const pending = items.filter((r) => r.status === 'pending').sort((a, b) => time(a.createdAt) - time(b.createdAt));
  const decided = items.filter((r) => r.status !== 'pending').sort((a, b) => time(b.decidedAt) - time(a.decidedAt));
  return { pending, decided };
}

/* ---------------- 用户 ---------------- */

/** 注册方式一栏。 */
export function userInviteText(user: Pick<AdminUserDTO, 'isAdmin' | 'invite'>): { title: string; note: string | null } {
  const inv = user.invite;
  if (!inv) return { title: user.isAdmin ? '管理员初始化' : '邀请已删除', note: null };
  return { title: inv.code ?? '旧邀请链接', note: inv.note || null };
}

/** 只能删除别的普通用户。 */
export function canDeleteUser(user: Pick<AdminUserDTO, 'id' | 'isAdmin'>, currentUserId: string): boolean {
  return !user.isAdmin && user.id !== currentUserId;
}
