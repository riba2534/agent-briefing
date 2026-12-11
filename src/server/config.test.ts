/**
 * 配置：BOX_ORIGIN（盒子用的独立源）只接受 http(s) 的源，本站是 https 时也必须是 https，主机名只能有合法字符，
 * 不能和本站的主机相同或有父子域名关系；不设时为 null（盒子和本站同源）。
 */
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const env = (extra: Record<string, string>) => ({ PUBLIC_URL: 'https://briefing.example.com', ...extra });

describe('BOX_ORIGIN', () => {
  it('不设或为空：null', () => {
    expect(loadConfig(env({})).boxOrigin).toBeNull();
    expect(loadConfig(env({ BOX_ORIGIN: ' ' })).boxOrigin).toBeNull();
  });

  it('规范成源：去掉结尾斜杠，默认端口不写，主机名小写，国际化域名转成 xn--', () => {
    expect(loadConfig(env({ BOX_ORIGIN: 'https://Box.Example.net/' })).boxOrigin).toBe('https://box.example.net');
    expect(loadConfig(env({ BOX_ORIGIN: 'https://box.example.net:443' })).boxOrigin).toBe('https://box.example.net');
    expect(loadConfig(env({ BOX_ORIGIN: 'https://盒子.example' })).boxOrigin).toBe('https://xn--i8sz35d.example');
    expect(loadConfig(env({ BOX_ORIGIN: 'https://[::1]:8443' })).boxOrigin).toBe('https://[::1]:8443');
    // 本站是 http 时盒子的源可以是 http（本机演练）；主机不同就行
    expect(loadConfig({ PUBLIC_URL: 'http://127.0.0.1:18140', BOX_ORIGIN: 'http://localhost:18141' }).boxOrigin).toBe('http://localhost:18141');
  });

  it('带路径、查询、用户名，不是 http(s)，不是 URL，和本站同源：启动时报错', () => {
    for (const bad of ['https://box.example.net/box', 'https://box.example.net/?a=1', 'https://u:p@box.example.net', 'ftp://box.example.net', 'box.example.net', 'https://briefing.example.com']) {
      expect(() => loadConfig(env({ BOX_ORIGIN: bad })), bad).toThrow(/BOX_ORIGIN/);
    }
  });

  it('本站是 https 时盒子的源也必须是 https', () => {
    expect(() => loadConfig(env({ BOX_ORIGIN: 'http://box.example.net' }))).toThrow(/https/);
  });

  it('主机名只能有合法的字符（会原样写进 CSP）', () => {
    for (const bad of ['https://a;b.example', 'https://a,b.example', 'https://a_b.example', 'https://-a.example', 'https://a-.example', "https://a'b.example"]) {
      expect(() => loadConfig(env({ BOX_ORIGIN: bad })), bad).toThrow(/BOX_ORIGIN/);
    }
  });

  it('和本站的主机相同、是它的子域名或上级域名：启动时报错', () => {
    for (const bad of ['https://briefing.example.com:8443', 'https://box.briefing.example.com', 'https://a.b.briefing.example.com', 'https://example.com']) {
      expect(() => loadConfig(env({ BOX_ORIGIN: bad })), bad).toThrow(/另外注册的域名/);
    }
    // 只是后缀相同、不是子域名的可以
    expect(loadConfig(env({ BOX_ORIGIN: 'https://notbriefing.example.com' })).boxOrigin).toBe('https://notbriefing.example.com');
  });
});
