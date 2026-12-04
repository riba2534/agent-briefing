import { charCount } from '../../../shared/briefing/issues';
import { checkInviteRequest, type InviteRequestForm } from '../../../shared/invite-code';
import type { CreateInviteRequestRequest, InviteRequestStatusResponse } from '../../../shared/web-api';
import { ApiRequestError, errorMessage } from '../../api';
import { formatDateTime } from '../../ui/format';
import { waitText } from '../../components/AuthLayout';
import { retryAfterSeconds } from './nav';

export type ApplyErrors = Partial<Record<keyof InviteRequestForm, string>>;

/** 申请表单的前端校验（和服务端同一套规则，先 trim 再校验）。 */
export function validateApply(f: InviteRequestForm): ApplyErrors {
  return checkInviteRequest(f);
}

/** 提交的请求体：各字段去掉首尾空白；website 是给机器人的隐藏字段，原样带上。 */
export function applyRequestBody(f: InviteRequestForm, website: string): CreateInviteRequestRequest {
  return { name: f.name.trim(), contact: f.contact.trim(), reason: f.reason.trim(), website };
}

/** 字数提示「n / 上限」：按 trim 后的字符数算（和校验一致），超出时 over 为 true。 */
export function lengthCounter(value: string, max: number): { text: string; over: boolean } {
  const n = charCount(value.trim());
  return { text: `${n} / ${max}`, over: n > max };
}

/** 限速提示：服务端的文案 + 还要等多久（先去掉文案末尾自带的「请稍后再试」「请 n 分钟后再试」和句号，免得重复）。 */
export function waitMessage(message: string, sec: number): string {
  const trimEnd = (s: string) => s.replace(/[。.！!\s]+$/, '');
  const base = trimEnd(trimEnd(message).replace(/[，,；;]?\s*请?\s*(?:稍后|\d+\s*(?:秒|分钟|小时)后)再试$/, ''));
  return `${base || '提交次数过多'}，请 ${waitText(sec)}后再试`;
}

/** 提交申请失败后界面怎么处理。 */
export type ApplyFailure =
  | { kind: 'closed' }
  | { kind: 'field'; field: keyof InviteRequestForm; message: string }
  | { kind: 'wait'; message: string; sec: number }
  | { kind: 'message'; message: string };

/** 把 POST /api/web/invite-requests 的错误归类。 */
export function applyFailure(err: unknown): ApplyFailure {
  const message = errorMessage(err);
  if (!(err instanceof ApiRequestError)) return { kind: 'message', message };
  if (err.status === 403 && err.code === 'requests_closed') return { kind: 'closed' };
  if (err.status === 429) {
    // rate_limited 带等待时间；too_many_pending 等其他 429 直接显示服务端的文案
    const sec = err.code === 'rate_limited' ? retryAfterSeconds(err) : null;
    return sec ? { kind: 'wait', message, sec } : { kind: 'message', message };
  }
  const field = err.body?.error?.field;
  if (field === 'name' || field === 'contact' || field === 'reason') return { kind: 'field', field, message };
  return { kind: 'message', message };
}

/** 邀请码的有效期文案：「长期有效」或「<时间> 前有效」。 */
export function inviteExpiryText(expiresAt: string | null): string {
  return expiresAt ? `${formatDateTime(expiresAt)} 前有效` : '长期有效';
}

/** 带邀请码预填的站内注册地址。 */
export function registerPath(code: string): string {
  return `/register?code=${encodeURIComponent(code)}`;
}

/**
 * 查询页的几种情况：待处理；已通过且邀请码能用；已通过但邀请码已用完、已过期、已吊销、已删除；未通过。
 */
export type RequestStatusKind = 'pending' | 'usable' | 'exhausted' | 'expired' | 'revoked' | 'deleted' | 'rejected';

export interface RequestStatusView {
  kind: RequestStatusKind;
  /** 大标题，一项一行 */
  title: string[];
  /** 标题下的一句话 */
  lead: string;
  /** 状态记号：琥珀点（待处理）、绿色对勾（已通过）、红叉（未通过） */
  mark: 'needs' | 'ok' | 'reject';
  label: string;
  /** 状态后面的时间：提交于 / 处理于 */
  time: string;
  /** 状态下面的说明；没有为 null */
  note: string | null;
}

const KEEP_LINK = '这个页面就是你的专属查询链接，请收藏好；网站不会发邮件或通知你。';

/** 查询页的文案（纯函数，便于测试）。申请人填的称呼、管理员填的原因不在这里拼，由页面按纯文本单独显示。 */
export function requestStatusView(res: InviteRequestStatusResponse): RequestStatusView {
  const decided = `处理于 ${formatDateTime(res.decidedAt ?? res.createdAt)}`;
  if (res.status === 'pending') {
    return {
      kind: 'pending',
      title: ['申请已收到，', '等管理员处理。'],
      lead: KEEP_LINK,
      mark: 'needs',
      label: '待处理',
      time: `提交于 ${formatDateTime(res.createdAt)}`,
      note: '管理员处理后，这个页面会显示结果。过些时候再打开这个链接看看。',
    };
  }
  if (res.status === 'rejected') {
    return {
      kind: 'rejected',
      title: ['申请没有通过。'],
      lead: '有疑问的话，可以在站外联系管理员。',
      mark: 'reject',
      label: '未通过',
      time: decided,
      note: res.rejectReason ? null : '管理员没有填写原因。',
    };
  }
  const approved = { mark: 'ok' as const, label: '已通过', time: decided };
  const invite = res.invite;
  if (!invite) {
    return {
      ...approved,
      kind: 'deleted',
      title: ['申请通过了，', '但邀请码已被删除。'],
      lead: '请联系管理员重新发一个邀请码。',
      note: '管理员删除了为这条申请生成的邀请码，现在没法用它注册。',
    };
  }
  switch (invite.status) {
    case 'active':
      return {
        ...approved,
        kind: 'usable',
        title: ['申请通过了，', '这是你的邀请码。'],
        lead: '用它注册账号，注册后直接登录。',
        note: null,
      };
    case 'exhausted':
      return {
        ...approved,
        kind: 'exhausted',
        title: ['申请通过了，', '邀请码已经用过。'],
        lead: '如果是你自己注册的，直接登录就行。',
        note: '这个邀请码的次数已经用完。如果不是你本人用的，请联系管理员。',
      };
    case 'expired':
      return {
        ...approved,
        kind: 'expired',
        title: ['申请通过了，', '但邀请码已过期。'],
        lead: '请联系管理员重新发一个邀请码。',
        note: '这个邀请码已过期，不能再用来注册。',
      };
    case 'revoked':
      return {
        ...approved,
        kind: 'revoked',
        title: ['申请通过了，', '但邀请码已吊销。'],
        lead: '请联系管理员重新发一个邀请码。',
        note: '管理员吊销了这个邀请码，不能再用来注册。',
      };
  }
}
