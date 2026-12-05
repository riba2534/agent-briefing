import { describe, expect, it } from 'vitest';
import { swBypasses } from './pwa';

describe('swBypasses', () => {
  it('接口、健康检查、给 Agent 的说明、Service Worker 和 Manifest 都直接走网络', () => {
    for (const p of ['/api/v1/pages', '/api/web/session', '/api/', '/healthz', '/agent-guide.md', '/llms.txt', '/openapi.json', '/sw.js', '/manifest.webmanifest']) {
      expect(swBypasses(p), p).toBe(true);
    }
  });
  it('页面路由和静态资源交给 Service Worker', () => {
    for (const p of ['/', '/p/pg_1', '/s/sp_1', '/assets/index-abc.js', '/favicon.svg', '/apiary', '/healthz/x']) {
      expect(swBypasses(p), p).toBe(false);
    }
  });
});
