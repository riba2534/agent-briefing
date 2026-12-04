import { describe, expect, it } from 'vitest';
import type { AdminUserDTO, InviteRequestDTO } from '../../../shared/web-api';
import { defaultApproveNote, INVITE_EXPIRY_CHOICES, INVITE_NOTE_MAX } from '../../../shared/invite-code';
import { formatDate } from '../../ui/format';
import { adminHref, parseAdminTab, pendingLabel } from '../../components/admin/nav';
import {
  canDeleteUser,
  checkInviteTerms,
  effectiveInviteStatus,
  expiryText,
  expiryValue,
  groupRequests,
  INVITE_STATUS_TEXT,
  inviteTermsText,
  parseExpiryValue,
  parseMaxUses,
  timeLeft,
  userInviteText,
  usersText,
  usesText,
} from './admin';

const now = new Date('2026-12-04T12:00:00Z');

describe('分段', () => {
  it('?tab= 只认三种，其余回到申请', () => {
    expect(parseAdminTab(null)).toBe('requests');
    expect(parseAdminTab('invites')).toBe('invites');
    expect(parseAdminTab('users')).toBe('users');
    expect(parseAdminTab('requests')).toBe('requests');
    expect(parseAdminTab('keys')).toBe('requests');
  });
  it('adminHref：默认的申请不带参数', () => {
    expect(adminHref()).toBe('/admin');
    expect(adminHref('requests')).toBe('/admin');
    expect(adminHref('invites')).toBe('/admin?tab=invites');
    expect(adminHref('users')).toBe('/admin?tab=users');
  });
  it('pendingLabel', () => {
    expect(pendingLabel(3)).toBe('3 条待处理申请');
  });
});

describe('邀请码状态与有效期', () => {
  it('四种状态的文字和记号', () => {
    expect(INVITE_STATUS_TEXT.active).toEqual({ label: '有效', mark: 'halo', dim: false });
    expect(INVITE_STATUS_TEXT.exhausted.label).toBe('已用完');
    expect(INVITE_STATUS_TEXT.expired.label).toBe('已过期');
    expect(INVITE_STATUS_TEXT.revoked.label).toBe('已吊销');
  });
  it('服务端说有效、但已过到期时间的按已过期', () => {
    expect(effectiveInviteStatus({ status: 'active', expiresAt: '2026-12-10T00:00:00Z' }, now)).toBe('active');
    expect(effectiveInviteStatus({ status: 'active', expiresAt: '2026-12-04T11:59:00Z' }, now)).toBe('expired');
    expect(effectiveInviteStatus({ status: 'active', expiresAt: null }, now)).toBe('active');
    expect(effectiveInviteStatus({ status: 'revoked', expiresAt: '2026-12-01T00:00:00Z' }, now)).toBe('revoked');
    expect(effectiveInviteStatus({ status: 'exhausted', expiresAt: null }, now)).toBe('exhausted');
  });
  it('剩余时间：不足一天按小时，向上取整', () => {
    expect(timeLeft('2026-12-10T12:00:00Z', now)).toBe('剩 6 天');
    expect(timeLeft('2026-12-04T17:30:00Z', now)).toBe('剩 6 小时');
    expect(timeLeft('2026-12-05T12:00:00Z', now)).toBe('剩 1 天');
    expect(timeLeft('2026-12-04T11:00:00Z', now)).toBeNull();
    expect(timeLeft(null, now)).toBeNull();
    expect(timeLeft('不是时间', now)).toBeNull();
  });
  it('有效期一栏：长期，或日期 + 剩余', () => {
    expect(expiryText(null, now)).toEqual({ text: '长期', left: null });
    expect(expiryText('2026-12-11T12:00:00Z', now)).toEqual({ text: '2026-12-11', left: '剩 7 天' });
    expect(expiryText('2026-12-01T12:00:00Z', now)).toEqual({ text: '2026-12-01', left: null });
    expect(formatDate('坏的')).toBe('—');
  });
  it('新建成功后的说明', () => {
    expect(inviteTermsText(1, 7)).toBe('7 天内有效，只能注册一个账号');
    expect(inviteTermsText(5, null)).toBe('长期有效，可以注册 5 个账号');
  });
  it('已用次数和注册的用户', () => {
    expect(usesText(2, 5)).toBe('2 / 5');
    expect(usersText([])).toBeNull();
    expect(usersText([{ username: 'alice' }, { username: 'bob' }])).toBe('alice、bob');
    const many = ['a', 'b', 'c', 'd', 'e'].map((username) => ({ username }));
    expect(usersText(many)).toBe('a、b、c 等 5 人');
    expect(usersText(many, 5)).toBe('a、b、c、d、e');
  });
});

describe('新建、通过的参数', () => {
  it('可用次数：1–1000 的整数', () => {
    expect(parseMaxUses('1')).toEqual({ value: 1, error: null });
    expect(parseMaxUses(' 1000 ')).toEqual({ value: 1000, error: null });
    for (const bad of ['', '0', '1001', '1.5', '-1', 'abc', '1e3', '99999999']) {
      expect(parseMaxUses(bad).error, bad).toBe('可用次数是 1–1000 的整数');
    }
  });
  it('有效期下拉框的值和天数互转，覆盖全部选项', () => {
    for (const c of INVITE_EXPIRY_CHOICES) expect(parseExpiryValue(expiryValue(c.days))).toBe(c.days);
    expect(expiryValue(null)).toBe('never');
    expect(expiryValue(30)).toBe('30');
  });
  it('checkInviteTerms：通过时给出请求体，备注 trim', () => {
    expect(checkInviteTerms({ note: '  给朋友 A ', maxUses: '3', expiresInDays: 30 })).toEqual({
      ok: true,
      value: { note: '给朋友 A', maxUses: 3, expiresInDays: 30 },
    });
    expect(checkInviteTerms({ note: '', maxUses: '1', expiresInDays: null })).toEqual({
      ok: true,
      value: { note: '', maxUses: 1, expiresInDays: null },
    });
  });
  it('checkInviteTerms：逐项报错', () => {
    const r = checkInviteTerms({ note: 'x'.repeat(INVITE_NOTE_MAX + 1), maxUses: '0', expiresInDays: 400 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.note).toContain(`${INVITE_NOTE_MAX}`);
    expect(r.errors.maxUses).toBeTruthy();
    expect(r.errors.expiresInDays).toBeTruthy();
    const bad = checkInviteTerms({ note: 'a\u202eb', maxUses: '1', expiresInDays: 7 });
    expect(bad.ok ? null : bad.errors.note).toContain('双向文本控制字符');
  });
  it('默认备注「申请：<称呼>」按字符截到上限', () => {
    expect(defaultApproveNote('小王')).toBe('申请：小王');
    const long = defaultApproveNote('😀'.repeat(200));
    expect(Array.from(long)).toHaveLength(INVITE_NOTE_MAX);
    expect(long.startsWith('申请：😀')).toBe(true);
    // 不会把代理对截成半个
    expect(long.endsWith('😀')).toBe(true);
    expect(checkInviteTerms({ note: long, maxUses: '1', expiresInDays: 30 }).ok).toBe(true);
  });
});

describe('申请', () => {
  const req = (id: string, status: InviteRequestDTO['status'], createdAt: string, decidedAt: string | null = null): InviteRequestDTO => ({
    id,
    name: id,
    contact: 'someone@briefing.example.com',
    reason: '想试试',
    status,
    createdAt,
    decidedAt,
    decidedByUsername: decidedAt ? 'admin' : null,
    rejectReason: null,
    invite: null,
  });
  it('按状态分成待处理和已处理，不重新排序（顺序由服务端排好）', () => {
    const items = [
      req('r1', 'approved', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z'),
      req('r2', 'pending', '2026-12-03T00:00:00Z'),
      req('r3', 'rejected', '2026-12-01T01:00:00Z', '2026-12-03T00:00:00Z'),
      req('r4', 'pending', '2026-12-02T00:00:00Z'),
    ];
    const g = groupRequests(items);
    expect(g.pending.map((r) => r.id)).toEqual(['r2', 'r4']);
    expect(g.decided.map((r) => r.id)).toEqual(['r1', 'r3']);
    // 不改动传入的数组
    expect(items.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
  });
});

describe('用户', () => {
  const u = (over: Partial<AdminUserDTO>): AdminUserDTO => ({
    id: 'us_2',
    username: 'bob',
    email: null,
    isAdmin: false,
    createdAt: '2026-12-01T00:00:00Z',
    invite: null,
    ...over,
  });
  it('注册方式', () => {
    expect(userInviteText(u({ isAdmin: true }))).toEqual({ title: '管理员初始化', note: null });
    expect(userInviteText(u({}))).toEqual({ title: '邀请已删除', note: null });
    expect(userInviteText(u({ invite: { id: 'iv_1', code: '7KQM-W4XR-9HZD', note: '给朋友 A' } }))).toEqual({
      title: '7KQM-W4XR-9HZD',
      note: '给朋友 A',
    });
    expect(userInviteText(u({ invite: { id: 'iv_2', code: null, note: '' } }))).toEqual({ title: '旧邀请链接', note: null });
  });
  it('只能删除别的普通用户', () => {
    expect(canDeleteUser(u({}), 'us_1')).toBe(true);
    expect(canDeleteUser(u({ id: 'us_1' }), 'us_1')).toBe(false);
    expect(canDeleteUser(u({ isAdmin: true }), 'us_1')).toBe(false);
  });
});
