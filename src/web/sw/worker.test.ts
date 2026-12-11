import { describe, expect, it, vi } from 'vitest';
import { createShellWorker, type ShellCacheStorage, type WorkerDeps } from './worker';

const ORIGIN = 'https://briefing.example.com';
const BUILD = 'b2b2b2b2b2b2b2b2';
const PRECACHE = ['/', '/assets/index-abc.js', '/assets/index-abc.css', '/favicon.svg'];

const html = (build: string | null, marker = true) =>
  new Response(`<!doctype html><html><head>${build ? `<meta name="ab-build" content="${build}">` : ''}</head></html>`, {
    headers: { 'content-type': 'text/html; charset=UTF-8', ...(marker ? { 'x-briefing-sw': '1' } : {}) },
  });
const js = (body = 'console.log(1)') => new Response(body, { headers: { 'content-type': 'text/javascript' } });

const keyOf = (r: RequestInfo | URL) => (typeof r === 'string' ? r : r instanceof URL ? r.href : r.url);

/** 内存里的 Cache Storage。 */
class FakeCaches implements ShellCacheStorage {
  stores = new Map<string, Map<string, Response>>();
  async open(name: string) {
    let store = this.stores.get(name);
    if (!store) this.stores.set(name, (store = new Map()));
    const s = store;
    return {
      put: async (req: RequestInfo | URL, res: Response) => {
        s.set(keyOf(req), res);
      },
    };
  }
  async match(req: RequestInfo | URL, { cacheName }: { cacheName: string }) {
    return this.stores.get(cacheName)?.get(keyOf(req))?.clone();
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async has(name: string) {
    return this.stores.has(name);
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
  seed(name: string, entries: Record<string, Response>) {
    this.stores.set(name, new Map(Object.entries(entries).map(([p, r]) => [`${ORIGIN}${p}`, r])));
  }
  paths(name: string) {
    return [...(this.stores.get(name)?.keys() ?? [])].map((u) => u.slice(ORIGIN.length)).sort();
  }
}

type Responder = (url: string, init?: RequestInit) => Response | Promise<Response>;

function setup(responder: Responder = () => js()) {
  const caches = new FakeCaches();
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => responder(keyOf(input), init));
  const deps = {
    build: BUILD,
    precache: PRECACHE,
    origin: ORIGIN,
    caches,
    fetch,
    skipWaiting: vi.fn(async () => {}),
    claim: vi.fn(async () => {}),
    enableNavigationPreload: vi.fn(async () => {}),
    unregister: vi.fn(async () => true),
  } satisfies WorkerDeps;
  const worker = createShellWorker(deps);
  const pending: Promise<unknown>[] = [];
  const waitUntil = (p: Promise<unknown>) => void pending.push(p);
  const settle = () => Promise.all(pending);
  return { caches, fetch, deps, worker, waitUntil, settle };
}

const CACHE = `ab-shell-${BUILD}`;

/** 导航请求：顶层页面（destination 为 document），或者 iframe 里的（盒子）。 */
function nav(path: string, destination: RequestDestination = 'document'): Request {
  const req = new Request(`${ORIGIN}${path}`);
  // Request 构造函数不允许 mode: 'navigate'、也不能设 destination，测试里直接盖掉
  Object.defineProperty(req, 'mode', { value: 'navigate' });
  Object.defineProperty(req, 'destination', { value: destination });
  return req;
}
const get = (path: string, origin = ORIGIN) => new Request(`${origin}${path}`);

describe('install', () => {
  it('入口 HTML 的构建号和自己一致：绕过 HTTP 缓存取入口，预缓存清单里的全部文件', async () => {
    const t = setup((url) => (url === `${ORIGIN}/` ? html(BUILD) : js(url)));
    await t.worker.install();
    expect(t.fetch.mock.calls[0]).toEqual([`${ORIGIN}/`, { cache: 'reload' }]);
    expect(t.caches.paths(CACHE)).toEqual([...PRECACHE].sort());
    expect(await (await t.caches.match(`${ORIGIN}/assets/index-abc.js`, { cacheName: CACHE }))!.text()).toBe(`${ORIGIN}/assets/index-abc.js`);
    expect(t.deps.skipWaiting).not.toHaveBeenCalled();
  });

  it('服务器上已经是别的构建（或没有构建号）：安装失败，不留缓存', async () => {
    for (const served of ['a1a1a1a1a1a1a1a1', null]) {
      const t = setup((url) => (url === `${ORIGIN}/` ? html(served) : js()));
      await expect(t.worker.install()).rejects.toThrow(/不是/);
      expect(t.caches.stores.size).toBe(0);
    }
  });

  it('核对入口之后服务器换回了旧版本（找不到的资源回退成 200 的入口 HTML）：安装失败，不留缓存', async () => {
    const t = setup((url) => (url === `${ORIGIN}/` ? html(BUILD) : url.endsWith('.css') ? html(null, false) : js()));
    await expect(t.worker.install()).rejects.toThrow(/HTML/);
    expect(t.caches.stores.size).toBe(0);
  });

  it('入口或任何一个预缓存文件取不到：安装失败', async () => {
    const t = setup((url) => (url === `${ORIGIN}/` ? html(BUILD) : url.endsWith('.css') ? new Response('', { status: 404 }) : js()));
    await expect(t.worker.install()).rejects.toThrow(/404/);
    expect(t.caches.stores.size).toBe(0);
    const t2 = setup(() => new Response('', { status: 503 }));
    await expect(t2.worker.install()).rejects.toThrow(/503/);
  });
});

describe('activate', () => {
  it('只删其他构建的 ab-shell-* 缓存，开启 Navigation Preload，接管页面', async () => {
    const t = setup();
    t.caches.seed('ab-shell-old', {});
    t.caches.seed(CACHE, {});
    t.caches.seed('someone-else', {});
    await t.worker.activate();
    expect((await t.caches.keys()).sort()).toEqual([CACHE, 'someone-else']);
    expect(t.deps.enableNavigationPreload).toHaveBeenCalled();
    expect(t.deps.claim).toHaveBeenCalled();
  });

  it('不支持 Navigation Preload 或开启失败时照样接管', async () => {
    const t = setup();
    t.deps.enableNavigationPreload.mockRejectedValueOnce(new Error('nope'));
    await t.worker.activate();
    expect(t.deps.claim).toHaveBeenCalled();
    const bare = createShellWorker({ ...t.deps, enableNavigationPreload: undefined });
    await bare.activate();
    expect(t.deps.claim).toHaveBeenCalledTimes(2);
  });
});

describe('route：不接管的请求', () => {
  it('非 GET、跨域、旁路路径（接口、健康检查、给 Agent 的说明、sw.js、Manifest）直接走网络', () => {
    const t = setup();
    const post = new Request(`${ORIGIN}/assets/index-abc.js`, { method: 'POST', body: 'x' });
    expect(t.worker.route(post, undefined, t.waitUntil)).toBeNull();
    expect(t.worker.route(get('/assets/x.js', 'https://cdn.example.com'), undefined, t.waitUntil)).toBeNull();
    for (const p of ['/api/web/session', '/api/v1/pages', '/healthz', '/agent-guide.md', '/llms.txt', '/openapi.json', '/sw.js', '/manifest.webmanifest']) {
      expect(t.worker.route(get(p), undefined, t.waitUntil), p).toBeNull();
      expect(t.worker.route(nav(p), undefined, t.waitUntil), `导航 ${p}`).toBeNull();
    }
  });

  it('旁路的导航开了 Navigation Preload：用预加载的响应（没有就请求网络），不读写缓存；非导航的旁路请求照旧不接管', async () => {
    const t = setup(() => new Response('guide from network', { headers: { 'content-type': 'text/markdown' } }));
    t.caches.seed(CACHE, { '/': html(BUILD) });
    const preloaded = new Response('guide from preload', { headers: { 'content-type': 'text/markdown' } });
    const res = await t.worker.route(nav('/agent-guide.md'), Promise.resolve(preloaded), t.waitUntil)!;
    expect(await res.text()).toBe('guide from preload');
    expect(t.fetch).not.toHaveBeenCalled();
    const res2 = await t.worker.route(nav('/api/web/session'), Promise.resolve(undefined), t.waitUntil)!;
    expect(await res2.text()).toBe('guide from network');
    expect(t.fetch).toHaveBeenCalledTimes(1);
    await t.settle();
    expect(t.caches.paths(CACHE)).toEqual(['/']);
    expect(t.worker.route(get('/agent-guide.md'), Promise.resolve(undefined), t.waitUntil)).toBeNull();
  });

  it('页面自己取 /（探测服务器版本）和不在清单里的 public 文件不经过缓存', () => {
    const t = setup();
    expect(t.worker.route(get('/'), undefined, t.waitUntil)).toBeNull();
    expect(t.worker.route(get('/icons/icon-192.png'), undefined, t.waitUntil)).toBeNull();
    expect(t.fetch).not.toHaveBeenCalled();
  });
});

describe('route：页面导航', () => {
  it('在线：网络优先，返回服务器的响应，不读也不写缓存', async () => {
    const t = setup(() => html('c3c3c3c3c3c3c3c3'));
    t.caches.seed(CACHE, { '/': html(BUILD) });
    const res = await t.worker.route(nav('/p/pg_1'), undefined, t.waitUntil)!;
    expect(await res.text()).toContain('c3c3c3c3c3c3c3c3');
    await t.settle();
    expect(t.deps.unregister).not.toHaveBeenCalled();
    expect(t.caches.paths(CACHE)).toEqual(['/']);
  });

  it('有 Navigation Preload 的响应时直接用它，不再发一次请求', async () => {
    const t = setup();
    const res = await t.worker.route(nav('/'), Promise.resolve(html('c3c3c3c3c3c3c3c3')), t.waitUntil)!;
    expect(await res.text()).toContain('c3c3c3c3c3c3c3c3');
    expect(t.fetch).not.toHaveBeenCalled();
    // preloadResponse 是 undefined（这次导航没有预加载）时照常请求
    await t.worker.route(nav('/'), Promise.resolve(undefined), t.waitUntil);
    expect(t.fetch).toHaveBeenCalledTimes(1);
  });

  it('断网：返回缓存的外壳（任何路径都用入口 HTML）', async () => {
    const t = setup(() => {
      throw new TypeError('Failed to fetch');
    });
    t.caches.seed(CACHE, { '/': html(BUILD) });
    const res = await t.worker.route(nav('/s/sp_1'), undefined, t.waitUntil)!;
    expect(await res.text()).toContain(BUILD);
    // 预加载的请求失败也一样
    const res2 = await t.worker.route(nav('/'), Promise.reject(new TypeError('offline')), t.waitUntil)!;
    expect(await res2.text()).toContain(BUILD);
  });

  it('断网又没有缓存：返回网络错误，不再重试', async () => {
    const t = setup(() => {
      throw new TypeError('Failed to fetch');
    });
    const res = await t.worker.route(nav('/'), undefined, t.waitUntil)!;
    expect(res.type).toBe('error');
    expect(t.fetch).toHaveBeenCalledTimes(1);
  });

  it('502/503/504（部署、重启中）返回缓存的外壳；其他错误码照常返回', async () => {
    for (const status of [502, 503, 504]) {
      const t = setup(() => new Response('bad gateway', { status }));
      t.caches.seed(CACHE, { '/': html(BUILD) });
      const res = await t.worker.route(nav('/'), undefined, t.waitUntil)!;
      expect(res.status, String(status)).toBe(200);
      expect(await res.text()).toContain(BUILD);
    }
    const t = setup(() => new Response('boom', { status: 500 }));
    t.caches.seed(CACHE, { '/': html(BUILD) });
    expect((await t.worker.route(nav('/'), undefined, t.waitUntil)!).status).toBe(500);
    // 没有缓存时把 503 原样交给浏览器
    const t2 = setup(() => new Response('', { status: 503 }));
    expect((await t2.worker.route(nav('/'), undefined, t2.waitUntil)!).status).toBe(503);
  });

  it('回滚：200 的 HTML 没有 X-Briefing-Sw → 照常返回这个页面，同时删掉全部 ab-shell-* 缓存并注销自己', async () => {
    const t = setup((url) => (url.includes('/assets/') ? js() : html(null, false)));
    t.caches.seed(CACHE, { '/': html(BUILD), '/assets/index-abc.js': js() });
    t.caches.seed('ab-shell-older', {});
    t.caches.seed('someone-else', {});
    const res = await t.worker.route(nav('/'), undefined, t.waitUntil)!;
    expect(res.headers.get('x-briefing-sw')).toBeNull();
    expect(await res.text()).not.toContain('ab-build');
    await t.settle();
    expect(await t.caches.keys()).toEqual(['someone-else']);
    expect(t.deps.unregister).toHaveBeenCalledTimes(1);
    // 之后旧版本页面取自己的资源：直接走网络，不再建缓存
    await t.worker.route(get('/assets/old-xyz.js'), undefined, t.waitUntil);
    await t.settle();
    expect(await t.caches.keys()).toEqual(['someone-else']);
    // 再断网也不会拿出外壳
    t.fetch.mockImplementation(async () => {
      throw new TypeError('offline');
    });
    expect((await t.worker.route(nav('/'), undefined, t.waitUntil)!).type).toBe('error');
  });

  it('iframe 里的导航（盒子把自己跳到别的同源地址）不接管：不用缓存的外壳、不做回滚检测、不注销', async () => {
    // 盒子里的脚本把自己跳到 /%61pi/box/…：服务端（旧版本）解码后返回一份没有 X-Briefing-Sw 的 HTML
    const t = setup(() => html(null, false));
    t.caches.seed(CACHE, { '/': html(BUILD) });
    for (const path of ['/%61pi/box/pg_x.1.2.SIG/b1', '/', '/p/pg_1']) {
      for (const dest of ['iframe', 'frame', 'object', 'embed'] as RequestDestination[]) {
        expect(t.worker.route(nav(path, dest), undefined, t.waitUntil), `${dest} ${path}`).toBeNull();
      }
    }
    // 开了 Navigation Preload 时用掉预加载的响应，照样不检查、不注销
    const res = await t.worker.route(nav('/%61pi/box/pg_x.1.2.SIG/b1', 'iframe'), Promise.resolve(html(null, false)), t.waitUntil)!;
    expect(res.headers.get('x-briefing-sw')).toBeNull();
    await t.settle();
    expect(t.deps.unregister).not.toHaveBeenCalled();
    expect(await t.caches.keys()).toEqual([CACHE]);
  });

  it('顶层导航到编码过的 /api/ 路径（/%61pi/…）按接口旁路，不做回滚检测', async () => {
    const t = setup(() => html(null, false));
    t.caches.seed(CACHE, { '/': html(BUILD) });
    expect(t.worker.route(nav('/%61pi/box/pg_x.1.2.SIG/b1'), undefined, t.waitUntil)).toBeNull();
    expect(t.worker.route(nav('/%E0%A4%A/x'), undefined, t.waitUntil)).toBeNull();
    await t.settle();
    expect(t.deps.unregister).not.toHaveBeenCalled();
  });

  it('不是 HTML、或不是 200 的响应没有标记都不算回滚', async () => {
    const responses = [
      new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }),
      new Response('nope', { status: 404, headers: { 'content-type': 'text/html' } }),
    ];
    for (const r of responses) {
      const t = setup(() => r);
      await t.worker.route(nav('/assets/x.svg'), undefined, t.waitUntil);
      await t.settle();
      expect(t.deps.unregister).not.toHaveBeenCalled();
    }
  });
});

describe('route：静态资源', () => {
  it('缓存优先：命中时不发请求', async () => {
    const t = setup();
    t.caches.seed(CACHE, { '/assets/index-abc.js': js('cached'), '/favicon.svg': new Response('<svg/>') });
    expect(await (await t.worker.route(get('/assets/index-abc.js'), undefined, t.waitUntil)!).text()).toBe('cached');
    expect(await (await t.worker.route(get('/favicon.svg'), undefined, t.waitUntil)!).text()).toBe('<svg/>');
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it('没命中走网络；/assets/ 下 200 的非 HTML 响应写入当前缓存', async () => {
    const t = setup(() => js('fresh'));
    t.caches.seed(CACHE, {});
    const res = await t.worker.route(get('/assets/lazy-def.js'), undefined, t.waitUntil)!;
    expect(await res.text()).toBe('fresh');
    await t.settle();
    expect(t.caches.paths(CACHE)).toEqual(['/assets/lazy-def.js']);
  });

  it('当前缓存已经被清掉（回滚后 Service Worker 被回收再启动）：照常返回，不把资源写进重新建出来的缓存', async () => {
    const t = setup(() => js('rolled-back'));
    const res = await t.worker.route(get('/assets/old-xyz.js'), undefined, t.waitUntil)!;
    expect(await res.text()).toBe('rolled-back');
    await t.settle();
    expect(await t.caches.keys()).toEqual([]);
  });

  it('404、HTML（旧服务端把找不到的文件回退成入口页）不写缓存', async () => {
    for (const r of [new Response('', { status: 404 }), html(null, false)]) {
      const t = setup(() => r);
      t.caches.seed(CACHE, {});
      await t.worker.route(get('/assets/missing.js'), undefined, t.waitUntil);
      await t.settle();
      expect(t.caches.stores.get(CACHE)?.size ?? 0).toBe(0);
    }
  });

  it('缓存出意外异常时退回直接请求网络', async () => {
    const t = setup(() => js('network'));
    t.caches.match = async () => {
      throw new Error('storage gone');
    };
    expect(await (await t.worker.route(get('/assets/index-abc.js'), undefined, t.waitUntil)!).text()).toBe('network');
    t.fetch.mockImplementationOnce(async () => {
      throw new TypeError('offline');
    });
    // 导航：网络失败后读缓存又出错，最后再直接请求一次
    expect(await (await t.worker.route(nav('/'), undefined, t.waitUntil)!).text()).toBe('network');
  });
});

describe('message', () => {
  it('ab:get-build 通过端口回复构建号；ab:skip-waiting 让自己立即接管；其他消息忽略', async () => {
    const t = setup();
    const port = { postMessage: vi.fn() };
    await t.worker.message({ type: 'ab:get-build' }, port);
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'ab:build', build: BUILD });
    await t.worker.message({ type: 'ab:skip-waiting' });
    expect(t.deps.skipWaiting).toHaveBeenCalledTimes(1);
    await t.worker.message({ type: 'something-else' }, port);
    await t.worker.message(null, port);
    await t.worker.message({ type: 'ab:get-build' });
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(t.deps.skipWaiting).toHaveBeenCalledTimes(1);
  });
});
