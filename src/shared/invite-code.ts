/**
 * 邀请码与邀请申请的共用规则：前端表单和服务端按同一套规则校验。
 *
 * 邀请码是人能念、能手输的短码：12 位，分三组显示（例如 7KQM-W4XR-9HZD）。
 * 字母表去掉了容易混淆的 0 O 1 I L，以及 U（Crockford base32 的做法），共 30 个字符，
 * 12 位约 59 bit 熵；注册和检查接口按 IP 限速，无法枚举。输入不区分大小写，空格和连字符会被忽略。
 */
import { charCount, forbiddenChar } from './briefing/issues';

export const INVITE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const INVITE_CODE_LENGTH = 12;
const INVITE_CODE_GROUP = 4;

/**
 * 把用户输入规范化成库里存的形式（大写、去掉空格和连字符）。
 * 不是合法的邀请码（长度不对、含字母表以外的字符）时返回 null。
 */
export function normalizeInviteCode(input: string): string | null {
  if (typeof input !== 'string' || input.length > 64) return null;
  const s = input.replace(/[\s\-_]/g, '').toUpperCase();
  if (s.length !== INVITE_CODE_LENGTH) return null;
  for (const ch of s) if (!INVITE_CODE_ALPHABET.includes(ch)) return null;
  return s;
}

/** 规范化的邀请码 → 显示形式 XXXX-XXXX-XXXX。 */
export function formatInviteCode(code: string): string {
  const groups: string[] = [];
  for (let i = 0; i < code.length; i += INVITE_CODE_GROUP) groups.push(code.slice(i, i + INVITE_CODE_GROUP));
  return groups.join('-');
}

/* ---------------- 邀请码的参数 ---------------- */

export const INVITE_NOTE_MAX = 100;
/** 单个邀请码最多可用的次数。 */
export const INVITE_MAX_USES_LIMIT = 1000;
export const INVITE_DEFAULT_MAX_USES = 1;
/** 有效期上限（天）；null 表示长期有效。 */
export const INVITE_EXPIRES_IN_DAYS_MAX = 365;
/** 管理员新建邀请码时的默认有效期（天）。 */
export const INVITE_DEFAULT_EXPIRES_IN_DAYS = 7;
/** 通过申请时生成的邀请码的默认有效期（天）：申请人不一定马上来查看。 */
export const REQUEST_INVITE_DEFAULT_EXPIRES_IN_DAYS = 30;
/** 界面上的有效期选项。 */
export const INVITE_EXPIRY_CHOICES: { days: number | null; label: string }[] = [
  { days: 1, label: '1 天' },
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
  { days: 90, label: '90 天' },
  { days: null, label: '长期' },
];

/** 通过申请时生成的邀请码的默认备注：「申请：<称呼>」，按字符截到 INVITE_NOTE_MAX。前端预填和服务端兜底都用它。 */
export function defaultApproveNote(name: string): string {
  return Array.from(`申请：${name}`).slice(0, INVITE_NOTE_MAX).join('');
}

/** 校验可用次数，返回错误信息或 null。 */
export function checkMaxUses(n: unknown): string | null {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > INVITE_MAX_USES_LIMIT) {
    return `可用次数是 1–${INVITE_MAX_USES_LIMIT} 的整数`;
  }
  return null;
}

/** 校验有效期天数（null 表示长期），返回错误信息或 null。 */
export function checkExpiresInDays(n: unknown): string | null {
  if (n === null) return null;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > INVITE_EXPIRES_IN_DAYS_MAX) {
    return `有效期是 1–${INVITE_EXPIRES_IN_DAYS_MAX} 天，或者长期`;
  }
  return null;
}

/** 校验备注（单行，可为空），返回错误信息或 null。 */
export function checkInviteNote(note: string): string | null {
  if (charCount(note) > INVITE_NOTE_MAX) return `备注最多 ${INVITE_NOTE_MAX} 个字符`;
  const bad = forbiddenChar(note, false);
  if (bad) return `备注不能包含 ${bad}`;
  return null;
}

/* ---------------- 邀请申请 ---------------- */

export const REQUEST_NAME_MAX = 40;
export const REQUEST_CONTACT_MAX = 120;
export const REQUEST_REASON_MAX = 1000;
export const REQUEST_REJECT_REASON_MAX = 200;

export interface InviteRequestForm {
  name: string;
  contact: string;
  reason: string;
}

/**
 * 校验申请表单（先 trim 再校验），返回各字段的错误，没有错误返回空对象。
 * 称呼、联系方式是单行；理由可以换行。都不允许控制字符和双向文本控制字符。
 */
export function checkInviteRequest(f: InviteRequestForm): Partial<Record<keyof InviteRequestForm, string>> {
  const errors: Partial<Record<keyof InviteRequestForm, string>> = {};
  const rules: [keyof InviteRequestForm, string, number, boolean][] = [
    ['name', '称呼', REQUEST_NAME_MAX, false],
    ['contact', '联系方式', REQUEST_CONTACT_MAX, false],
    ['reason', '申请理由', REQUEST_REASON_MAX, true],
  ];
  for (const [key, label, max, multiline] of rules) {
    const v = typeof f[key] === 'string' ? f[key].trim() : '';
    if (!v) errors[key] = `请填写${label}`;
    else if (charCount(v) > max) errors[key] = `${label}最多 ${max} 个字符`;
    else {
      const bad = forbiddenChar(v, multiline);
      if (bad) errors[key] = `${label}不能包含 ${bad}`;
    }
  }
  return errors;
}

/** 校验拒绝原因（可为空，单行），返回错误信息或 null。 */
export function checkRejectReason(reason: string): string | null {
  if (charCount(reason) > REQUEST_REJECT_REASON_MAX) return `原因最多 ${REQUEST_REJECT_REASON_MAX} 个字符`;
  const bad = forbiddenChar(reason, false);
  if (bad) return `原因不能包含 ${bad}`;
  return null;
}
