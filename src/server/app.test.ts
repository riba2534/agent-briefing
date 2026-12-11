import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_SECURITY_POLICY, contentSecurityPolicy, RETIRE_SW_SCRIPT } from './app';
import { makeTestContext } from './test/helpers';
import { SW_TRUSTED_TYPES_POLICY } from '../web/pwa/register';

const INDEX = '<!doctype html><html><head><meta name="ab-build" content="0123456789abcdef"></head><body></body></html>';
const SW = '"use strict";(()=>{/* sw */})();';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** 造一个前端构建目录；withSw 为 false 时相当于 PWA=off 的构建（或回滚到的、没有 Service Worker 的版本）。 */
function webDist({ withSw = true, withManifest = true } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-web-dist-'));
  dirs.push(dir);
  const write = (rel: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  };
  write('index.html', INDEX);
  write('assets/index-abc123.js', 'console.log(1)');
  write('favicon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  write('icons/icon-192.png', 'png');
  write('splash/iphone-15-portrait.png', 'png');
  write('screenshots/narrow-1.png', 'png');
  // 盒子的内置库：带内容哈希的文件和清单（构建时写的）；mermaid 的清单项指向一个不存在的文件
  write('box-lib/echarts.0123456789ab.min.js', 'var echarts={};');
  write('box-lib/manifest.json', '{"echarts.min.js":"echarts.0123456789ab.min.js","mermaid.min.js":"mermaid.ba9876543210.min.js"}');
  if (withManifest) write('manifest.webmanifest', '{"name":"Agent Briefing"}');
  if (withSw) write('sw.js', SW);
  return dir;
}

const request = (dir: string, p: string) => makeTestContext({ webDistDir: dir }).app.request(p);

describe('Service Worker 脚本', () => {
  it('dist 里有 sw.js：发它，text/javascript、no-cache', async () => {
    const res = await request(webDist(), '/sw.js');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SW);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  it('dist 里没有 sw.js、或前端没构建：发自毁脚本，响应头相同', async () => {
    for (const res of [await request(webDist({ withSw: false }), '/sw.js'), await makeTestContext().app.request('/sw.js')]) {
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(RETIRE_SW_SCRIPT);
      expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(res.headers.get('cache-control')).toBe('no-cache');
    }
  });
});

describe('自毁脚本', () => {
  function run(controlled: { url: string; navigate: ReturnType<typeof vi.fn> }[]) {
    const listeners: Record<string, (event: unknown) => void> = {};
    const deleted: string[] = [];
    const self = {
      addEventListener: (type: string, l: (event: unknown) => void) => (listeners[type] = l),
      skipWaiting: vi.fn(async () => {}),
      registration: { unregister: vi.fn(async () => true) },
      clients: { matchAll: vi.fn(async () => controlled) },
    };
    const caches = {
      keys: async () => ['ab-shell-0123456789abcdef', 'ab-shell-old', 'someone-else'],
      delete: async (k: string) => deleted.push(k) > 0,
    };
    vm.runInNewContext(RETIRE_SW_SCRIPT, { self, caches });
    return { listeners, deleted, self };
  }

  it('安装即接管；激活时删 ab-shell-* 缓存、注销自己、让受控的页面重新导航；没有 fetch 处理函数', async () => {
    const page = { url: 'https://briefing.example.com/p/pg_1', navigate: vi.fn(async () => null) };
    const t = run([page]);
    expect(Object.keys(t.listeners).sort()).toEqual(['activate', 'install']);
    t.listeners.install!({});
    expect(t.self.skipWaiting).toHaveBeenCalled();
    let done: Promise<unknown> | undefined;
    t.listeners.activate!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(t.deleted).toEqual(['ab-shell-0123456789abcdef', 'ab-shell-old']);
    expect(t.self.registration.unregister).toHaveBeenCalled();
    // 只找受自己控制的窗口（matchAll 默认不含未受控的），第一次安装时不会刷新页面
    expect(t.self.clients.matchAll).toHaveBeenCalledWith({ type: 'window' });
    expect(page.navigate).toHaveBeenCalledWith(page.url);
  });

  it('某个页面导航失败不影响收尾', async () => {
    const t = run([{ url: 'https://briefing.example.com/', navigate: vi.fn(async () => Promise.reject(new TypeError('x'))) }]);
    let done: Promise<unknown> | undefined;
    t.listeners.activate!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await expect(done).resolves.toBeUndefined();
  });
});

describe('入口 HTML', () => {
  it('SPA 回退：no-cache；dist 里有 sw.js 时带 X-Briefing-Sw: 1', async () => {
    const dir = webDist();
    for (const p of ['/', '/p/pg_1', '/s/sp_1/settings', '/index.html', '/icons/missing.png']) {
      const res = await request(dir, p);
      expect(res.status, p).toBe(200);
      expect(res.headers.get('content-type'), p).toMatch(/^text\/html/);
      expect(res.headers.get('cache-control'), p).toBe('no-cache');
      expect(res.headers.get('x-briefing-sw'), p).toBe('1');
      expect(await res.text(), p).toBe(INDEX);
    }
  });

  it('dist 里没有 sw.js：不带 X-Briefing-Sw（装过 Service Worker 的设备据此注销）', async () => {
    const res = await request(webDist({ withSw: false }), '/');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.has('x-briefing-sw')).toBe(false);
  });
});

describe('静态文件', () => {
  it('Manifest：application/manifest+json、no-cache；没有时 404', async () => {
    const res = await request(webDist(), '/manifest.webmanifest');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/manifest+json');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(await res.json()).toEqual({ name: 'Agent Briefing' });
    expect((await request(webDist({ withManifest: false }), '/manifest.webmanifest')).status).toBe(404);
  });

  it('public 里不带哈希的文件（favicon、图标、启动图、截图）缓存一天', async () => {
    const dir = webDist();
    const svg = await request(dir, '/favicon.svg');
    expect(svg.status).toBe(200);
    expect(svg.headers.get('content-type')).toMatch(/^image\/svg\+xml/);
    expect(svg.headers.get('cache-control')).toBe('public, max-age=86400');
    for (const p of ['/icons/icon-192.png', '/splash/iphone-15-portrait.png', '/screenshots/narrow-1.png']) {
      const png = await request(dir, p);
      expect(png.status, p).toBe(200);
      expect(png.headers.get('content-type'), p).toBe('image/png');
      expect(png.headers.get('cache-control'), p).toBe('public, max-age=86400');
    }
  });

  it('盒子的内置库 /box-lib/：带哈希的文件缓存一年，固定地址返回同样的内容、缓存一天；CORP 是 cross-origin（盒子是不透明源）；找不到时 404，不回退成入口 HTML', async () => {
    const dir = webDist();
    const hashed = await request(dir, '/box-lib/echarts.0123456789ab.min.js');
    expect(hashed.status).toBe(200);
    expect(hashed.headers.get('content-type')).toMatch(/^text\/javascript/);
    expect(hashed.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(hashed.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(await hashed.text()).toBe('var echarts={};');
    const fixed = await request(dir, '/box-lib/echarts.min.js');
    expect(fixed.status).toBe(200);
    expect(fixed.headers.get('content-type')).toMatch(/^text\/javascript/);
    expect(fixed.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(fixed.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(await fixed.text()).toBe('var echarts={};');
    for (const p of ['/box-lib/mermaid.min.js', '/box-lib/mermaid.ba9876543210.min.js', '/box-lib/other.js']) {
      const missing = await request(dir, p);
      expect(missing.status, p).toBe(404);
      expect(missing.headers.get('content-type'), p).not.toMatch(/text\/html/);
      expect(missing.headers.get('cache-control'), p).toBe('no-store');
    }
    // 更早的构建（没有清单、文件名不带哈希）：固定地址照旧，缓存一天
    const old = webDist();
    fs.rmSync(path.join(old, 'box-lib'), { recursive: true });
    fs.mkdirSync(path.join(old, 'box-lib'));
    fs.writeFileSync(path.join(old, 'box-lib/echarts.min.js'), 'var old={};');
    const legacy = await request(old, '/box-lib/echarts.min.js');
    expect(legacy.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(await legacy.text()).toBe('var old={};');
    // 别的静态文件照旧是 same-origin
    expect((await request(dir, '/favicon.svg')).headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect((await request(dir, '/assets/index-abc123.js')).headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('带哈希的资源长期缓存；找不到时 404，不回退成入口 HTML', async () => {
    const dir = webDist();
    const found = await request(dir, '/assets/index-abc123.js');
    expect(found.status).toBe(200);
    expect(found.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const missing = await request(dir, '/assets/index-old999.js');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).not.toMatch(/text\/html/);
    expect(missing.headers.get('cache-control')).toBe('no-store');
    expect(await missing.text()).not.toContain('<html');
  });
});

describe('CSP 与接口缓存', () => {
  it('完整的 CSP：同源的 worker 和 manifest；框架只许同源的盒子；Trusted Types 只允许注册 Service Worker 用的 ab-sw 策略', () => {
    expect(CONTENT_SECURITY_POLICY).toBe(
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "frame-src 'self'",
        "worker-src 'self'",
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "require-trusted-types-for 'script'",
        'trusted-types ab-sw',
      ].join('; '),
    );
    // 策略名和页面里建的一致；不允许重复建、没有 default 策略、没有内联和外部来源
    expect(CONTENT_SECURITY_POLICY.split('; ')).toContain(`trusted-types ${SW_TRUSTED_TYPES_POLICY}`);
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/allow-duplicates|trusted-types[^;]*default|unsafe-|https?:|\*/);
    // 设了 BOX_ORIGIN 时只放开那一个源，而且只在 frame-src 里
    const withBox = contentSecurityPolicy({ boxOrigin: 'https://box.example.net' });
    expect(withBox).toBe(CONTENT_SECURITY_POLICY.replace("frame-src 'self'", 'frame-src https://box.example.net'));
    expect(withBox.replace('frame-src https://box.example.net', '')).not.toMatch(/allow-duplicates|trusted-types[^;]*default|unsafe-|https?:|\*/);
  });

  it('页面、sw.js 都带 CSP；/api/ 照旧 no-store', async () => {
    const dir = webDist();
    for (const p of ['/', '/sw.js', '/favicon.svg']) {
      expect((await request(dir, p)).headers.get('content-security-policy'), p).toBe(CONTENT_SECURITY_POLICY);
    }
    const api = await request(dir, '/api/web/session');
    expect(api.headers.get('cache-control')).toBe('no-store');
  });
});
