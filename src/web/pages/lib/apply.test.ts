import { describe, expect, it } from 'vitest';
import { REQUEST_CONTACT_MAX, REQUEST_NAME_MAX, REQUEST_REASON_MAX } from '../../../shared/invite-code';
import type { InviteRequestStatusResponse, InviteStatusDTO } from '../../../shared/web-api';
import { ApiRequestError } from '../../api';
import { formatDateTime } from '../../ui/format';
import {
  applyFailure,
  applyRequestBody,
  inviteExpiryText,
  lengthCounter,
  registerPath,
  requestStatusView,
  validateApply,
  waitMessage,
} from './apply';

const EVIL = '<img src=x onerror=alert(1)>';

describe('validateApply', () => {
  const ok = { name: '小林', contact: 'kobayashi@briefing.example.com', reason: '想让写代码的 Agent 把方案发给我批。\n每周两三次。' };
  it('合法表单没有错误（理由可以换行）', () => {
    expect(validateApply(ok)).toEqual({});
  });
  it('先 trim 再校验：只有空白算没填', () => {
    expect(validateApply({ ...ok, name: '   ' }).name).toBe('请填写称呼');
    expect(validateApply({ ...ok, contact: '' }).contact).toBe('请填写联系方式');
    expect(validateApply({ ...ok, reason: '\n\n' }).reason).toBe('请填写申请理由');
  });
  it('长度上限用共享常量', () => {
    expect(validateApply({ ...ok, name: '名'.repeat(REQUEST_NAME_MAX) }).name).toBeUndefined();
    expect(validateApply({ ...ok, name: '名'.repeat(REQUEST_NAME_MAX + 1) }).name).toBe(`称呼最多 ${REQUEST_NAME_MAX} 个字符`);
    expect(validateApply({ ...ok, contact: 'a'.repeat(REQUEST_CONTACT_MAX + 1) }).contact).toBeTruthy();
    expect(validateApply({ ...ok, reason: '字'.repeat(REQUEST_REASON_MAX + 1) }).reason).toBeTruthy();
  });
  it('控制字符报错；称呼、联系方式不能换行', () => {
    expect(validateApply({ ...ok, contact: 'a\u0007b' }).contact).toContain('控制字符');
    expect(validateApply({ ...ok, name: '小\n林' }).name).toContain('换行');
    expect(validateApply({ ...ok, reason: '理由\u202e反转' }).reason).toContain('双向文本控制字符');
  });
});

describe('applyRequestBody', () => {
  it('字段去掉首尾空白，website 原样带上', () => {
    expect(applyRequestBody({ name: ' 小林 ', contact: ' wx: kobayashi ', reason: '\n理由\n' }, '')).toEqual({
      name: '小林',
      contact: 'wx: kobayashi',
      reason: '理由',
      website: '',
    });
    expect(applyRequestBody({ name: 'a', contact: 'b', reason: 'c' }, 'https://spam.example.com').website).toBe('https://spam.example.com');
  });
});

describe('lengthCounter', () => {
  it('按 trim 后的字符数算，超出上限时 over', () => {
    expect(lengthCounter('  abc  ', 1000)).toEqual({ text: '3 / 1000', over: false });
    expect(lengthCounter('😀😀', 2)).toEqual({ text: '2 / 2', over: false });
    expect(lengthCounter('a'.repeat(1001), 1000)).toEqual({ text: '1001 / 1000', over: true });
  });
});

describe('waitMessage', () => {
  it('服务端文案 + 等待时间，不重复「稍后再试」', () => {
    expect(waitMessage('提交太频繁了', 2400)).toBe('提交太频繁了，请 40 分钟后再试');
    expect(waitMessage('提交太频繁了，请稍后再试。', 30)).toBe('提交太频繁了，请 30 秒后再试');
    expect(waitMessage('提交太频繁了，请 40 分钟后再试', 2400)).toBe('提交太频繁了，请 40 分钟后再试');
    expect(waitMessage('', 5)).toBe('提交次数过多，请 5 秒后再试');
  });
});

function apiErr(status: number, code: string, message: string, extra: { field?: string; retry?: number } = {}): ApiRequestError {
  const item = { code, message, ...(extra.field ? { field: extra.field } : {}) };
  return new ApiRequestError(status, { error: item, errors: [item] }, 'x', extra.retry ?? null);
}

describe('applyFailure', () => {
  it('入口关闭', () => {
    expect(applyFailure(apiErr(403, 'requests_closed', '申请入口已关闭'))).toEqual({ kind: 'closed' });
    expect(applyFailure(apiErr(403, 'csrf_failed', '请刷新页面'))).toEqual({ kind: 'message', message: '请刷新页面' });
  });
  it('rate_limited 带等待时间；too_many_pending 直接显示文案', () => {
    expect(applyFailure(apiErr(429, 'rate_limited', '提交太频繁了', { retry: 1800 }))).toEqual({ kind: 'wait', message: '提交太频繁了', sec: 1800 });
    expect(applyFailure(apiErr(429, 'too_many_pending', '待处理的申请太多了，请过些时候再来', { retry: 60 }))).toEqual({
      kind: 'message',
      message: '待处理的申请太多了，请过些时候再来',
    });
  });
  it('字段错误落到对应字段，其余显示在表单底部', () => {
    expect(applyFailure(apiErr(400, 'invalid_request', '理由太长', { field: 'reason' }))).toEqual({ kind: 'field', field: 'reason', message: '理由太长' });
    expect(applyFailure(apiErr(400, 'invalid_request', '请求不对', { field: 'website' }))).toEqual({ kind: 'message', message: '请求不对' });
    expect(applyFailure(new TypeError('Failed to fetch'))).toEqual({ kind: 'message', message: '网络连接失败，请检查网络后重试' });
  });
});

describe('inviteExpiryText / registerPath', () => {
  it('有效期文案', () => {
    expect(inviteExpiryText(null)).toBe('长期有效');
    expect(inviteExpiryText('2027-01-03T04:00:00Z')).toBe(`${formatDateTime('2027-01-03T04:00:00Z')} 前有效`);
  });
  it('站内注册地址带上邀请码', () => {
    expect(registerPath('7KQM-W4XR-9HZD')).toBe('/register?code=7KQM-W4XR-9HZD');
    expect(registerPath('a&b c')).toBe('/register?code=a%26b%20c');
  });
});

describe('requestStatusView', () => {
  const base: InviteRequestStatusResponse = {
    status: 'pending',
    name: EVIL,
    createdAt: '2026-12-04T02:42:00Z',
    decidedAt: null,
    rejectReason: null,
    invite: null,
  };
  const approved = (status: InviteStatusDTO | null): InviteRequestStatusResponse => ({
    ...base,
    status: 'approved',
    decidedAt: '2026-12-05T03:00:00Z',
    invite: status
      ? { code: '7KQM-W4XR-9HZD', status, expiresAt: null, registerUrl: 'https://briefing.example.com/register?code=7KQM-W4XR-9HZD' }
      : null,
  });

  it('待处理：琥珀点 + 提交时间 + 处理后会显示结果', () => {
    const v = requestStatusView(base);
    expect(v).toMatchObject({ kind: 'pending', mark: 'needs', label: '待处理' });
    expect(v.time).toBe(`提交于 ${formatDateTime(base.createdAt)}`);
    expect(v.note).toContain('管理员处理后，这个页面会显示结果');
  });

  it('已通过：按邀请码的状态区分', () => {
    expect(requestStatusView(approved('active'))).toMatchObject({ kind: 'usable', mark: 'ok', label: '已通过', note: null });
    expect(requestStatusView(approved('active')).time).toBe(`处理于 ${formatDateTime('2026-12-05T03:00:00Z')}`);
    expect(requestStatusView(approved('exhausted'))).toMatchObject({ kind: 'exhausted', mark: 'ok' });
    expect(requestStatusView(approved('exhausted')).note).toContain('请联系管理员');
    expect(requestStatusView(approved('expired')).kind).toBe('expired');
    expect(requestStatusView(approved('expired')).note).toContain('已过期');
    expect(requestStatusView(approved('revoked')).kind).toBe('revoked');
    expect(requestStatusView(approved('revoked')).note).toContain('吊销');
    expect(requestStatusView(approved(null)).kind).toBe('deleted');
    expect(requestStatusView(approved(null)).note).toContain('删除');
  });

  it('未通过：有原因时不另加说明，没有原因时说明一句', () => {
    const rejected = { ...base, status: 'rejected' as const, decidedAt: '2026-12-05T03:00:00Z' };
    expect(requestStatusView({ ...rejected, rejectReason: '名额已满' })).toMatchObject({ kind: 'rejected', mark: 'reject', label: '未通过', note: null });
    expect(requestStatusView(rejected).note).toBe('管理员没有填写原因。');
  });

  it('文案里不拼申请人填的称呼和管理员填的原因', () => {
    for (const r of [base, approved('active'), approved(null), { ...base, status: 'rejected' as const, rejectReason: EVIL }]) {
      expect(JSON.stringify(requestStatusView(r))).not.toContain('<img');
    }
  });
});
