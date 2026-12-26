/**
 * 桥接脚本：取出真实文档里的每一段脚本，在 node:vm 的假浏览器里按加载顺序执行，看它发了什么消息、什么时候调模板的函数。
 * 发出来的每一条都再过一遍页面那边的 readBridgeRequest。
 */
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { allowTarget, BRIDGE_TARGET_KINDS, BRIDGE_TYPE, DASHBOARD_VIEWS, readBridgeRequest, type BridgeRequest, type BridgeTarget } from '../../shared/dashboard/bridge';
import { bjRelative } from '../../shared/dashboard/time';
import { normalizeSnapshot } from '../../shared/dashboard/validate';
import type { DashboardPageRef } from '../../shared/dashboard/web';
import { dashboardDocument } from './dashboard-document';
import { rawElements } from './test-html';

const NOW = '2026-01-15T10:00:00.000Z';
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

type Listener = (e: any) => void;

class Target {
  private listeners: { type: string; fn: Listener; once: boolean }[] = [];
  readonly addEventListener = (type: string, fn: Listener, opts?: { once?: boolean }) => {
    this.listeners.push({ type, fn, once: opts?.once === true });
  };
  dispatch(type: string, event: object = {}): void {
    const due = this.listeners.filter((l) => l.type === type);
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.once));
    for (const l of due) l.fn(event);
  }
}

/** 一个元素：标签、属性、父元素；closest 只认桥接脚本用到的几种选择器。 */
class El {
  constructor(
    readonly tag: string,
    readonly attrs: Record<string, string> = {},
    readonly parent: El | null = null,
  ) {}
  getAttribute = (name: string) => this.attrs[name] ?? null;
  closest(selector: string): El | null {
    const hit = selector.split(',').some((s) => {
      const m = /^([a-z]*)(?:\[([a-z-]+)(?:\^="([^"]*)")?\])?$/.exec(s)!;
      if (m[1] && m[1] !== this.tag) return false;
      if (!m[2]) return true;
      const value = this.attrs[m[2]];
      return value !== undefined && value.startsWith(m[3] ?? '');
    });
    return hit ? this : (this.parent?.closest(selector) ?? null);
  }
}

/** 打开一份模板。返回之后文档已经加载完（load 触发过），页面还没有发数据。 */
async function open(t: { html?: string; js?: string }) {
  const sent: BridgeRequest[] = [];
  const heights: unknown[] = [];
  const host = {
    postMessage(m: { type: string }, target: string) {
      expect(target).toBe('*');
      if (m.type !== BRIDGE_TYPE) return void heights.push(m);
      const request = readBridgeRequest(m);
      expect(request, JSON.stringify(m)).not.toBeNull();
      sent.push(request!);
    },
  };
  const win = new Target();
  const doc = new Target();
  const run = (code: string) => {
    try {
      vm.runInContext(code, context);
    } catch (error) {
      // 浏览器对脚本里没接住的错误（含语法错）都在 window 上触发 error
      win.dispatch('error', { message: 'Uncaught', error });
    }
  };
  const document = {
    readyState: 'loading',
    addEventListener: doc.addEventListener,
    createElement: () => ({ textContent: '' }),
    head: { appendChild: (el: { textContent: string }) => run(el.textContent) },
    documentElement: { getBoundingClientRect: () => ({ height: 300 }) },
    body: { scrollHeight: 320 },
  };
  const context = vm.createContext({ parent: host, document, addEventListener: win.addEventListener, setTimeout, log: [] });
  vm.runInContext('var window = globalThis', context);

  for (const part of rawElements(dashboardDocument({ html: '', css: '', js: '', ...t }))) if (part.tag === 'script') run(part.text);
  document.readyState = 'interactive';
  doc.dispatch('readystatechange');
  doc.dispatch('DOMContentLoaded');
  document.readyState = 'complete';
  doc.dispatch('readystatechange');
  win.dispatch('load');

  const view = {
    sent,
    heights,
    /** 模板往全局的 log 里记的东西。 */
    log: () => JSON.parse(vm.runInContext('JSON.stringify(log)', context)) as unknown[],
    eval: (code: string) => vm.runInContext(code, context) as unknown,
    ops: () => sent.map((m) => m.op),
    /** 页面发来一份数据。 */
    data: (n: number, source: unknown = host, extra: object = {}) =>
      win.dispatch('message', { source, data: { type: BRIDGE_TYPE, op: 'data', data: { n }, meta: { revision: n, now: NOW }, ...extra } }),
    error: (event: object) => win.dispatch('error', event),
    reject: (reason: unknown) => win.dispatch('unhandledrejection', { reason }),
    /** 触发点击或按键；返回默认动作有没有被拦下。 */
    fire: (type: 'click' | 'keydown', target: El, extra: object = {}) => {
      const e = { target, defaultPrevented: false, preventDefault: () => void (e.defaultPrevented = true), ...extra };
      doc.dispatch(type, e);
      return e.defaultPrevented;
    },
  };
  await tick();
  return view;
}

describe('桥接脚本：数据', () => {
  it('先注册后来数据：加载后发 hello，数据来了调用，第一次画完发 ready；之后每次数据变都再调，ready 不重复发', async () => {
    const v = await open({ js: 'dashboard.onData(function (data, meta) { log.push([data.n, meta.revision, dashboard.data === data, dashboard.meta === meta]) })' });
    expect(v.ops()).toEqual(['hello']);
    expect(v.eval('dashboard.data')).toBeNull();
    v.data(1);
    expect(v.ops()).toEqual(['hello', 'ready']);
    v.data(2);
    await tick();
    expect(v.log()).toEqual([
      [1, 1, true, true],
      [2, 2, true, true],
    ]);
    expect(v.ops()).toEqual(['hello', 'ready']);
  });

  it('先来数据后注册：马上（异步）调一次，不等下一次数据', async () => {
    const v = await open({});
    v.data(1);
    v.eval('dashboard.onData(function (d) { log.push(d.n) }); log.push("注册完")');
    await tick();
    expect(v.log()).toEqual(['注册完', 1]);
    v.data(2);
    expect(v.log()).toEqual(['注册完', 1, 2]);
  });

  it('注册了好几个：都画完才发 ready；在自己的 load 里才注册的也等它', async () => {
    const v = await open({
      js: `dashboard.onData(function () { log.push('a') });
           window.addEventListener('load', function () { dashboard.onData(function () { return new Promise(function (r) { window.finish = r }) }) })`,
    });
    v.data(1);
    await tick();
    expect(v.ops()).toEqual(['hello']);
    v.eval('finish()');
    await tick();
    expect(v.ops()).toEqual(['hello', 'ready']);
    const late = await open({ js: "window.addEventListener('load', function () { dashboard.onData(function () {}) })" });
    expect(late.ops()).toEqual(['hello']);
    late.data(1);
    expect(late.ops()).toEqual(['hello', 'ready']);
  });

  it('只认 parent 发来的、格式对的消息', async () => {
    const v = await open({ js: 'dashboard.onData(function (d) { log.push(d.n) })' });
    v.data(1, {});
    v.data(2, null);
    v.data(3, v.eval('window'));
    v.data(4, undefined, { type: 'other' });
    v.data(5, undefined, { op: 'ready' });
    v.data(6, undefined, { data: null });
    v.data(7, undefined, { meta: null });
    expect(v.log()).toEqual([]);
    expect(v.eval('dashboard.data')).toBeNull();
    v.data(8);
    expect(v.log()).toEqual([8]);
  });

  it('没有脚本的纯 HTML：加载完就发 ready', async () => {
    expect((await open({ html: '<p>静态</p>' })).ops()).toEqual(['hello', 'ready']);
    // html 里自己写的 <script> 也能用 dashboard
    const v = await open({ html: '<script>dashboard.onData(function (d) { log.push(d.n) })</script>' });
    expect(v.ops()).toEqual(['hello']);
    v.data(1);
    expect(v.log()).toEqual([1]);
  });

  it('模板的 js 在 html 解析完、DOMContentLoaded 之前执行，顶层函数是全局的；顶层有叫 parent 的变量也照样收发、报高度', async () => {
    const v = await open({
      js: "const parent = 1; function hi() { return 'hi' } log.push(document.readyState); document.addEventListener('DOMContentLoaded', function () { log.push('dcl') }); dashboard.onData(function () {})",
    });
    expect(v.log()).toEqual(['interactive', 'dcl']);
    expect(v.eval('hi()')).toBe('hi');
    v.data(1);
    expect(v.ops()).toEqual(['hello', 'ready']);
    expect(v.heights).toEqual([
      { type: 'ab-box', height: null },
      { type: 'ab-box', height: 320 },
    ]);
  });
});

describe('桥接脚本：出错', () => {
  const errors = (v: Awaited<ReturnType<typeof open>>) => v.sent.filter((m) => m.op === 'error').map((m) => (m as { message: string }).message);

  it('语法错、运行时没接住的错：发 error，不发 ready', async () => {
    const syntax = await open({ js: 'var a = ;' });
    expect(errors(syntax)).toEqual([expect.stringMatching(/^SyntaxError: /)]);
    expect(syntax.ops()).not.toContain('ready');
    const runtime = await open({ js: 'nothing.here()' });
    expect(errors(runtime)).toEqual(['ReferenceError: nothing is not defined']);
    expect(runtime.ops()).not.toContain('ready');
    // onData 没有传函数也是模板写错了
    expect(errors(await open({ js: 'dashboard.onData()' }))).toEqual(['TypeError: dashboard.onData 要传一个函数']);
  });

  it('onData 里抛错：第一次就错不发 ready；画好之后换数据时才错，照样发 error，而且只发一次', async () => {
    const first = await open({ js: "dashboard.onData(function () { throw new Error('画\\n不出来') })" });
    first.data(1);
    first.data(2);
    await tick();
    expect(first.ops()).toEqual(['hello', 'error']);
    expect(errors(first)).toEqual(['Error: 画 不出来']);
    const later = await open({ js: "dashboard.onData(function (d) { if (d.n > 1) throw new Error('第二次') })" });
    later.data(1);
    later.data(2);
    expect(later.ops()).toEqual(['hello', 'ready', 'error']);
  });

  it('async 的 onData：等它有结果才算画完，里面抛的错也接得住', async () => {
    const v = await open({ js: "dashboard.onData(async function (d) { await null; if (d.n > 1) throw new Error('晚一点') })" });
    v.data(1);
    expect(v.ops()).toEqual(['hello']);
    await tick();
    expect(v.ops()).toEqual(['hello', 'ready']);
    v.data(2);
    await tick();
    expect(errors(v)).toEqual(['Error: 晚一点']);
  });

  it('未处理的 Promise 拒绝：ready 之前算出错；ready 之后和画面无关的错误不发', async () => {
    const before = await open({ js: 'dashboard.onData(function () {})' });
    before.reject('没接住');
    expect(errors(before)).toEqual(['没接住']);
    const after = await open({ js: 'dashboard.onData(function () {})' });
    after.data(1);
    after.reject(new Error('无关'));
    after.error({ message: 'Uncaught Error: 无关', error: new Error('无关') });
    expect(after.ops()).toEqual(['hello', 'ready']);
  });

  it('浏览器的 ResizeObserver 提示不算出错；没有错误对象时用提示里的文字；说明最长 300 字、转不成文字也有一句', async () => {
    const v = await open({ js: 'dashboard.onData(function () {})' });
    v.error({ message: 'ResizeObserver loop completed with undelivered notifications.' });
    expect(v.ops()).toEqual(['hello']);
    v.error({ message: 'Script error.', error: null });
    expect(errors(v)).toEqual(['Script error.']);
    expect(errors(await open({ js: "throw 'x'.repeat(5000)" }))[0]).toHaveLength(300);
    expect(errors(await open({ js: 'throw Object.create(null)' }))).toEqual(['没有说明的错误']);
  });
});

describe('桥接脚本：打开', () => {
  const targets = (v: Awaited<ReturnType<typeof open>>) => v.sent.flatMap((m) => (m.op === 'open' ? [m.target] : []));

  it('dashboard.open 五种目标；写错时抛错，什么都不发', async () => {
    const v = await open({});
    v.eval("dashboard.open({project: 'p'}); dashboard.open({task: 't'}); dashboard.open({view: 'tasks'}); dashboard.open({page: 'g'}); dashboard.open({url: 'https://example.com/'})");
    expect(targets(v)).toEqual([
      { kind: 'project', id: 'p' },
      { kind: 'task', id: 't' },
      { kind: 'view', id: 'tasks' },
      { kind: 'page', id: 'g' },
      { kind: 'url', id: 'https://example.com/' },
    ]);
    for (const bad of ['', '{}', "{project: ''}", "{other: 'x'}"]) expect(() => v.eval(`dashboard.open(${bad})`), bad).toThrow(/dashboard\.open 要写成/);
    expect(targets(v)).toHaveLength(5);
  });

  it('点带 data-open-* 的元素或它里面的元素：发 open，拦下默认动作；别处不管', async () => {
    const v = await open({});
    for (const kind of ['project', 'task', 'view', 'page', 'url']) {
      const el = new El('div', { [`data-open-${kind}`]: kind === 'view' ? 'tasks' : `${kind}-1` });
      expect(v.fire('click', new El('b', {}, new El('span', {}, el)))).toBe(true);
    }
    expect(targets(v).map((t) => `${t.kind}:${t.id}`)).toEqual(['project:project-1', 'task:task-1', 'view:tasks', 'page:page-1', 'url:url-1']);
    expect(v.fire('click', new El('p'))).toBe(false);
    expect(v.fire('click', new El('a', { href: '#top' }))).toBe(false);
    expect(v.fire('click', new El('div', { 'data-open-task': '' }))).toBe(false);
    // 模板自己处理过的不再管
    v.fire('click', new El('div', { 'data-open-task': 't' }), { defaultPrevented: true });
    expect(targets(v)).toHaveLength(5);
  });

  it('普通的外部链接当成 open url，不在沙箱里原地跳走；卡片里的链接以链接为准', async () => {
    const v = await open({});
    const card = new El('div', { 'data-open-project': 'p' });
    expect(v.fire('click', new El('a', { href: 'https://example.com/x' }, card))).toBe(true);
    expect(v.fire('click', new El('a', { href: 'https://example.com/x', 'data-open-task': 't' }, card))).toBe(true);
    expect(targets(v)).toEqual([
      { kind: 'url', id: 'https://example.com/x' },
      { kind: 'task', id: 't' },
    ]);
  });

  it('回车键：有焦点的普通元素也能打开；按钮、链接交给浏览器自己触发点击，不会开两次；输入框里的回车不管', async () => {
    const v = await open({});
    const card = new El('div', { 'data-open-task': 't' });
    v.fire('keydown', card, { key: 'Enter' });
    expect(targets(v)).toEqual([{ kind: 'task', id: 't' }]);
    v.fire('keydown', card, { key: ' ' });
    v.fire('keydown', card, { key: 'Enter', repeat: true });
    for (const tag of ['button', 'input', 'textarea', 'select', 'summary']) v.fire('keydown', new El(tag, {}, card), { key: 'Enter' });
    v.fire('keydown', new El('a', { href: '#', 'data-open-task': 't' }), { key: 'Enter' });
    expect(targets(v)).toHaveLength(1);
  });
});

describe('桥接脚本：小工具', () => {
  it('esc 转义成能放进 innerHTML 和属性的文字；null、undefined 是空串', async () => {
    const v = await open({});
    const out = v.eval(`dashboard.esc('<img src=x onerror="a(\\'1\\')">&')`) as string;
    expect(out).not.toMatch(/[<>"']/);
    expect(out.replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)))).toBe(`<img src=x onerror="a('1')">&`);
    expect(v.eval('[dashboard.esc(null), dashboard.esc(undefined), dashboard.esc(0)].join("|")')).toBe('||0');
  });

  it('time 是北京时间，按服务器的钟算今天、昨天、明天；一小时以外和界面上的写法一致', async () => {
    const v = await open({ js: 'dashboard.onData(function () {})' });
    v.data(1);
    const now = new Date(NOW);
    for (const iso of ['2026-01-15T00:30:00+08:00', '2026-01-14T23:59:00+08:00', '2026-01-16T09:00:00+08:00', '2026-01-10T10:00:00Z', '2025-12-31T10:00:00Z', '2025-12-31T16:00:00Z', '2027-03-01T00:00:00+08:00']) {
      expect(v.eval(`dashboard.time(${JSON.stringify(iso)})`), iso).toBe(bjRelative(iso, now));
    }
    // 刚过去的也写钟点：不重画的话「3 分钟前」会越放越不准
    expect(v.eval("dashboard.time('2026-01-15T09:57:00Z')")).toBe('今天 17:57');
    expect(v.eval("[dashboard.time(null), dashboard.time(''), dashboard.time('不是时间')].join()")).toBe('—,—,—');
  });
});

describe('能跳到哪', () => {
  const link = (id: string) => ({ label: id, url: `https://example.com/${id}` });
  const data = normalizeSnapshot({
    projects: [{ id: 'photos', name: '照片归档' }],
    tasks: [
      { id: 'copy', title: '搬照片', state: 'running', parent_id: 'gone', deliverable_id: 'recent/copy', also: ['garden'], stage: 'https://example.com/stage', last_result: 'https://example.com/last', can_prepare: 'https://example.com/prepare' },
    ],
    decisions: [
      { id: 'disk', title: '清理旧硬盘', question: 'https://example.com/question', reason: 'https://example.com/reason', previous_recommendation: 'https://example.com/previous', change_reason: 'https://example.com/change', also: ['garden'] },
    ],
    verifications: [
      { id: 'v1', title: '照片都能打开', summary: 'https://example.com/summary', links: [link('links')], evidence: [link('evidence'), { label: '抽查', page: 'check' }, { label: '别人的', page: 'theirs' }] },
      // 有一条链接不安全：这一条整个丢掉，它的别的链接也不能跳
      { id: 'v2', title: '坏的', links: [link('dropped'), { label: 'x', url: 'javascript:alert(1)' }] },
    ],
  });
  const refs: Record<string, DashboardPageRef> = { check: { id: 'pg_1', slug: 'check', title: '抽查记录', type: 'report', status: 'reviewed' } };
  const allowed = (kind: BridgeTarget['kind'], id: string) => allowTarget({ kind, id } as BridgeTarget, data, refs);

  it('效果验证的 links、evidence 里的地址和本空间页面可以跳；解析不到的页面、丢掉的那条不行', () => {
    expect([allowed('url', 'https://example.com/links'), allowed('url', 'https://example.com/evidence'), allowed('page', 'check')]).toEqual([true, true, true]);
    expect([allowed('page', 'theirs'), allowed('url', 'https://example.com/dropped'), allowed('url', 'javascript:alert(1)')]).toEqual([false, false, false]);
  });

  it('后加的字段不会让能跳的变多：文字里写的地址、父项、交付物编号、相关项目、验证的 id 都不是目标', () => {
    for (const id of ['stage', 'last', 'prepare', 'question', 'reason', 'previous', 'change', 'summary']) expect(allowed('url', `https://example.com/${id}`), id).toBe(false);
    for (const id of ['gone', 'recent/copy', 'v1', 'disk']) expect(allowed('task', id), id).toBe(false);
    expect([allowed('project', 'garden'), allowed('project', 'photos'), allowed('task', 'copy')]).toEqual([false, true, true]);
    // 种类和默认视图的几块也没有多
    expect(BRIDGE_TARGET_KINDS).toEqual(['project', 'task', 'view', 'page', 'url']);
    expect(DASHBOARD_VIEWS).toEqual(['overview', 'tasks', 'timeline', 'decisions', 'schedule', 'actions', 'materials', 'health']);
    expect(readBridgeRequest({ type: BRIDGE_TYPE, op: 'open', target: { kind: 'verification', id: 'v1' } })).toBeNull();
    expect(readBridgeRequest({ type: BRIDGE_TYPE, op: 'open', target: { kind: 'view', id: 'verifications' } })).toBeNull();
  });
});
