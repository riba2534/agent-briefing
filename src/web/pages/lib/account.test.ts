import { describe, expect, it } from 'vitest';
import { agentInstructions, trimBaseUrl } from './agent-instructions';
import { ApiRequestError } from '../../api';
import { formatDateTime } from '../../ui/format';
import { waitText } from '../../components/AuthLayout';
import {
  checkInviteCodeInput,
  inviteCheckText,
  registerFailure,
  tidyInviteCodeInput,
  validatePasswordChange,
  validateRegister,
} from './account';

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
  const ok = { code: '7KQM-W4XR-9HZD', username: 'alice_01', password: 'correct horse', confirm: 'correct horse', email: '' };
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
  it('邀请码必填，格式不对时报错', () => {
    expect(validateRegister({ ...ok, code: '  ' }).code).toBe('请填写邀请码');
    expect(validateRegister({ ...ok, code: '7KQM-W4XR' }).code).toContain('12 位');
    expect(validateRegister({ ...ok, code: '7kqm w4xr 9hzd' })).toEqual({});
  });
  it('旧邀请链接模式不校验邀请码', () => {
    expect(validateRegister({ ...ok, code: '' }, { code: false })).toEqual({});
  });
});

describe('checkInviteCodeInput', () => {
  it('接受邀请码：不区分大小写，忽略空格和连字符', () => {
    for (const v of ['7KQM-W4XR-9HZD', '7kqmw4xr9hzd', ' 7KQM W4XR 9HZD ', '7kqm-w4xr-9hzd']) expect(checkInviteCodeInput(v)).toBeNull();
  });
  it('接受旧邀请链接里的令牌（base64url）', () => {
    expect(checkInviteCodeInput('Zm9vYmFyLWV4YW1wbGVfdG9rZW4tb25seS1mb3ItdGVzdHM')).toBeNull();
  });
  it('拒绝空值、位数不对、字母表以外的字符', () => {
    expect(checkInviteCodeInput('')).toBe('请填写邀请码');
    expect(checkInviteCodeInput('7KQM-W4XR-9HZ')).toBeTruthy();
    expect(checkInviteCodeInput('7KQM-W4XR-9HZO')).toBeTruthy(); // O 不在字母表里
    expect(checkInviteCodeInput('7KQM-W4XR-9HZ0')).toBeTruthy(); // 0 不在字母表里
    expect(checkInviteCodeInput('7KQM W4XR 9HZD!')).toBeTruthy();
  });
});

describe('tidyInviteCodeInput', () => {
  it('合法邀请码整理成 XXXX-XXXX-XXXX', () => {
    expect(tidyInviteCodeInput('7kqmw4xr9hzd')).toBe('7KQM-W4XR-9HZD');
    expect(tidyInviteCodeInput(' 7kqm w4xr-9hzd ')).toBe('7KQM-W4XR-9HZD');
  });
  it('不是邀请码的只去掉首尾空白，不改大小写', () => {
    expect(tidyInviteCodeInput('  abc ')).toBe('abc');
    expect(tidyInviteCodeInput('Zm9vYmFyLWV4YW1wbGVfdG9rZW4')).toBe('Zm9vYmFyLWV4YW1wbGVfdG9rZW4');
  });
});

describe('inviteCheckText', () => {
  it('有效：到期时间或长期有效；无效：不能用', () => {
    const iso = '2026-12-12T02:00:00Z';
    expect(inviteCheckText({ valid: true, expiresAt: iso })).toEqual({ ok: true, text: `有效，${formatDateTime(iso)} 前可用` });
    expect(inviteCheckText({ valid: true, expiresAt: null })).toEqual({ ok: true, text: '长期有效' });
    const bad = inviteCheckText({ valid: false, expiresAt: null });
    expect(bad.ok).toBe(false);
    expect(bad.text.startsWith('这个邀请码不能用')).toBe(true);
  });
});

describe('waitText', () => {
  it('不到一分钟按秒，否则按分钟向上取整', () => {
    expect(waitText(0)).toBe('1 秒');
    expect(waitText(2.2)).toBe('3 秒');
    expect(waitText(59)).toBe('59 秒');
    expect(waitText(60)).toBe('1 分钟');
    expect(waitText(61)).toBe('2 分钟');
    expect(waitText(900)).toBe('15 分钟');
  });
});

function apiErr(status: number, code: string, message: string, extra: { field?: string; retry?: number } = {}): ApiRequestError {
  const item = { code, message, ...(extra.field ? { field: extra.field } : {}) };
  return new ApiRequestError(status, { error: item, errors: [item] }, 'x', extra.retry ?? null);
}

describe('registerFailure', () => {
  const invalid = apiErr(400, 'invalid_invite', '邀请码无效、已用完、已过期或已吊销');
  it('邀请码无效：邀请码一栏报错；旧链接模式切到失效页', () => {
    expect(registerFailure(invalid, false)).toEqual({ kind: 'field', field: 'code', message: '邀请码无效、已用完、已过期或已吊销' });
    expect(registerFailure(invalid, true)).toEqual({ kind: 'invite-gone' });
    expect(registerFailure(apiErr(400, 'invalid_request', '太长', { field: 'token' }), false)).toMatchObject({ field: 'code' });
  });
  it('429：有等待时间就倒计时，没有就提示稍后再试', () => {
    expect(registerFailure(apiErr(429, 'rate_limited', '尝试太多', { retry: 120 }), false)).toEqual({ kind: 'wait', sec: 120 });
    expect(registerFailure(apiErr(429, 'rate_limited', '尝试太多'), false)).toEqual({ kind: 'message', message: '尝试次数过多，请稍后再试' });
  });
  it('用户名被占用、字段错误落到对应字段，其余显示在表单底部', () => {
    expect(registerFailure(apiErr(409, 'username_taken', '用户名已被占用'), false)).toEqual({ kind: 'field', field: 'username', message: '用户名已被占用' });
    expect(registerFailure(apiErr(400, 'invalid_request', '密码太短', { field: 'password' }), true)).toEqual({
      kind: 'field',
      field: 'password',
      message: '密码太短',
    });
    expect(registerFailure(apiErr(500, 'internal', '服务器出错了'), false)).toEqual({ kind: 'message', message: '服务器出错了' });
    expect(registerFailure(new TypeError('Failed to fetch'), false)).toEqual({ kind: 'message', message: '网络连接失败，请检查网络后重试' });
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
