import { describe, expect, it } from 'vitest';
import type { InviteDTO } from '../../../shared/web-api';
import { inviteStatus } from './admin';

describe('inviteStatus', () => {
  const now = new Date('2026-12-04T00:00:00Z');
  const base: InviteDTO = {
    id: 'iv_1',
    kind: 'code',
    code: '7KQM-W4XR-9HZD',
    registerUrl: 'https://briefing.example.com/register?code=7KQM-W4XR-9HZD',
    note: '给朋友 A',
    createdAt: '2026-12-03T00:00:00Z',
    createdByUsername: 'admin',
    expiresAt: '2026-12-10T00:00:00Z',
    maxUses: 1,
    useCount: 0,
    revokedAt: null,
    status: 'active',
    users: [],
    request: null,
  };
  it('有效时显示剩余天数或小时数', () => {
    expect(inviteStatus(base, now)).toEqual({ label: '有效 · 6 天后过期', tone: 'pending' });
    expect(inviteStatus({ ...base, expiresAt: '2026-12-04T05:30:00Z' }, now).label).toBe('有效 · 6 小时后过期');
    expect(inviteStatus({ ...base, expiresAt: '2026-12-03T23:00:00Z' }, now).label).toBe('已过期');
    expect(inviteStatus({ ...base, expiresAt: null }, now).label).toBe('有效 · 长期');
  });
  it('其他状态', () => {
    expect(inviteStatus({ ...base, status: 'exhausted' }, now)).toEqual({ label: '已用完', tone: 'reviewed' });
    expect(inviteStatus({ ...base, status: 'revoked' }, now).label).toBe('已吊销');
    expect(inviteStatus({ ...base, status: 'expired' }, now).label).toBe('已过期');
  });
});
