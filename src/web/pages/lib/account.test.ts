import { describe, expect, it } from 'vitest';
import type { InviteDTO } from '../../../shared/web-api';
import { agentInstructions, trimBaseUrl } from './agent-instructions';
import { inviteStatus, validatePasswordChange, validateRegister } from './account';

describe('agentInstructions', () => {
  it('和契约第 5 节的文本逐字一致', () => {
    expect(agentInstructions('https://briefing.example.com', 'abk_demo1234_EXAMPLEONLY')).toBe(
      [
        '你可以用 Agent Briefing 把需要我批阅的方案做成网页。',
        '地址：https://briefing.example.com',
        'API key：abk_demo1234_EXAMPLEONLY',
        '（放进环境变量 BRIEFING_KEY，不要写进代码仓库）',
        '先读使用说明：curl -s https://briefing.example.com/agent-guide.md',
      ].join('\n'),
    );
  });

  it('去掉地址末尾的 /', () => {
    expect(trimBaseUrl('https://briefing.example.com/')).toBe('https://briefing.example.com');
    expect(trimBaseUrl(' https://briefing.example.com// ')).toBe('https://briefing.example.com');
    expect(agentInstructions('https://briefing.example.com/', 'k')).toContain('curl -s https://briefing.example.com/agent-guide.md');
  });
});

describe('validateRegister', () => {
  const ok = { username: 'alice_01', password: 'correct horse', confirm: 'correct horse', email: '' };
  it('合法表单没有错误', () => {
    expect(validateRegister(ok)).toEqual({});
    expect(validateRegister({ ...ok, email: 'alice@example.com' })).toEqual({});
  });
  it('逐项报错', () => {
    expect(validateRegister({ ...ok, username: 'al' }).username).toBeTruthy();
    expect(validateRegister({ ...ok, username: '中文名字' }).username).toBeTruthy();
    expect(validateRegister({ ...ok, password: 'short', confirm: 'short' }).password).toBe('密码至少 8 个字符');
    expect(validateRegister({ ...ok, confirm: 'different!' }).confirm).toBe('两次输入的密码不一致');
    expect(validateRegister({ ...ok, email: 'not-an-email' }).email).toBe('邮箱格式不对');
  });
});

describe('validatePasswordChange', () => {
  it('当前密码必填，新密码规则和确认', () => {
    expect(validatePasswordChange({ current: 'old-password', next: 'new-password', confirm: 'new-password' })).toEqual({});
    expect(validatePasswordChange({ current: '', next: 'new-password', confirm: 'new-password' }).current).toBeTruthy();
    expect(validatePasswordChange({ current: 'x', next: 'short', confirm: 'short' }).next).toBeTruthy();
    expect(validatePasswordChange({ current: 'x', next: 'new-password', confirm: 'new-passwor' }).confirm).toBeTruthy();
  });
});

describe('inviteStatus', () => {
  const now = new Date('2026-12-04T00:00:00Z');
  const base: InviteDTO = {
    id: 'inv_1',
    note: '给朋友 A',
    createdAt: '2026-12-03T00:00:00Z',
    expiresAt: '2026-12-10T00:00:00Z',
    usedAt: null,
    usedByUsername: null,
    revokedAt: null,
    status: 'active',
  };
  it('未使用时显示剩余天数或小时数', () => {
    expect(inviteStatus(base, now)).toEqual({ label: '未使用 · 6 天后过期', tone: 'pending' });
    expect(inviteStatus({ ...base, expiresAt: '2026-12-04T05:30:00Z' }, now).label).toBe('未使用 · 6 小时后过期');
    expect(inviteStatus({ ...base, expiresAt: '2026-12-03T23:00:00Z' }, now).label).toBe('已过期');
  });
  it('其他状态', () => {
    expect(inviteStatus({ ...base, status: 'used', usedByUsername: 'bob' }, now)).toEqual({ label: '已使用 · bob', tone: 'reviewed' });
    expect(inviteStatus({ ...base, status: 'revoked' }, now).label).toBe('已撤销');
    expect(inviteStatus({ ...base, status: 'expired' }, now).label).toBe('已过期');
  });
});
