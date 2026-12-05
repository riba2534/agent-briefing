import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SwRequest } from '../../shared/pwa';
import {
  allowOnlySwUrl,
  askBuild,
  checkForUpdate,
  dismissUpdatePrompt,
  isUpdatePromptVisible,
  PRELOAD_RELOAD_GAP_MS,
  readPageBuild,
  registerWorker,
  resetUpdatePromptForTest,
  settleWaiting,
  shouldReloadAfterPreloadError,
  showUpdatePrompt,
  subscribeUpdatePrompt,
  SW_TRUSTED_TYPES_POLICY,
  swScriptUrl,
  type RegistrationLike,
  type ScriptUrlPolicyFactory,
  type UpdateDeps,
} from './register';
import { UpdatePrompt } from './UpdatePrompt';

afterEach(() => resetUpdatePromptForTest());

const PAGE = 'a1a1a1a1a1a1a1a1';
const NEXT = 'b2b2b2b2b2b2b2b2';

/** 假的 ServiceWorker：记下收到的消息，问构建号时通过端口回复。 */
class FakeWorker extends EventTarget {
  messages: SwRequest[] = [];
  constructor(
    public build: string | null,
    public state = 'installed',
  ) {
    super();
  }
  postMessage(message: SwRequest, transfer: Transferable[]) {
    this.messages.push(message);
    if (message.type === 'ab:get-build' && this.build !== null) (transfer[0] as MessagePort).postMessage({ type: 'ab:build', build: this.build });
  }
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

function registration(over: Partial<RegistrationLike> = {}) {
  return {
    installing: null,
    waiting: null,
    update: vi.fn(async () => undefined),
    unregister: vi.fn(async () => true),
    ...over,
  } satisfies RegistrationLike;
}

function deps(over: Partial<UpdateDeps> = {}) {
  return {
    pageBuild: PAGE,
    askBuild: async (w) => (w as FakeWorker).build,
    fetchEntry: vi.fn(async () => new Response('<html>', { headers: { 'content-type': 'text/html', 'x-briefing-sw': '1' } })),
    online: () => true,
    clearCaches: vi.fn(async () => {}),
    prompt: vi.fn(),
    ...over,
  } satisfies UpdateDeps;
}

describe('等待中的新版本', () => {
  it('和页面是同一次构建：静默让它接管，不提示', async () => {
    const waiting = new FakeWorker(PAGE);
    const d = deps();
    expect(await settleWaiting(registration({ waiting }), d)).toBe('activated');
    expect(waiting.messages).toEqual([{ type: 'ab:skip-waiting' }]);
    expect(d.prompt).not.toHaveBeenCalled();
  });

  it('和页面不是同一次构建：提示「有新版本」，不让它接管', async () => {
    const waiting = new FakeWorker(NEXT);
    const d = deps();
    expect(await settleWaiting(registration({ waiting }), d)).toBe('prompted');
    expect(d.prompt).toHaveBeenCalledWith(NEXT);
    expect(waiting.messages).toEqual([]);
  });

  it('问不出构建号时按不同版本处理（提示刷新，不贸然接管）', async () => {
    const waiting = new FakeWorker(null);
    const d = deps();
    expect(await settleWaiting(registration({ waiting }), d)).toBe('prompted');
    expect(waiting.messages).toEqual([]);
  });

  it('有正在安装的：等它装完再判断', async () => {
    const installing = new FakeWorker(PAGE, 'installing');
    const reg = { ...registration(), installing: installing as FakeWorker | null, waiting: null as FakeWorker | null };
    const d = deps();
    const result = settleWaiting(reg, d);
    await Promise.resolve();
    expect(installing.messages).toEqual([]);
    reg.waiting = installing;
    installing.become('installed');
    expect(await result).toBe('activated');
    expect(installing.messages).toEqual([{ type: 'ab:skip-waiting' }]);
  });

  it('装失败了、或第一次安装直接激活（没有等待中的）：什么都不做', async () => {
    const installing = new FakeWorker(NEXT, 'installing');
    const d = deps();
    const result = settleWaiting(registration({ installing }), d);
    installing.become('redundant');
    expect(await result).toBe('none');
    expect(await settleWaiting(registration(), d)).toBe('none');
    expect(d.prompt).not.toHaveBeenCalled();
  });
});

describe('检查更新与回滚探测', () => {
  const rollbackPage = () => new Response('<html>', { headers: { 'content-type': 'text/html' } });

  it('update() 成功：看等待中的新版本', async () => {
    const reg = registration({ waiting: new FakeWorker(NEXT) });
    const d = deps();
    expect(await checkForUpdate(reg, d)).toBe('prompted');
    expect(reg.update).toHaveBeenCalled();
    expect(d.fetchEntry).not.toHaveBeenCalled();
  });

  it('update() 失败、在线、入口 HTML 没有 X-Briefing-Sw：注销、删缓存、提示刷新', async () => {
    const reg = registration({ update: vi.fn(async () => Promise.reject(new TypeError('bad MIME type'))) });
    const d = deps({ fetchEntry: vi.fn(async () => rollbackPage()) });
    expect(await checkForUpdate(reg, d)).toBe('rolled-back');
    expect(reg.unregister).toHaveBeenCalled();
    expect(d.clearCaches).toHaveBeenCalled();
    expect(d.prompt).toHaveBeenCalledWith('rollback');
  });

  it('update() 失败但服务器还带 Service Worker、或暂时不可用、或取不到：不注销', async () => {
    const fails = vi.fn(async () => Promise.reject(new TypeError('x')));
    for (const fetchEntry of [
      async () => new Response('<html>', { headers: { 'content-type': 'text/html', 'x-briefing-sw': '1' } }),
      async () => new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/html' } }),
      async () => Promise.reject(new TypeError('Failed to fetch')),
    ]) {
      const reg = registration({ update: fails });
      const d = deps({ fetchEntry: vi.fn(fetchEntry) });
      expect(await checkForUpdate(reg, d)).toBe('failed');
      expect(reg.unregister).not.toHaveBeenCalled();
      expect(d.prompt).not.toHaveBeenCalled();
    }
  });

  it('离线时 update() 失败：不探测', async () => {
    const reg = registration({ update: vi.fn(async () => Promise.reject(new TypeError('offline'))) });
    const d = deps({ online: () => false });
    expect(await checkForUpdate(reg, d)).toBe('failed');
    expect(d.fetchEntry).not.toHaveBeenCalled();
  });
});

describe('问构建号', () => {
  it('通过 MessageChannel 拿到回复', async () => {
    const w = new FakeWorker(NEXT);
    expect(await askBuild(w)).toBe(NEXT);
    expect(w.messages).toEqual([{ type: 'ab:get-build' }]);
  });

  it('没有回复时超时返回 null', async () => {
    expect(await askBuild(new FakeWorker(null), 20)).toBeNull();
  });
});

describe('Trusted Types：注册 Service Worker 用的地址', () => {
  /** 假的 window.trustedTypes：按 CSP 只允许建一次 ab-sw 策略，生成的 TrustedScriptURL 用对象表示。 */
  function factory({ allowed = [SW_TRUSTED_TYPES_POLICY] } = {}) {
    const created: string[] = [];
    const tt: ScriptUrlPolicyFactory = {
      createPolicy(name, rules) {
        if (!allowed.includes(name) || created.includes(name)) throw new TypeError(`Policy ${name} disallowed`);
        created.push(name);
        return { createScriptURL: (input) => ({ trusted: rules.createScriptURL(input) }) };
      },
    };
    return { tt, created };
  }

  it('策略只放行 /sw.js，其他地址一律拒绝', () => {
    expect(allowOnlySwUrl('/sw.js')).toBe('/sw.js');
    for (const url of ['/sw.js?x=1', '/evil.js', 'https://cdn.example.com/sw.js', '//sw.js', '/assets/sw.js', '']) {
      expect(() => allowOnlySwUrl(url), url).toThrow(TypeError);
    }
  });

  it('支持 Trusted Types 时用 ab-sw 策略生成地址；不支持时直接用字符串', () => {
    const { tt, created } = factory();
    expect(swScriptUrl(tt)).toEqual({ trusted: '/sw.js' });
    expect(created).toEqual(['ab-sw']);
    expect(swScriptUrl(undefined)).toBe('/sw.js');
  });

  it('建策略失败（CSP 不允许、已经建过）：不注册、不抛错，照样取已有的注册来检查更新', async () => {
    const existing = { id: 'existing' };
    const denied = factory({ allowed: [] }).tt;
    const alreadyCreated = factory().tt;
    swScriptUrl(alreadyCreated);
    for (const tt of [denied, alreadyCreated]) {
      const container = { register: vi.fn(async () => ({ id: 'new' })), getRegistration: vi.fn(async () => existing) };
      expect(swScriptUrl(tt)).toBeNull();
      await expect(registerWorker(container, tt)).resolves.toBe(existing);
      expect(container.register).not.toHaveBeenCalled();
    }
  });

  it('注册时传可信地址和 updateViaCache: none；注册失败时退回已有的注册', async () => {
    const container = { register: vi.fn(async () => ({ id: 'new' })), getRegistration: vi.fn(async () => undefined) };
    await expect(registerWorker(container, factory().tt)).resolves.toEqual({ id: 'new' });
    expect(container.register).toHaveBeenCalledWith({ trusted: '/sw.js' }, { updateViaCache: 'none' });
    const failing = {
      register: vi.fn(async () => Promise.reject(new TypeError('bad MIME type'))),
      getRegistration: vi.fn(async () => ({ id: 'existing' })),
    };
    await expect(registerWorker(failing, undefined)).resolves.toEqual({ id: 'existing' });
    const none = { register: failing.register, getRegistration: vi.fn(async () => Promise.reject(new Error('x'))) };
    await expect(registerWorker(none, undefined)).resolves.toBeUndefined();
  });
});

describe('页面的构建号', () => {
  it('从 <meta name="ab-build"> 读；没有（PWA=off 的构建）返回 null', () => {
    const doc = (content: string | null) => ({
      querySelector: (sel: string) => (sel === 'meta[name="ab-build"]' && content !== null ? { content } : null),
    });
    expect(readPageBuild(doc(PAGE) as unknown as Document)).toBe(PAGE);
    expect(readPageBuild(doc(null) as unknown as Document)).toBeNull();
    expect(readPageBuild(doc('') as unknown as Document)).toBeNull();
  });
});

describe('懒加载失败后重新加载', () => {
  it('30 秒内最多一次', () => {
    const now = 1_000_000;
    expect(shouldReloadAfterPreloadError(now, null)).toBe(true);
    expect(shouldReloadAfterPreloadError(now, now - 1000)).toBe(false);
    expect(shouldReloadAfterPreloadError(now, now - PRELOAD_RELOAD_GAP_MS)).toBe(true);
    // 系统时间被往回调过：不因此卡住
    expect(shouldReloadAfterPreloadError(now, now + 5000)).toBe(true);
  });
});

describe('「有新版本」提示', () => {
  it('显示、关掉；关掉的那一次不再提示，更新的版本照常提示', () => {
    const fn = vi.fn();
    subscribeUpdatePrompt(fn);
    showUpdatePrompt(NEXT);
    expect(isUpdatePromptVisible()).toBe(true);
    showUpdatePrompt(NEXT);
    expect(fn).toHaveBeenCalledTimes(1);
    dismissUpdatePrompt();
    expect(isUpdatePromptVisible()).toBe(false);
    showUpdatePrompt(NEXT);
    expect(isUpdatePromptVisible()).toBe(false);
    showUpdatePrompt('rollback');
    expect(isUpdatePromptVisible()).toBe(true);
  });

  it('没有新版本时不渲染；有时是「有新版本」+「刷新」+ 关闭', () => {
    expect(renderToStaticMarkup(<UpdatePrompt />)).toBe('');
    showUpdatePrompt(NEXT);
    const html = renderToStaticMarkup(<UpdatePrompt />);
    expect(html).toContain('class="update-prompt" role="status"');
    expect(html).toContain('有新版本');
    expect(html).toMatch(/<button type="button" class="btn sm primary">刷新<\/button>/);
    expect(html).toContain('aria-label="关闭提示"');
  });
});
