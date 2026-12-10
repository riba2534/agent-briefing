/**
 * 配置：BOX_ORIGIN（盒子用的独立源）只接受 http(s) 的源，不能和本站同源；不设时为 null（盒子和本站同源）。
 */
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const env = (extra: Record<string, string>) => ({ PUBLIC_URL: 'https://briefing.example.com', ...extra });

describe('BOX_ORIGIN', () => {
  it('不设或为空：null', () => {
    expect(loadConfig(env({})).boxOrigin).toBeNull();
    expect(loadConfig(env({ BOX_ORIGIN: ' ' })).boxOrigin).toBeNull();
  });

  it('规范成源：去掉结尾斜杠，默认端口不写，主机名小写', () => {
    expect(loadConfig(env({ BOX_ORIGIN: 'https://Box.Example.net/' })).boxOrigin).toBe('https://box.example.net');
    expect(loadConfig(env({ BOX_ORIGIN: 'https://box.example.net:443' })).boxOrigin).toBe('https://box.example.net');
    expect(loadConfig(env({ BOX_ORIGIN: 'http://127.0.0.1:18141' })).boxOrigin).toBe('http://127.0.0.1:18141');
  });

  it('带路径、查询、用户名，不是 http(s)，不是 URL，和本站同源：启动时报错', () => {
    for (const bad of ['https://box.example.net/box', 'https://box.example.net/?a=1', 'https://u:p@box.example.net', 'ftp://box.example.net', 'box.example.net', 'https://briefing.example.com']) {
      expect(() => loadConfig(env({ BOX_ORIGIN: bad })), bad).toThrow(/BOX_ORIGIN/);
    }
  });
});
