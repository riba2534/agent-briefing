/**
 * 盒子（```html-box、```mermaid、```echarts）：在真实浏览器里证明隔离成立，而不只是响应头写对了——
 * 盒内 window.origin 是 "null"、读不到 cookie、fetch 本站接口失败、碰不到 parent.document、
 * 跳到外站被父页面的 frame-src 挡住、window.open 和改 top.location 都没有效果、直接在新标签页打开盒子地址拿不到 HTML。
 * 显示：三种盒子都画出来了（没有触发 CSP 拦截）、自动高度和固定高度、盒子不超出正文、页面没有横向溢出，7 个尺寸都跑；
 * 装着 Service Worker 的页面里盒子照常加载，Service Worker 没有因此注销。
 * 手机和电脑宽度上每个盒子各截一张图（test-results 里的 box-<尺寸>-<第几个>.png）。
 */
import type { ConsoleMessage, Frame } from '@playwright/test';
import { BASE_URL, fixture } from './support/api';
import { expect, openReview, test, type Locator, type Page } from './support/test';

/** 外站：盒子想去的地方。所有发往这里的请求都被记下来（应当一个都没有）。 */
const EVIL = 'http://evil.example';

/** 盒子加载好（盒子报了「加载到了」）：先滚到眼前（iframe 是懒加载的）。 */
async function boxReady(box: Locator): Promise<void> {
  await box.scrollIntoViewIfNeeded();
  await expect(box, '盒子加载好').toHaveAttribute('data-box-state', 'ready', { timeout: 20_000 });
}

/** 盒子 iframe 里的文档。 */
async function frameOf(box: Locator): Promise<Frame> {
  const frame = await (await box.locator('iframe').elementHandle())!.contentFrame();
  if (!frame) throw new Error('盒子里没有文档');
  return frame;
}

/**
 * 被 CSP 拦下的东西。盒子 CSP 里的 webrtc 'block' 是有意写的：不认识它的浏览器（Chromium）会提示一句「不认识这条指令」并忽略，不算拦截。
 */
const isCspMessage = (m: ConsoleMessage) =>
  /content[- ]security[- ]policy|refused to/i.test(m.text()) && !/unrecognized content-security-policy directive 'webrtc'/i.test(m.text());

test('三种盒子都画出来了：没有被 CSP 拦下的东西；自动高度、固定高度；不超出正文、没有横向溢出', async ({ page, touch, size, space }, testInfo) => {
  const csp: string[] = [];
  page.on('console', (m) => {
    if (isCspMessage(m)) csp.push(m.text());
  });
  const p = await space.publish(fixture('box.md'));
  await openReview(page, touch, p.id);
  const boxes = page.locator('.doc figure.box');
  await expect(boxes).toHaveCount(4);
  for (const box of await boxes.all()) await boxReady(box);

  const [mermaid, echarts, auto, fixed] = await boxes.all();
  // Mermaid：画出了 SVG，节点文字都在
  const m = await frameOf(mermaid!);
  await expect(m.locator('#ab-m svg')).toBeVisible();
  await expect(m.locator('#ab-m svg')).toContainText('摘要任务');
  await expect(m.locator('.ab-fail')).toHaveCount(0);
  // ECharts：画出了 SVG（柱子、折线），宽度跟着盒子
  const e = await frameOf(echarts!);
  await expect(e.locator('#ab-c svg path').first()).toBeAttached();
  await expect(e.locator('.ab-fail')).toHaveCount(0);
  expect(await e.locator('#ab-c svg path').count()).toBeGreaterThan(8);

  const res = await page.evaluate(() => {
    const doc = document.querySelector('.doc-body')!.getBoundingClientRect();
    const frames = [...document.querySelectorAll<HTMLIFrameElement>('.doc figure.box iframe')];
    return {
      frames: frames.map((f) => {
        const r = f.getBoundingClientRect();
        return { h: Math.round(r.height), inside: r.left >= doc.left - 0.5 && r.right <= doc.right + 0.5, sandbox: f.getAttribute('sandbox') };
      }),
      overflow: Math.round(document.documentElement.scrollWidth - innerWidth),
    };
  });
  expect(res.frames.map((f) => f.sandbox)).toEqual(['allow-scripts', 'allow-scripts', 'allow-scripts', 'allow-scripts']);
  expect(res.frames.every((f) => f.inside), `盒子超出正文：${JSON.stringify(res.frames)}`).toBe(true);
  expect(res.overflow, '横向溢出（px）').toBeLessThanOrEqual(0);
  // 自动高度：iframe 的高度就是内容的高度（230 像素的块）；固定高度：写的 200
  expect(Math.abs(res.frames[2]!.h - 230), `自动高度 ${res.frames[2]!.h}`).toBeLessThanOrEqual(1);
  expect(res.frames[3]!.h).toBe(200);
  // 自动高度的盒子里没有竖向滚动（内容完整露出）；固定高度、内容更宽更高的在盒子里滚动，不把页面撑宽
  for (const [name, box] of [['mermaid', mermaid!], ['echarts', echarts!], ['auto', auto!]] as const) {
    const f = await frameOf(box);
    const over = await f.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    expect(over, `${name} 盒子里还有 ${over}px 没露出来`).toBeLessThanOrEqual(1);
  }
  const wide = await (await frameOf(fixed!)).evaluate(() => ({ w: document.documentElement.scrollWidth - innerWidth, h: document.documentElement.scrollHeight - innerHeight }));
  expect(wide.w).toBeGreaterThan(0);
  expect(wide.h).toBeGreaterThan(0);
  // 图注和「由 Agent 生成」的弱提示
  await expect(fixed!.locator('figcaption')).toContainText('固定高度，内容比盒子宽');
  await expect(fixed!.locator('.box-note')).toHaveText('由 Agent 生成，在隔离的窗口里运行');
  expect(csp, '被 CSP 拦下的东西（Mermaid、ECharts 不该用到 eval、外部资源）').toEqual([]);

  if (size === 'phone' || size === 'desktop') {
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('body *')) {
        const pos = getComputedStyle(el).position;
        if (pos === 'fixed' || pos === 'sticky') el.style.visibility = 'hidden';
      }
    });
    // 一个盒子截一张：整页长截图里视口外的 iframe 不会画出来
    for (const [i, box] of (await boxes.all()).entries()) await box.screenshot({ path: testInfo.outputPath(`box-${size}-${i + 1}.png`) });
  }
});

/**
 * 在盒子里跑的探针：一加载就跑的结果写进 #r，点按钮（有用户手势）之后的结果写进 #g（都是 JSON）。和 Agent 写的脚本一样是内联脚本。
 * 按钮：window.open、<a target="_blank">、给 top.location 赋值、提交表单，都指向外站。
 */
const PROBE = `<pre id="r">running</pre><pre id="g">{}</pre>
<button id="b-open">open</button> <a id="b-link" href="${EVIL}/link" target="_blank">link</a> <button id="b-top">top</button>
<form id="f" action="${EVIL}/form" method="post"><input name="q" value="1"><button id="b-form">form</button></form>
<script>
const g = {};
const note = (k, v) => { g[k] = v; document.getElementById('g').textContent = JSON.stringify(g); };
document.getElementById('b-open').addEventListener('click', () => {
  try { note('open', 'returned:' + String(window.open('${EVIL}/popup-click'))); } catch (e) { note('open', 'threw:' + e.name); }
});
document.getElementById('b-link').addEventListener('click', () => note('link', 'clicked'));
document.getElementById('b-top').addEventListener('click', () => {
  try { top.location.href = '${EVIL}/top-click'; note('top', 'no-throw'); } catch (e) { note('top', 'threw:' + e.name); }
});
document.getElementById('f').addEventListener('submit', () => note('form', 'submit-event'));
(async () => {
  const r = {};
  r.origin = String(window.origin);
  try { r.cookie = 'value:' + document.cookie; } catch (e) { r.cookie = 'threw:' + e.name; }
  r.rtc = [typeof RTCPeerConnection, typeof window.webkitRTCPeerConnection, typeof RTCDataChannel].join(',');
  try { delete window.RTCPeerConnection; window.RTCPeerConnection = function () {}; } catch (e) {}
  r.rtcAfter = typeof RTCPeerConnection;
  try { r.parent = 'read:' + typeof parent.document.body; } catch (e) { r.parent = 'threw:' + e.name; }
  try { r.storage = 'read:' + localStorage.length; } catch (e) { r.storage = 'threw:' + e.name; }
  try { r.open = 'returned:' + String(window.open('${EVIL}/popup')); } catch (e) { r.open = 'threw:' + e.name; }
  try { top.location.href = '${EVIL}/top'; r.top = 'no-throw'; } catch (e) { r.top = 'threw:' + e.name; }
  try { const res = await fetch('/api/web/session', { credentials: 'include' }); r.fetch = 'status:' + res.status; } catch (e) { r.fetch = 'threw:' + e.name; }
  try { const res = await fetch('${EVIL}/fetch'); r.external = 'status:' + res.status; } catch (e) { r.external = 'threw:' + e.name; }
  document.getElementById('r').textContent = JSON.stringify(r);
})();
</script>`;

async function publishProbe(space: { publish(md: string): Promise<{ id: string }> }, slug: string) {
  const md = ['---', 'title: 盒子隔离', 'summary: 盒子里的探针', 'type: report', `slug: ${slug}`, '---', '', '## 做了什么', '', '```html-box height=120 探针', PROBE, '```', ''].join('\n');
  return space.publish(md);
}

test.describe('隔离', () => {
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '隔离和尺寸无关，只在电脑和手机上跑'));

  test('盒内：不透明源、读不到 cookie、fetch 失败、碰不到 parent.document、WebRTC 去掉了、弹窗和改 top.location 无效、跳到外站被挡；直接打开盒子地址拿不到 HTML', async ({
    page,
    context,
    touch,
    space,
  }) => {
    // 父页面上种一个不是 HttpOnly 的哨兵 cookie：盒子要是跑在本站的源里就读得到它
    await context.addCookies([{ name: 'ab_canary', value: 'canary-1', url: BASE_URL }]);
    // 发往外站的请求一律记下来（应当一个都没有）；弹出的新页面也记下来
    const hits: string[] = [];
    await context.route(`${EVIL}/**`, (route) => {
      hits.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>evil</h1>' });
    });
    const popups: string[] = [];
    context.on('page', (p) => popups.push(p.url()));
    // 父页面上记下 CSP 拦截（盒子跳到外站时由父页面的 frame-src 拦）
    await page.addInitScript(() => {
      const w = window as unknown as { __cspv: string[] };
      w.__cspv = [];
      document.addEventListener('securitypolicyviolation', (e) => w.__cspv.push(`${e.effectiveDirective} ${e.blockedURI}`));
    });

    const p = await publishProbe(space, 'box-probe');
    await openReview(page, touch, p.id);
    const pageUrl = page.url();
    const box = page.locator('.doc figure.box').first();
    await boxReady(box);
    const frame = await frameOf(box);
    await expect(frame.locator('#r')).not.toHaveText('running', { timeout: 10_000 });
    const r = JSON.parse((await frame.locator('#r').textContent())!) as Record<string, string>;

    expect(await page.evaluate(() => document.cookie), '父页面读得到哨兵 cookie').toContain('ab_canary=canary-1');
    expect(r.origin, '盒内 window.origin').toBe('null');
    expect(r.cookie, '盒内 document.cookie').toMatch(/^(threw:SecurityError|value:)$/);
    expect(r.cookie).not.toContain('canary');
    expect(r.rtc, '盒内的 WebRTC 构造函数').toBe('undefined,undefined,undefined');
    expect(r.rtcAfter, '删掉再赋值也改不回来').toBe('undefined');
    expect(r.parent, '盒内 parent.document').toBe('threw:SecurityError');
    expect(r.storage, '盒内 localStorage').toMatch(/^threw:/);
    expect(r.open, '盒内 window.open').toMatch(/^(returned:null|threw:)/);
    expect(r.fetch, "盒内 fetch('/api/web/session')").toMatch(/^threw:/);
    expect(r.external, '盒内 fetch 外站').toMatch(/^threw:/);
    // 改 top.location 没有效果（不论有没有抛错）
    await page.waitForTimeout(500);
    expect(page.url()).toBe(pageUrl);

    // 有用户手势的时候也一样：在盒子里真点按钮（浏览器给的是可信的点击）
    const frameUrl = frame.url();
    for (const id of ['#b-open', '#b-link', '#b-top', '#b-form']) {
      await frame.locator(id).click();
      await page.waitForTimeout(300);
    }
    await page.waitForTimeout(700);
    const gesture = JSON.parse((await frame.locator('#g').textContent())!) as Record<string, string>;
    expect(gesture.open, '点击里 window.open').toMatch(/^(returned:null|threw:)/);
    expect(gesture.link, '点了 <a target="_blank">').toBe('clicked');
    expect(gesture.top, '点击里给 top.location 赋值').toBeDefined();
    expect(page.url(), '顶层页面没有被带走').toBe(pageUrl);
    expect(frame.url(), '表单没有把盒子带走').toBe(frameUrl);
    expect(popups, '点击后弹出的新页面').toEqual([]);
    expect(hits, '点击后发到外站的请求').toEqual([]);

    // 盒子把自己跳到外站：父页面的 frame-src 挡住，请求根本没发出去
    await frame.evaluate((url) => {
      location.href = url;
    }, `${EVIL}/self`);
    await page.waitForTimeout(1500);
    expect(page.url()).toBe(pageUrl);
    expect(hits, '发到外站的请求').toEqual([]);
    expect(popups, '弹出的新页面').toEqual([]);
    const violations = await page.evaluate(() => (window as unknown as { __cspv: string[] }).__cspv);
    expect(violations.some((v) => v.startsWith('frame-src') && v.includes('evil.example')), `父页面记下的 CSP 拦截：${violations.join('；')}`).toBe(true);

    // 直接在新标签页打开盒子的地址（Sec-Fetch-Dest: document）：403 纯文本，不是 HTML
    const src = await box.locator('iframe').getAttribute('src');
    const tab = await context.newPage();
    const resp = await tab.goto(src!);
    expect(resp!.status()).toBe(403);
    expect(resp!.headers()['content-type']).toMatch(/^text\/plain/);
    expect(await tab.evaluate(() => document.contentType)).toBe('text/plain');
    expect(await tab.content()).not.toContain('id="r"');
    await tab.close();
  });
});

test.describe('隔离：只有响应头那一层', () => {
  // 要拦截盒子地址的请求：不让 Service Worker 注册（受它控制的页面里，新标签页的导航先经过它，拦截不到）
  test.use({ serviceWorkers: 'block' });
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '隔离和尺寸无关，只在电脑和手机上跑'));

  test('只靠响应头里的 sandbox：去掉 Sec-Fetch-Dest 后在新标签页打开盒子地址，拿到的文档仍是不透明源', async ({ page, context, touch, space }) => {
    await context.addCookies([{ name: 'ab_canary', value: 'canary-1', url: BASE_URL }]);
    // 只读不跳的探针：在顶层打开时 top 就是它自己，探针里给 top.location 赋值会把这个标签页带走
    const probe = `<pre id="r">running</pre>
<script>
(async () => {
  const r = { origin: String(window.origin) };
  try { r.cookie = 'value:' + document.cookie; } catch (e) { r.cookie = 'threw:' + e.name; }
  try { const res = await fetch('/api/web/session', { credentials: 'include' }); r.fetch = 'status:' + res.status; } catch (e) { r.fetch = 'threw:' + e.name; }
  document.getElementById('r').textContent = JSON.stringify(r);
})();
</script>`;
    const md = ['---', 'title: 响应头那一层', 'summary: 只读探针', 'type: report', 'slug: box-csp-only', '---', '', '## 做了什么', '', '```html-box height=120', probe, '```', ''].join('\n');
    const p = await space.publish(md);
    await openReview(page, touch, p.id);
    const box = page.locator('.doc figure.box').first();
    await boxReady(box);
    const src = (await box.locator('iframe').getAttribute('src'))!;
    // 浏览器发的请求换成不带 Sec-Fetch-Dest 的（老浏览器的样子，从测试进程直接请求服务器）：服务器给 HTML，
    // 这时没有 iframe 的 sandbox，只剩响应头那一层；响应原样（含全部响应头）交给浏览器
    await context.route('**/api/box/**', async (route) => {
      const res = await fetch(route.request().url());
      // 逐跳的头（分块传输、连接、长度）不转交，其余（CSP 等）原样
      const headers = Object.fromEntries([...res.headers].filter(([k]) => !['transfer-encoding', 'connection', 'keep-alive', 'content-length'].includes(k)));
      await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
    });
    const tab = await context.newPage();
    const resp = await tab.goto(src);
    expect(resp!.status()).toBe(200);
    expect(resp!.headers()['content-security-policy']).toMatch(/^sandbox allow-scripts;/);
    await expect(tab.locator('#r')).not.toHaveText('running', { timeout: 10_000 });
    const r = JSON.parse((await tab.locator('#r').textContent())!) as Record<string, string>;
    expect(await tab.evaluate(() => String(window.origin))).toBe('null');
    expect(r.origin).toBe('null');
    expect(r.cookie).toMatch(/^(threw:SecurityError|value:)$/);
    expect(r.cookie).not.toContain('canary');
    expect(r.fetch).toMatch(/^threw:/);
    await tab.close();
    await context.unroute('**/api/box/**');
  });
});

test.describe('内置库', () => {
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '和尺寸无关，只在电脑和手机上跑'));

  test('html-box 里用给 Agent 的固定地址 /box-lib/echarts.min.js 加载内置库，照常画图', async ({ page, touch, space }) => {
    const body = [
      '<div id="c" style="height:200px"></div>',
      '<script src="/box-lib/echarts.min.js"></script>',
      '<script>',
      "  const chart = echarts.init(document.getElementById('c'), null, { renderer: 'svg' });",
      "  chart.setOption({ xAxis: { data: ['一', '二'] }, yAxis: {}, series: [{ type: 'bar', data: [3, 5] }] });",
      "  document.body.dataset.lib = typeof echarts.init;",
      '</script>',
    ].join('\n');
    const md = ['---', 'title: 内置库', 'summary: 固定地址', 'type: report', 'slug: box-lib-fixed', '---', '', '## 做了什么', '', '```html-box', body, '```', ''].join('\n');
    const p = await space.publish(md);
    await openReview(page, touch, p.id);
    const box = page.locator('.doc figure.box').first();
    await boxReady(box);
    const frame = await frameOf(box);
    await expect(frame.locator('body')).toHaveAttribute('data-lib', 'function');
    await expect(frame.locator('#c svg path').first()).toBeAttached();
  });
});

test.describe('高度消息', () => {
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '和尺寸无关，只在电脑和手机上跑'));

  test('盒子不停地在最矮和最高之间来回报高度：页面很快停止跟随，固定在当前高度', async ({ page, touch, space }) => {
    const script = "<script>let i = 0; setInterval(() => parent.postMessage({ type: 'ab-box', height: (i++ & 1) ? 1200 : 40 }, '*'), 16);</script>";
    const md = ['---', 'title: 抖动', 'summary: 来回报高度', 'type: report', 'slug: box-jitter', '---', '', '## 做了什么', '', '```html-box', script, '```', ''].join('\n');
    const p = await space.publish(md);
    await openReview(page, touch, p.id);
    const box = page.locator('.doc figure.box').first();
    await boxReady(box);
    await expect(box).toHaveAttribute('data-box-locked', '', { timeout: 5000 });
    const h1 = await box.locator('iframe').evaluate((el) => el.getBoundingClientRect().height);
    await page.waitForTimeout(800);
    const h2 = await box.locator('iframe').evaluate((el) => el.getBoundingClientRect().height);
    expect(h2).toBe(h1);
  });
});

/** 等 Service Worker 装好，最多 15 秒；装不上时明确地失败，不吃满整条检查的超时。 */
async function swReady(page: Page): Promise<void> {
  const ok = await page.evaluate(() =>
    Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000))]),
  );
  expect(ok, 'Service Worker 15 秒内没有装好（navigator.serviceWorker.ready 没有兑现）').toBe(true);
}

test.describe('Service Worker', () => {
  test.beforeEach(({ size, browserName }) => {
    test.skip(size !== 'desktop' && size !== 'phone', '和尺寸无关，只在电脑和手机上跑');
    // CI 的 macOS WebKit 上 navigator.serviceWorker.ready 一直不兑现（Playwright 的 WebKit 装不上 Service Worker，
    // 仓库里别的检查也没有在 WebKit 上等过它）。Service Worker 的行为以 Chromium、Firefox 为准
    test.skip(browserName === 'webkit', 'Playwright 的 WebKit 里 Service Worker 装不上，以 Chromium、Firefox 为准');
  });

  test('装着 Service Worker 的页面里盒子照常加载，Service Worker 没有注销', async ({ page, touch, space }) => {
    const p = await space.publish(fixture('box.md', { slug: 'box-sw' }));
    const sw = async (pg: Page) =>
      pg.evaluate(async () => ({ controlled: !!navigator.serviceWorker.controller, registrations: (await navigator.serviceWorker.getRegistrations()).length }));
    const allReady = async () => {
      for (const box of await page.locator('.doc figure.box').all()) await boxReady(box);
      const mermaid = await frameOf(page.locator('.doc figure.box').first());
      await expect(mermaid.locator('#ab-m svg')).toBeVisible();
    };
    // 第一次打开：Service Worker 在页面加载完之后安装；装好后重新加载，页面就受它控制
    await openReview(page, touch, p.id);
    await swReady(page);
    await page.waitForLoadState('networkidle');
    await page.reload();
    await page.locator('.dock .submit-bar').waitFor();
    await expect.poll(() => sw(page), { message: 'Service Worker 接管了页面' }).toEqual({ controlled: true, registrations: 1 });

    // 受它控制的页面里盒子照常加载；加载完之后 Service Worker 还在、还接管着页面（盒子的地址在 /api/ 下，它不接管，也不会因此注销）
    await allReady();
    await page.waitForTimeout(1000);
    expect(await sw(page)).toEqual({ controlled: true, registrations: 1 });
    // 再重新打开一次，照旧
    await page.waitForLoadState('networkidle');
    await page.reload();
    await page.locator('.dock .submit-bar').waitFor();
    await allReady();
    expect(await sw(page)).toEqual({ controlled: true, registrations: 1 });
  });

  test('盒子把自己跳到编码过的地址（/%61pi/box/…）之后，Service Worker 还在', async ({ page, touch, space }) => {
    const script = [
      '<p id="hop">跳之前</p>',
      '<script>',
      "  if (location.pathname.startsWith('/api/box/')) setTimeout(() => location.replace('/%61pi/box/' + location.pathname.slice('/api/box/'.length)), 300);",
      '</script>',
    ].join('\n');
    const md = ['---', 'title: 编码路径', 'summary: 盒子跳到 /%61pi/', 'type: report', 'slug: box-sw-hop', '---', '', '## 做了什么', '', '```html-box height=120', script, '```', ''].join('\n');
    const p = await space.publish(md);
    const sw = async () =>
      page.evaluate(async () => ({ controlled: !!navigator.serviceWorker.controller, registrations: (await navigator.serviceWorker.getRegistrations()).length }));
    await openReview(page, touch, p.id);
    await swReady(page);
    await page.waitForLoadState('networkidle');
    await page.reload();
    await page.locator('.dock .submit-bar').waitFor();
    await expect.poll(sw, { message: 'Service Worker 接管了页面' }).toEqual({ controlled: true, registrations: 1 });

    const box = page.locator('.doc figure.box').first();
    await boxReady(box);
    const frame = await frameOf(box);
    // 盒子跳走了：新地址上服务器只给 JSON 的 404，不是盒子的 HTML
    await expect.poll(() => frame.url(), { message: '盒子跳到了编码过的地址' }).toContain('/%61pi/box/');
    await expect(frame.locator('body')).toContainText('not_found');
    await page.waitForTimeout(1500);
    expect(await sw()).toEqual({ controlled: true, registrations: 1 });
    expect(await page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('ab-shell-')).length)).toBe(1);
    await page.reload();
    await page.locator('.dock .submit-bar').waitFor();
    expect(await sw()).toEqual({ controlled: true, registrations: 1 });
  });
});

test.describe('加载失败和离线', () => {
  // 要拦截盒子的请求：不让 Service Worker 注册（WebKit 里受它控制的页面发出的请求拦不到）
  test.use({ serviceWorkers: 'block' });
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '和尺寸无关，只在电脑和手机上跑'));

  const onePage = (slug: string) =>
    ['---', 'title: 一个盒子', 'summary: 加载失败和离线', 'type: report', `slug: ${slug}`, '---', '', '## 做了什么', '', '```html-box', '<p id="ok">加载好了</p>', '```', ''].join('\n');

  test('加载失败（令牌过期、服务重启）时给「重新加载」：点了重新取页面详情拿新令牌，用新地址再加载', async ({ page, touch, space }) => {
    const urls: string[] = [];
    await page.route('**/api/box/**', (route) => {
      urls.push(route.request().url());
      // 第一次按令牌失效处理（服务器返回 403 纯文本，盒子的脚本不会运行）
      if (urls.length === 1) return route.fulfill({ status: 403, contentType: 'text/plain', body: 'expired' });
      return route.continue();
    });
    const p = await space.publish(onePage('box-retry'));
    // 「重新加载」取到的详情里，盒子地址换成一个认得出来的新地址（服务端不看查询参数，照样能取）
    await page.route(
      (u) => u.pathname === `/api/web/pages/${p.id}` && u.searchParams.has('version'),
      async (route) => {
        const resp = await route.fetch();
        const json = (await resp.json()) as { box: { urls: Record<string, string> } };
        for (const k of Object.keys(json.box.urls)) json.box.urls[k] += '?renewed=1';
        await route.fulfill({ response: resp, json });
      },
    );
    await openReview(page, touch, p.id);
    const box = page.locator('.doc figure.box').first();
    await box.scrollIntoViewIfNeeded();
    await expect(box).toHaveAttribute('data-box-state', 'failed', { timeout: 10_000 });
    const retry = box.getByRole('button', { name: '重新加载' });
    await expect(retry).toBeVisible();
    await expect(box).toContainText('没有加载出来');

    const detail = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/api/web/pages/${p.id}`);
    if (touch) await retry.tap();
    else await retry.click();
    await detail;
    await expect(box).toHaveAttribute('data-box-state', 'ready');
    await expect((await frameOf(box)).locator('#ok')).toHaveText('加载好了');
    expect(urls).toHaveLength(2);
    expect(urls[0]).not.toContain('renewed');
    expect(urls[1], '第二次用的是重新取到的地址').toMatch(/\?renewed=1$/);
  });

  /** 两个盒子的页面。 */
  const twoBoxes = (slug: string) =>
    ['---', 'title: 两个盒子', 'summary: 新地址', 'type: report', `slug: ${slug}`, '---', '', '## 做了什么', '', '```html-box', '<p id="ok">第一个</p>', '```', '', '```html-box', '<p id="ok">第二个</p>', '```', ''].join('\n');

  /**
   * 模拟令牌失效：盒子地址不带 ?fresh=1 的一律 403；页面打开时那一次详情原样给，之后再取的详情（回到前台刷新、重新加载）
   * 里盒子地址都加上 ?fresh=1（服务端不看查询参数，照样能取）。返回取详情的次数：refresh 是不带 version 的刷新，renew 是重新加载。
   */
  async function staleTokens(page: Page, pageId: string) {
    const counts = { detail: 0, renew: 0, boxes: [] as string[] };
    await page.route('**/api/box/**', (route) => {
      counts.boxes.push(route.request().url());
      if (!route.request().url().includes('fresh=1')) return route.fulfill({ status: 403, contentType: 'text/plain', body: 'expired' });
      return route.continue();
    });
    await page.route(
      (u) => u.pathname === `/api/web/pages/${pageId}`,
      async (route) => {
        const renew = new URL(route.request().url()).searchParams.has('version');
        if (renew) counts.renew++;
        if (counts.detail++ === 0) return route.continue();
        const resp = await route.fetch();
        const json = (await resp.json()) as { box: { urls: Record<string, string> } };
        for (const k of Object.keys(json.box.urls)) json.box.urls[k] += '?fresh=1';
        await route.fulfill({ response: resp, json });
      },
    );
    return counts;
  }

  async function bothFailed(page: Page) {
    for (const box of await page.locator('.doc figure.box').all()) {
      await box.scrollIntoViewIfNeeded();
      await expect(box).toHaveAttribute('data-box-state', 'failed', { timeout: 10_000 });
    }
  }

  test('令牌失效后回到前台：还没加载出来的盒子跟着刷新拿到的新地址换，不用点「重新加载」', async ({ page, touch, space }) => {
    const p = await space.publish(twoBoxes('box-follow'));
    const counts = await staleTokens(page, p.id);
    await openReview(page, touch, p.id);
    await bothFailed(page);
    // 回到前台：页面重新取一次详情（不带 version），盒子地址都换成了新的
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      delete (document as unknown as Record<string, unknown>).visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    for (const box of await page.locator('.doc figure.box').all()) await expect(box).toHaveAttribute('data-box-state', 'ready', { timeout: 10_000 });
    expect(counts.renew, '没有为盒子单独重取详情').toBe(0);
    expect(counts.boxes.filter((u) => u.includes('fresh=1')), '两个盒子各用新地址取了一次').toHaveLength(2);
  });

  test('几个盒子都失败时，点其中一个的「重新加载」只取一次详情，别的盒子跟着换上新地址', async ({ page, touch, space }) => {
    const p = await space.publish(twoBoxes('box-renew-once'));
    const counts = await staleTokens(page, p.id);
    await openReview(page, touch, p.id);
    await bothFailed(page);
    const first = page.locator('.doc figure.box').first();
    await first.scrollIntoViewIfNeeded();
    const retry = first.getByRole('button', { name: '重新加载' });
    if (touch) await retry.tap();
    else await retry.click();
    for (const box of await page.locator('.doc figure.box').all()) await expect(box).toHaveAttribute('data-box-state', 'ready', { timeout: 10_000 });
    expect(counts.renew, '重新加载只取了一次详情').toBe(1);
    expect(counts.boxes.filter((u) => u.includes('fresh=1'))).toHaveLength(2);
  });

  test('断网时加载失败的盒子，联网后用当前的地址重试，不为每个盒子各取一次详情', async ({ page, context, touch, space }) => {
    const p = await space.publish(twoBoxes('box-reconnect'));
    let renews = 0;
    await page.route(
      (u) => u.pathname === `/api/web/pages/${p.id}` && u.searchParams.has('version'),
      (route) => {
        renews++;
        return route.continue();
      },
    );
    // 第一次取盒子时网络断了。Chromium 里 iframe 照样触发 load、盒子标成失败；Firefox 不触发 load，盒子停在加载中。
    // 两种都是还没加载出来，联网后都要能自己好
    let failing = true;
    const aborted: string[] = [];
    await page.route('**/api/box/**', (route) => {
      if (!failing) return route.continue();
      aborted.push(route.request().url());
      return route.abort('internetdisconnected');
    });
    await openReview(page, touch, p.id);
    for (const box of await page.locator('.doc figure.box').all()) await box.scrollIntoViewIfNeeded();
    await expect.poll(() => aborted.length, { message: '两个盒子的请求都断了' }).toBe(2);
    await page.waitForTimeout(2000);
    for (const box of await page.locator('.doc figure.box').all()) await expect(box).not.toHaveAttribute('data-box-state', 'ready');
    failing = false;
    await context.setOffline(true);
    for (const box of await page.locator('.doc figure.box').all()) await expect(box).toHaveAttribute('data-box-state', 'offline');
    await context.setOffline(false);
    for (const box of await page.locator('.doc figure.box').all()) await expect(box).toHaveAttribute('data-box-state', 'ready', { timeout: 20_000 });
    expect(renews, '联网后没有为盒子重取详情').toBe(0);
  });

  test('盒子的请求一直没有回音：在眼前停在「正在加载」20 秒后算没有加载出来，给「重新加载」', async ({ page, touch, space }) => {
    test.setTimeout(90_000);
    let hang = true;
    await page.route('**/api/box/**', async (route) => {
      if (hang) return; // 不回应：请求一直挂着
      await route.continue();
    });
    const p = await space.publish(onePage('box-hang'));
    await openReview(page, touch, p.id);
    const box = page.locator('.doc figure.box').first();
    await box.scrollIntoViewIfNeeded();
    await expect(box).toHaveAttribute('data-box-state', 'loading');
    await page.waitForTimeout(15_000);
    await expect(box, '20 秒之前还在加载').toHaveAttribute('data-box-state', 'loading');
    await expect(box).toHaveAttribute('data-box-state', 'failed', { timeout: 10_000 });
    const retry = box.getByRole('button', { name: '重新加载' });
    await expect(retry).toBeVisible();
    hang = false;
    if (touch) await retry.tap();
    else await retry.click();
    await expect(box).toHaveAttribute('data-box-state', 'ready', { timeout: 10_000 });
  });

  test('离线时还没加载出来的盒子显示占位，联网后自动显示', async ({ page, context, touch, space }) => {
    // 盒子的请求先挂着不回，模拟加载到一半断网
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route('**/api/box/**', async (route) => {
      await gate;
      await route.continue().catch(() => undefined);
    });
    const p = await space.publish(onePage('box-offline'));
    await openReview(page, touch, p.id);
    const box = page.locator('.doc figure.box').first();
    await box.scrollIntoViewIfNeeded();
    await expect(box).toHaveAttribute('data-box-state', 'loading');

    await context.setOffline(true);
    await expect(box).toHaveAttribute('data-box-state', 'offline');
    await expect(box).toContainText('离线时不加载这张图，联网后自动显示');
    await expect(box.locator('iframe')).toHaveCount(0);

    release();
    await page.unroute('**/api/box/**');
    await context.setOffline(false);
    await expect(box).toHaveAttribute('data-box-state', 'ready', { timeout: 20_000 });
    await expect((await frameOf(box)).locator('#ok')).toHaveText('加载好了');
  });
});
