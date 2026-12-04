import { describe, expect, it } from 'vitest';
import { agentInstructions, trimBaseUrl } from './agent-instructions';
import { validatePasswordChange, validateRegister } from './account';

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
