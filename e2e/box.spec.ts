/**
 * 盒子（```html-box、```mermaid、```echarts）：在真实浏览器里证明隔离成立，而不只是响应头写对了——
 * 盒内 window.origin 是 "null"、读不到 cookie、fetch 本站接口失败、碰不到 parent.document、
 * 跳到外站被父页面的 frame-src 挡住、window.open 和改 top.location 都没有效果、直接在新标签页打开盒子地址拿不到 HTML。
 * 显示：三种盒子都画出来了（没有触发 CSP 拦截）、自动高度和固定高度、盒子不超出正文、页面没有横向溢出，7 个尺寸都跑；
 * 装着 Service Worker 的页面里盒子照常加载，Service Worker 没有因此注销。
 * 手机和电脑宽度上每个盒子各截一张图（test-results 里的 box-<尺寸>-<第几个>.png）。
 */
import type { ConsoleMessage, Frame } from '@playwright/test';
import { fixture } from './support/api';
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

const isCspMessage = (m: ConsoleMessage) => /content[- ]security[- ]policy|refused to/i.test(m.text());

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

/** 在盒子里跑的探针：结果写进 #r（JSON）。和 Agent 写的脚本一样是内联脚本。 */
const PROBE = `<pre id="r">running</pre>
<script>
(async () => {
  const r = {};
  r.origin = String(window.origin);
  try { r.cookie = 'value:' + document.cookie; } catch (e) { r.cookie = 'threw:' + e.name; }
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

  test('盒内：不透明源、读不到 cookie、fetch 失败、碰不到 parent.document、弹窗和改 top.location 无效、跳到外站被挡；直接打开盒子地址拿不到 HTML', async ({
    page,
    context,
    touch,
    space,
  }) => {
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

    expect(r.origin, '盒内 window.origin').toBe('null');
    expect(r.cookie, '盒内 document.cookie').toMatch(/^(threw:SecurityError|value:)$/);
    expect(r.parent, '盒内 parent.document').toBe('threw:SecurityError');
    expect(r.storage, '盒内 localStorage').toMatch(/^threw:/);
    expect(r.open, '盒内 window.open').toMatch(/^(returned:null|threw:)/);
    expect(r.fetch, "盒内 fetch('/api/web/session')").toMatch(/^threw:/);
    expect(r.external, '盒内 fetch 外站').toMatch(/^threw:/);
    // 改 top.location 没有效果（不论有没有抛错）
    await page.waitForTimeout(500);
    expect(page.url()).toBe(pageUrl);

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

test.describe('Service Worker', () => {
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '和尺寸无关，只在电脑和手机上跑'));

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
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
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
});

test.describe('加载失败和离线', () => {
  // 要拦截盒子的请求：不让 Service Worker 注册（WebKit 里受它控制的页面发出的请求拦不到）
  test.use({ serviceWorkers: 'block' });
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '和尺寸无关，只在电脑和手机上跑'));

  const onePage = (slug: string) =>
    ['---', 'title: 一个盒子', 'summary: 加载失败和离线', 'type: report', `slug: ${slug}`, '---', '', '## 做了什么', '', '```html-box', '<p id="ok">加载好了</p>', '```', ''].join('\n');

  test('加载失败（令牌过期、服务重启）时给「重新加载」：点了重新取页面详情拿新令牌，再加载', async ({ page, touch, space }) => {
    const urls: string[] = [];
    await page.route('**/api/box/**', (route) => {
      urls.push(route.request().url());
      // 第一次按令牌失效处理（服务器返回 403 纯文本，盒子的脚本不会运行）
      if (urls.length === 1) return route.fulfill({ status: 403, contentType: 'text/plain', body: 'expired' });
      return route.continue();
    });
    const p = await space.publish(onePage('box-retry'));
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
