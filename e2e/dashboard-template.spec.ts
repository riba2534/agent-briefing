/**
 * 工作台的自定义视图：存一版、预览、发布后默认显示它，Agent 再发快照时视图里跟着变、不重新加载；
 * 在真实浏览器里证明隔离（和盒子同一套，见 box.spec.ts）；视图里点了才跳、只跳得到数据里有的地方；坏模板自动换回默认视图；
 * 管理界面从新建走到回退，两处同时改时后来的那个收到提示；不超出屏幕，跟着整页滚动。
 */
import type { Frame } from '@playwright/test';
import { BRIDGE_TYPE } from '../src/shared/dashboard/bridge';
import { STARTER_TEMPLATE } from '../src/web/dashboard/template/starter';
import { BASE_URL, itemOf, publishTemplate, putSnapshot, saveTemplate, snapshot, type SpaceRef } from './support/api';
import { animationsDone, expect, expectVisible, note, openPage, press, test, type Locator, type Page } from './support/test';

/** 外站：视图想去的地方。发往这里的请求都被记下来（应当一个都没有）。 */
const EVIL = 'http://evil.example';

const root = (space: SpaceRef) => `/s/${space.id}/dashboard/work-progress`;
/** 切到后台：无界面浏览器里切不了应用，在页面里把 visibilityState 改成 hidden、派发一次 visibilitychange（和 refresh.spec.ts 一样）。 */
async function toBackground(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** 回到前台：去掉上面的改动，再派发一次。 */
async function toForeground(page: Page): Promise<void> {
  await page.evaluate(() => {
    const doc = document as unknown as Record<string, unknown>;
    delete doc.visibilityState;
    delete doc.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
}

/** 横向溢出的像素；和 clientWidth 比的原因见 dashboard.spec.ts。 */
const overflowX = (page: Page) => page.evaluate(() => Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth));
const tab = (page: Page, name: string) => page.locator('.db-tabs').getByRole('link', { name, exact: true });

/** 存一版并启用。 */
async function use(space: SpaceRef, source: Parameters<typeof saveTemplate>[1], note = ''): Promise<number> {
  const version = await saveTemplate(space, source, note);
  await publishTemplate(space, version);
  return version;
}

/** 等视图画好，返回沙箱里的文档。where 是页面或者预览那一块。 */
async function viewReady(where: Page | Locator): Promise<Frame> {
  const box = where.locator('.tpl');
  await expect(box, '自定义视图画好').toHaveAttribute('data-tpl-state', 'ready', { timeout: 20_000 });
  const frame = await (await box.locator('iframe').elementHandle())!.contentFrame();
  if (!frame) throw new Error('自定义视图里没有文档');
  return frame;
}

async function openView(page: Page, space: SpaceRef): Promise<Frame> {
  await openPage(page, root(space));
  await expectVisible(page);
  return viewReady(page);
}

async function openManager(page: Page, touch: boolean): Promise<Locator> {
  await press(touch, page.locator('.db-head').getByRole('button', { name: '自定义视图' }));
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.tplm')).toBeVisible();
  return dialog;
}

test('存一版、预览、发布：打开工作台默认显示它；Agent 再发快照，视图里跟着变，不重新加载', async ({ page, touch, space }) => {
  const data = snapshot();
  await putSnapshot(space, data);
  const version = await saveTemplate(space, STARTER_TEMPLATE, '起步模板');

  // 存了不会自动启用
  await openPage(page, root(space));
  await expect(page.locator('.db-says')).toBeVisible();
  await expect(tab(page, '自定义')).toHaveCount(0);
  const dialog = await openManager(page, touch);
  await press(touch, dialog.getByRole('button', { name: `预览第 ${version} 版` }));
  await expect((await viewReady(dialog)).locator('.project')).toHaveCount(3);
  await publishTemplate(space, version);

  const view = await openView(page, space);
  await expect(tab(page, '自定义')).toHaveAttribute('aria-current', 'page');
  await expect(view.locator('.project')).toHaveCount(3);
  await expect(view.locator('.project').first()).toContainText('下一步：搬 2020 年之后的，搬完再核对一遍总数。');

  await view.evaluate(() => ((window as unknown as { __mark: number }).__mark = 1));
  await toBackground(page);
  itemOf(data.projects, 'photo-archive').next = '只剩 2023 年的了。';
  data.projects.push({ id: 'recipe-book', name: '家常菜谱整理', stage: '校对' });
  await putSnapshot(space, data);
  await toForeground(page);
  await expect(view.locator('.project')).toHaveCount(4);
  await expect(view.locator('.project').first()).toContainText('下一步：只剩 2023 年的了。');
  expect(await view.evaluate(() => (window as unknown as { __mark?: number }).__mark), '还是原来那个文档').toBe(1);

  // 换到别的块再回来照样显示
  await press(touch, tab(page, '任务'));
  await expect(page.locator('#task-photo-copy')).toBeVisible();
  await press(touch, tab(page, '自定义'));
  await expect((await viewReady(page)).locator('.project')).toHaveCount(4);
});

/** 一加载就跑的探针写进 #r，点按钮（有用户操作）之后的写进 #g。按钮和盒子那份检查一样：弹窗、<a target="_blank">、改 top.location、提交表单，都指向外站。 */
const PROBE = {
  html: `<pre id="r">running</pre><pre id="g">{}</pre><button id="b-open">open</button> <a id="b-link" href="${EVIL}/link" target="_blank">link</a> <button id="b-top">top</button>
<form id="f" action="${EVIL}/form" method="post"><input name="q" value="1"><button id="b-form">form</button></form>`,
  js: `const g = {};
const note = (k, v) => { g[k] = v; document.getElementById('g').textContent = JSON.stringify(g); };
const tried = (fn) => { try { return 'got:' + String(fn()); } catch (e) { return 'threw:' + e.name; } };
document.getElementById('b-open').addEventListener('click', () => note('open', tried(() => window.open('${EVIL}/popup-click'))));
document.getElementById('b-link').addEventListener('click', () => note('link', 'clicked'));
document.getElementById('b-form').addEventListener('click', () => note('form', 'clicked'));
document.getElementById('b-top').addEventListener('click', () => note('top', tried(() => { top.location.href = '${EVIL}/top-click'; })));
dashboard.onData(async (data, meta) => {
  const r = { origin: String(window.origin) };
  r.cookie = tried(() => document.cookie);
  r.storage = tried(() => localStorage.length);
  r.parent = tried(() => parent.document.body);
  r.open = tried(() => window.open('${EVIL}/popup'));
  r.top = tried(() => { top.location.href = '${EVIL}/top'; });
  r.rtc = typeof RTCPeerConnection;
  for (const [k, url] of [['session', '/api/web/session'], ['external', '${EVIL}/fetch']]) {
    try { r[k] = 'status:' + (await fetch(url, { credentials: 'include' })).status; } catch (e) { r[k] = 'threw:' + e.name; }
  }
  r.referrer = document.referrer;
  r.given = JSON.stringify([data, meta]);
  document.getElementById('r').textContent = JSON.stringify(r);
});`,
};

test.describe('隔离', () => {
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '隔离和尺寸无关，只在电脑和手机上跑'));

  test('视图里：不透明源、读不到 cookie、fetch 失败、碰不到 parent.document、弹窗、开新标签页的链接、提交表单和改 top.location 无效；直接打开它的地址是 403', async ({ page, context, browserName, space }) => {
    // 种一个不是 HttpOnly 的哨兵 cookie：视图要是跑在本站的源里就读得到它
    await context.addCookies([{ name: 'ab_canary', value: 'canary-1', url: BASE_URL }]);
    const hits: string[] = [];
    await context.route(`${EVIL}/**`, (route) => {
      hits.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>evil</h1>' });
    });
    const popups: string[] = [];
    context.on('page', (p) => popups.push(p.url()));

    await putSnapshot(space, snapshot());
    await use(space, PROBE);
    const view = await openView(page, space);
    const url = page.url();
    await expect(view.locator('#r')).not.toHaveText('running');
    const r = JSON.parse((await view.locator('#r').textContent())!) as Record<string, string>;
    expect(await page.evaluate(() => document.cookie), '页面读得到哨兵 cookie').toContain('ab_canary=canary-1');
    expect(r.origin, 'window.origin').toBe('null');
    expect(r.cookie, 'document.cookie').toMatch(/^(threw:SecurityError|got:)$/);
    expect(r.storage, 'localStorage').toMatch(/^threw:/);
    expect(r.parent, 'parent.document').toBe('threw:SecurityError');
    expect(r.open, 'window.open').toMatch(/^(got:null|threw:)/);
    expect(r.rtc, 'RTCPeerConnection').toBe('undefined');
    expect(r.session, "fetch('/api/web/session')").toMatch(/^threw:/);
    expect(r.external, 'fetch 外站').toMatch(/^threw:/);
    expect(r.referrer, 'document.referrer').toBe('');
    expect(r.given, '拿到的是快照').toContain('家庭照片归档');
    expect(r.given, '给它的内容里没有空间 id').not.toContain(space.id);

    // 有用户操作的时候也一样
    const viewUrl = view.url();
    for (const id of ['open', 'link', 'top', 'form']) {
      await view.locator(`#b-${id}`).click();
      await expect(view.locator('#g')).toContainText(`"${id}"`);
    }
    await page.waitForTimeout(700);
    expect(JSON.parse((await view.locator('#g').textContent())!)).toMatchObject({ open: expect.stringMatching(/^(got:null|threw:)/), link: 'clicked', form: 'clicked' });
    expect(page.url(), '顶层页面没有被带走').toBe(url);
    expect(view.url(), '表单没有把视图带走').toBe(viewUrl);
    expect(popups, '点击后弹出的新页面').toEqual([]);
    expect(hits, '点击后发到外站的请求').toEqual([]);

    // 直接在新标签页打开它的地址（Sec-Fetch-Dest: document）：403 纯文本
    const src = (await page.locator('.tpl iframe').getAttribute('src'))!;
    expect(await page.locator('.tpl iframe').getAttribute('sandbox')).toBe('allow-scripts');
    const other = await context.newPage();
    const resp = await other.goto(src);
    expect(resp!.status()).toBe(403);
    expect(resp!.headers()['content-type']).toMatch(/^text\/plain/);
    await other.close();
    expect(page.url(), '页面没有被带走').toBe(url);
    expect(popups.filter((u) => !u.startsWith(BASE_URL) && u !== 'about:blank'), '弹出的新页面').toEqual([]);

    // 把自己跳到外站：页面 CSP 的 frame-src 挡住，请求没有发出去。Chromium 把视图换成一张错误页，页面随即换回默认视图；
    // Firefox 直接不跳，视图还是原来那个、照样能用
    const violated = page.evaluate(() => new Promise<string>((done) => document.addEventListener('securitypolicyviolation', (e) => done(`${e.effectiveDirective} ${e.blockedURI}`))));
    await view.evaluate((to) => void (location.href = to), `${EVIL}/self`);
    expect(await violated).toMatch(/^frame-src .*evil\.example/);
    if (browserName === 'firefox') await expect(view.locator('#r')).toContainText('"origin":"null"');
    else {
      await expect(page.locator('.db-content .banner')).toContainText('自定义视图没有显示出来');
      await expect(page.locator('.db-says')).toBeVisible();
    }
    expect(hits, '发到外站的请求').toEqual([]);
    expect(page.url()).toBe(url);
  });
});

/** 没有人操作这么久以后再自己调 open：浏览器认「刚点过」的时间是 5 秒，Playwright 每次查页面在 Chromium 里也算一次操作。 */
const UNTOUCHED_MS = 7000;

const ASKED = '视图想打开东西，';
/**
 * 视图的每个「打开」请求到页面时，在控制台说一声：那一刻浏览器认不认「刚有人点过」（页面照它决定听不听）。
 * 打开页面之前调用；不去轮询页面，原因见 UNTOUCHED_MS。
 */
async function announceAsks(page: Page): Promise<void> {
  await page.addInitScript(
    ([type, asked]) => {
      if (window !== window.top) return;
      window.addEventListener('message', (e) => {
        if (e.data?.type === type && e.data.op === 'open') console.log(`${asked}${navigator.userActivation?.isActive === false ? '点击已经过期' : '刚有人点过'}`);
      });
    },
    [BRIDGE_TYPE, ASKED] as const,
  );
}

/** 点视图里的东西，等它的请求到页面；返回那一刻这次点击还算不算数。 */
async function ask(page: Page, touch: boolean, target: Locator): Promise<boolean> {
  const said = page.waitForEvent('console', { predicate: (m) => m.text().startsWith(ASKED), timeout: 30_000 });
  await press(touch, target);
  return (await said).text().endsWith('刚有人点过');
}

/**
 * 点视图里的东西，这次点击要算数。浏览器认「刚点过」只有 5 秒：CI 的 macOS 机器偶尔整个卡住 5 秒以上，请求到的时候点击已经过期，
 * 页面照规矩不理（见「点完 5 秒以上请求才到」那条检查）。只有这时才记一条、像人一样再点一次；点击算数时只点一次，没反应就是错。
 */
async function askInTime(page: Page, touch: boolean, target: Locator): Promise<void> {
  if (await ask(page, touch, target)) return;
  note(test.info(), '点击过期', `${target}：点完页面卡住了 5 秒以上，再点一次`);
  expect(await ask(page, touch, target), '再点一次，请求在 5 秒内到了页面').toBe(true);
}

/** 几个能点的地方；第一次画完过一会儿，没有人点就自己调一次 open。 */
const LINKS = {
  html: `<p id="n"></p>
<p><button data-open-project="photo-archive">项目</button> <button data-open-task="blog-toc">任务</button> <button data-open-page="photo-storage">页面</button></p>
<p><button data-open-project="nosuch">没有的项目</button> <button data-open-url="${EVIL}/leak">数据里没有的地址</button> <a href="${EVIL}/link">外站链接</a></p>
<p><button data-open-url="https://example.com/blog/toc">数据里有的地址</button></p>`,
  js: `const n = document.getElementById('n');
dashboard.onData((data) => { n.textContent = '有 ' + data.projects.length + ' 个项目'; });
setTimeout(() => {
  const active = navigator.userActivation?.isActive;
  dashboard.open({ project: 'photo-archive' });
  n.textContent = '自己调过 open 了，' + (active ? '刚有人操作过' : '没有人操作');
  console.log(n.textContent);
}, ${UNTOUCHED_MS});`,
};

test('视图里点项目、任务、页面跳到对应的地方；没人点就调用 open 不跳；数据里没有的外部地址不打开', async ({ page, context, touch, space }) => {
  const opened: string[] = [];
  for (const site of [EVIL, 'https://example.com']) {
    await context.route(`${site}/**`, (route) => {
      opened.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>外面的网页</h1>' });
    });
  }
  const storage = await space.publish(['---', 'title: 旧硬盘上的照片要不要删', 'summary: 选一个做法。', 'slug: photo-storage', '---', '', '## 背景', '', '正文。'].join('\n'));
  await putSnapshot(space, snapshot());
  await use(space, LINKS);

  await announceAsks(page);
  // 没有人点，视图自己调 open：不跳。它调过之前不能查页面（见 UNTOUCHED_MS），所以等它在控制台里说一声，不去轮询
  const called = page.waitForEvent('console', { predicate: (m) => m.text().startsWith('自己调过 open 了'), timeout: 40_000 });
  await openPage(page, root(space));
  await called;
  await page.waitForTimeout(500); // 要是真跳了，这时已经换过去了
  const view = await viewReady(page);
  await expect(view.locator('#n')).toHaveText('自己调过 open 了，没有人操作');
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(root(space));

  // 数据里没有的：点击算数也不动。两次请求之间页面至少隔 1 秒才理（frame.ts 的 REQUEST_GAP_MS），隔够了再点下一个，免得是被这条挡住的
  for (const name of ['没有的项目', '数据里没有的地址', '外站链接']) {
    await askInTime(page, touch, view.getByText(name, { exact: true }));
    await page.waitForTimeout(1100);
  }
  expect(new URL(page.url()).search).toBe('');
  expect(opened).toEqual([]);
  const [popup] = await Promise.all([context.waitForEvent('page', { timeout: 45_000 }), askInTime(page, touch, view.getByText('数据里有的地址'))]);
  await popup.waitForURL('https://example.com/blog/toc');
  expect(opened).toEqual(['https://example.com/blog/toc']);
  await popup.close();

  for (const [name, to] of [['项目', `${root(space)}?project=photo-archive`], ['任务', `${root(space)}?task=blog-toc`], ['页面', `/p/${storage.id}`]] as const) {
    const fresh = await openView(page, space);
    await askInTime(page, touch, fresh.getByRole('button', { name, exact: true }));
    await page.waitForURL(`**${to}`);
  }
});

test('点完 5 秒以上请求才到页面，点击过期了：不开新标签页；再点一次就打开', async ({ page, context, touch, space, size }) => {
  test.skip(size !== 'desktop' && size !== 'phone', '要真等 5 秒，和尺寸无关，只在电脑和手机上跑');
  const url = 'https://example.com/blog/toc';
  const opened: string[] = [];
  await context.route('https://example.com/**', (route) => {
    opened.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>外面的网页</h1>' });
  });
  await putSnapshot(space, snapshot());
  // 第一次点完过 5.5 秒才请页面打开，之后一点就请
  const js = `let wait = 5500;
document.querySelector('button').addEventListener('click', () => {
  setTimeout(() => dashboard.open({ url: '${url}' }), wait);
  wait = 0;
});`;
  await use(space, { html: '<button>打开</button>', js });
  await announceAsks(page);
  const view = await openView(page, space);
  const button = view.getByRole('button', { name: '打开' });

  expect(await ask(page, touch, button), '过了 5.5 秒，点击还算数').toBe(false);
  await page.waitForTimeout(1500); // 要是真开了，这时请求已经发出来了
  expect(opened).toEqual([]);
  expect(context.pages()).toHaveLength(1);

  const [popup] = await Promise.all([context.waitForEvent('page', { timeout: 45_000 }), askInTime(page, touch, button)]);
  await popup.waitForURL(url);
  expect(opened).toEqual([url]);
});

test.describe('坏模板', () => {
  const BAD = [
    { name: '语法错', js: 'dashboard.onData((data) => {', reason: /它的脚本出错了/ },
    { name: 'onData 里抛错', js: "dashboard.onData(() => { throw new Error('没有这个字段'); });", reason: /它的脚本出错了：「Error: 没有这个字段」/ },
    { name: '一直不画', js: 'dashboard.onData(() => new Promise(() => {}));', reason: /加载了但没有画出来/ },
  ];
  for (const { name, js, reason } of BAD) {
    test(`${name}：自动换回默认视图并说明原因；在管理里换回上一版就恢复`, async ({ page, touch, space }) => {
      await putSnapshot(space, snapshot());
      const good = await use(space, STARTER_TEMPLATE, '好的');
      const bad = await use(space, { html: '<p>坏的</p>', js }, name);
      await openPage(page, root(space));
      const banner = page.locator('.db-content .banner');
      await expect(banner).toContainText('自定义视图没有显示出来', { timeout: 20_000 });
      await expect(banner).toContainText(reason);
      await expect(page.locator('.db-says')).toContainText('2 件在做');
      await expect(page.locator('.tpl')).toHaveCount(0);
      expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);

      const dialog = await openManager(page, touch);
      await expect(dialog.locator('.tplm-now')).toContainText(`现在用的是第 ${bad} 版`);
      await press(touch, dialog.getByRole('button', { name: `用第 ${good} 版` }));
      await expect(dialog.locator('.tplm-now')).toContainText(`现在用的是第 ${good} 版`);
      await press(touch, dialog.getByRole('button', { name: '关闭' }));
      await expect((await viewReady(page)).locator('.project')).toHaveCount(3);
      await expect(banner).toHaveCount(0);
    });
  }
});

test('管理界面：新建、检查、保存、预览、启用、回退、回到默认视图，按钮一直看得见，不超出屏幕', async ({ page, touch, space }) => {
  await putSnapshot(space, snapshot());
  await openPage(page, root(space));
  const dialog = await openManager(page, touch);
  /** 弹窗在屏幕里、底部每个按钮点得到、没有横向溢出。 */
  const fits = async (what: string) => {
    await animationsDone(page, '.modal');
    const res = await page.evaluate(() => {
      const modal = document.querySelector('.modal')!;
      const r = modal.getBoundingClientRect();
      const hidden = [...modal.querySelectorAll('.modal-foot button:not(:disabled)')].filter((b) => !window.__ab.hits(b).ok).map((b) => b.textContent);
      return { out: [Math.min(0, r.left), Math.max(0, r.right - innerWidth), Math.min(0, r.top), Math.max(0, r.bottom - innerHeight)].map(Math.round), wide: modal.scrollWidth - modal.clientWidth, hidden };
    });
    expect(res, what).toEqual({ out: [0, 0, 0, 0], wide: 0, hidden: [] });
  };
  const go = (name: string | RegExp) => press(touch, dialog.getByRole('button', { name }));

  await fits('空列表');
  await go('从起步模板开始');
  const js = dialog.locator('label', { hasText: /^JS/ }).locator('textarea');
  const source = await js.inputValue();
  await js.fill(`${source}\nfetch('/api/web/session').catch(() => {});`);
  await go('检查');
  await expect(dialog.locator('.tplm-check.warnings')).toContainText('fetch');
  await expect(dialog.locator('.tplm-check')).toBeInViewport();
  await fits('有警告');

  // 写了一半要走：问一句，接着写内容还在
  await go('取消');
  await expect(dialog.locator('.tplm-leave')).toContainText('还没有保存');
  await fits('问要不要离开');
  await go('接着写');
  await js.fill(source);
  await dialog.getByLabel('备注（选填）').fill('第一次试');
  await go('检查');
  await expect(dialog.locator('.tplm-check.clean')).toContainText('没有发现问题');
  await go('保存');
  await expect(dialog.locator('.tplm-notice')).toHaveText('已存为第 1 版，还没有启用。');
  await expect((await viewReady(dialog)).locator('.project')).toHaveCount(3);
  await fits('预览');
  await go('用这一版');
  await expect(dialog.locator('.tplm-now')).toContainText('现在用的是第 1 版');
  await expect(dialog.locator('.tplm-row')).toContainText('第一次试');

  await go('复制第 1 版来改');
  await dialog.locator('label', { hasText: /^HTML/ }).locator('textarea').fill('<h1 id="second">第二版</h1><main id="projects"></main>');
  await go('保存');
  await expect((await viewReady(dialog)).locator('#second')).toBeVisible();
  await go('用这一版');
  await expect(dialog.locator('.tplm-now')).toContainText('现在用的是第 2 版');
  await fits('两版的列表');
  await go('关闭');
  await expect(dialog).toHaveCount(0);
  await expect((await viewReady(page)).locator('#second')).toBeVisible();

  await openManager(page, touch);
  await go('用第 1 版');
  await expect(dialog.locator('.tplm-now')).toContainText('现在用的是第 1 版');
  await go('关闭');
  await expect((await viewReady(page)).locator('#second')).toHaveCount(0);
  await openManager(page, touch);
  await go('回到默认视图');
  await expect(dialog.locator('.tplm-now')).toContainText('现在用的是默认视图');
  await go('关闭');
  await expect(page.locator('.db-says')).toBeVisible();
  await expect(tab(page, '自定义')).toHaveCount(0);
});

test('两处同时换：后来的那个收到提示、没有换成，列表已经是新的', async ({ page, context, touch, space }) => {
  await putSnapshot(space, snapshot());
  await use(space, STARTER_TEMPLATE, '一');
  await saveTemplate(space, { ...STARTER_TEMPLATE, html: '<h1>二</h1><main id="projects"></main>' }, '二');
  await saveTemplate(space, { ...STARTER_TEMPLATE, html: '<h1>三</h1><main id="projects"></main>' }, '三');
  const other = await context.newPage();
  const dialogs = [];
  for (const p of [page, other]) {
    await openPage(p, root(space));
    await expectVisible(p);
    const d = await openManager(p, touch);
    await expect(d.locator('.tplm-row')).toHaveCount(3);
    dialogs.push(d);
  }
  const [first, second] = dialogs as [Locator, Locator];
  await press(touch, second.getByRole('button', { name: '用第 2 版' }));
  await expect(second.locator('.tplm-now')).toContainText('现在用的是第 2 版');
  await page.bringToFront();
  await press(touch, first.getByRole('button', { name: '用第 3 版' }));
  await expect(first.locator('.tplm-notice')).toContainText('别处刚换过在用的版本，这次没有换');
  await expect(first.locator('.tplm-now')).toContainText('现在用的是第 2 版');
});

test('不超出屏幕，跟着整页滚动：窗口和内容一样高，里面没有滚动条', async ({ page, touch, space }) => {
  const data = snapshot();
  for (let i = 0; i < 24; i++) data.projects.push({ id: `p-${i}`, name: `第 ${i + 1} 个相册`, stage: '整理', summary: '按年份和地点重新排过，抽查了一遍，每一张都能打开。', next: '补上缺的说明。' });
  await putSnapshot(space, data);
  await use(space, STARTER_TEMPLATE);
  const view = await openView(page, space);
  await expect(view.locator('.project')).toHaveCount(27);
  await expect.poll(() => view.evaluate(() => document.documentElement.scrollHeight - innerHeight), { message: '视图里还有多少没露出来（px）' }).toBeLessThanOrEqual(1);
  expect(await view.evaluate(() => document.documentElement.scrollWidth - innerWidth), '视图里横向溢出（px）').toBeLessThanOrEqual(0);
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  const box = await page.locator('.tpl iframe').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: document.documentElement.clientWidth - r.right };
  });
  expect(Math.min(box.left, box.right), '左右都在屏幕里').toBeGreaterThanOrEqual(0);
  // 滚轮停在视图上面时，动的是整页（触屏尺寸没有滚轮）
  const room = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  expect(room, '内容比一屏长').toBeGreaterThan(100);
  if (!touch) {
    await page.mouse.move(page.viewportSize()!.width / 2, page.viewportSize()!.height / 2);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(90);
  }
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  await expect(view.locator('.project').last()).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.tpl-note')).toBeInViewport({ ratio: 1 });
});

/** 沙箱窗口的高度，和里面的内容实际多高。 */
async function heights(page: Page, view: Frame): Promise<{ frame: number; content: number }> {
  const frame = await page.locator('.tpl iframe').evaluate((el) => Math.round(el.getBoundingClientRect().height));
  return { frame, content: await view.evaluate(() => Math.round(document.body.getBoundingClientRect().height)) };
}

test('高度跟着内容走：一段接一段带动画地展开，展开完全部露出来，收起后跟着变矮', async ({ page, touch, space }) => {
  const [folds, tall] = [8, 360];
  await putSnapshot(space, snapshot());
  await use(space, {
    html: `<button id="toggle">展开、收起</button><p id="done">0</p>${'<section class="fold">一段内容</section>'.repeat(folds)}`,
    css: `body{margin:0}.fold{height:0;overflow:hidden;transition:height .3s linear}.fold.on{height:${tall}px}`,
    js: `const folds = [...document.querySelectorAll('.fold')];
const done = document.getElementById('done');
let on = false;
document.getElementById('toggle').addEventListener('click', async () => {
  on = !on;
  for (const f of folds) {
    f.classList.toggle('on', on);
    await new Promise((r) => f.addEventListener('transitionend', r, { once: true }));
  }
  done.textContent = String(Number(done.textContent) + 1);
});`,
  });
  const view = await openView(page, space);
  const settled = async (turn: number, what: string) => {
    await expect(view.locator('#done')).toHaveText(String(turn), { timeout: 15_000 });
    await expect
      .poll(async () => {
        const h = await heights(page, view);
        return Math.abs(h.frame - h.content);
      }, { message: `${what}以后，窗口和内容差多少（px，取整差 1 以内）` })
      .toBeLessThanOrEqual(1);
    return (await heights(page, view)).content;
  };
  await expect.poll(async () => (await heights(page, view)).frame).toBeLessThan(tall);
  for (const turn of [1, 3]) {
    await press(touch, view.locator('#toggle'));
    expect(await settled(turn, '展开')).toBeGreaterThanOrEqual(folds * tall);
    expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
    await press(touch, view.locator('#toggle'));
    expect(await settled(turn + 1, '收起')).toBeLessThan(tall);
  }
});

test('自己把自己撑高的样式（height: 110vh）：停在有限的高度，不会一直长下去', async ({ page, space }) => {
  await putSnapshot(space, snapshot());
  await use(space, { html: '<main>比窗口高一点</main>', css: 'body{margin:0}main{height:110vh}' });
  const view = await openView(page, space);
  // 停手看一次不到 1 秒：隔 2.5 秒两次一样，就是真的停了
  let last = -1;
  await expect
    .poll(async () => {
      const { frame } = await heights(page, view);
      const same = frame === last;
      last = frame;
      return same;
    }, { message: '高度停下来', intervals: [2500], timeout: 30_000 })
    .toBe(true);
  expect(last, '停在多高（px）').toBeLessThan(10_000);
  await expect(page.locator('.db-content .banner')).toHaveCount(0);
});
