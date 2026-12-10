import { describe, expect, it } from 'vitest';
import { swBypasses } from './pwa';

describe('swBypasses', () => {
  it('接口、健康检查、给 Agent 的说明、Service Worker 和 Manifest 都直接走网络', () => {
    for (const p of ['/api/v1/pages', '/api/web/session', '/api/', '/healthz', '/agent-guide.md', '/llms.txt', '/openapi.json', '/sw.js', '/manifest.webmanifest']) {
      expect(swBypasses(p), p).toBe(true);
    }
  });
  it('编码过的路径按解码后的也看一遍；解码失败的一律旁路', () => {
    for (const p of ['/%61pi/box/pg_1.1.2.SIG/b1', '/%61%70%69/web/session', '/api%2Fbox', '/%68ealthz', '/%sw.js', '/%E0%A4%A']) {
      expect(swBypasses(p), p).toBe(true);
    }
    for (const p of ['/p/pg_%61', '/%61ssets/index-abc.js']) expect(swBypasses(p), p).toBe(false);
  });
  it('页面路由和静态资源交给 Service Worker', () => {
    for (const p of ['/', '/p/pg_1', '/s/sp_1', '/assets/index-abc.js', '/favicon.svg', '/apiary', '/healthz/x']) {
      expect(swBypasses(p), p).toBe(false);
    }
  });
});
