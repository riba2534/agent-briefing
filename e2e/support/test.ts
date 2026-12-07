/**
 * 所有浏览器检查共用的 test：带上管理员会话、注入页面工具，提供打开批阅页、按坐标点击、记录滚动位置这些操作。
 *
 * 写新检查时注意（都踩过）：
 * - 量之前页面必须可见：无界面浏览器里页面可能是 document.visibilityState = 'hidden'，平滑滚动不执行、定时器被压慢，
 *   「跳题」「滑出」会假失败。openReview 里断言了一次；同一个测试里开第二个标签页后，先 bringToFront 再量。
 * - 量「点进去那一下页面动不动」时用 pressAt（按坐标点）：locator.click() 会先把元素滚进视口（也认 scroll-padding），
 *   对提交栏里的元素会让页面滚半屏，那一下不是用户操作。
 * - 站点的 CSP（style-src 'self'）会拦住注入的 <style>：不要用 page.addStyleTag，也不要靠注入样式改页面。
 * - 提交、先交几题之后要先找下一份，找完才关确认框（没有下一份时留在本页、出「批完了」、回到顶部）。页面上别的变化
 *   （例如「已交 N 题」的横幅）在交上去那一刻就出来了，只等它就按坐标点，会点在确认框的遮罩上：等确认框关掉、「批完了」出来再操作。
 */
import { test as base, errors, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { BASE_URL, createSpace, fixture, registerUser, session, type PageRef, type Session, type SpaceRef } from './api';
import { installFakeViewport, installProbe } from './in-page';

export { expect };
export type { Page, Locator };

export interface Options {
  /** 触屏尺寸：开触摸模拟，打开页面后先点一下空白处，让站点进入触屏输入方式（html[data-input="touch"]）。 */
  touch: boolean;
  /** 尺寸名（phone、ipad-mini、desktop、wide……），见 playwright.config.ts。 */
  size: string;
  /** 用新注册的账号（而不是共用的管理员）：结果和「这个人有哪些空间」有关的检查打开它，见 registerUser。 */
  ownAccount: boolean;
}

interface Fixtures {
  /** 这个测试用的会话：默认共用管理员，ownAccount 时是新注册的账号。浏览器和灌数据都用它。 */
  account: Session;
  /** 这个测试自己的空间（带 API key）。 */
  space: SpaceRef;
  /** 在自己的空间里发一份长页面（e2e/fixtures/long.md）。 */
  longPage: () => Promise<PageRef>;
}

export const test = base.extend<Options & Fixtures>({
  touch: [false, { option: true }],
  size: ['desktop', { option: true }],
  ownAccount: [false, { option: true }],
  baseURL: BASE_URL,
  account: async ({ ownAccount }, use) => {
    await use(ownAccount ? await registerUser() : session());
  },
  page: async ({ page, context, account }, use) => {
    const [name, ...rest] = account.cookie.split('=');
    await context.addCookies([{ name: name!, value: rest.join('='), url: BASE_URL, httpOnly: true }]);
    await page.addInitScript(installFakeViewport);
    await page.addInitScript(installProbe);
    await use(page);
  },
  space: async ({ account }, use, testInfo) => {
    await use(await createSpace(`e2e ${testInfo.project.name} ${testInfo.title}`.slice(0, 60), account));
  },
  longPage: async ({ space }, use) => {
    let n = 0;
    await use(() => space.publish(fixture('long.md', { slug: `e2e-long-${++n}` })));
  },
});

/** 断言页面处于可见状态（无界面浏览器里可能是 hidden，平滑滚动和定时器都不正常）。 */
export async function expectVisible(page: Page): Promise<void> {
  await page.bringToFront();
  await expect.poll(() => page.evaluate(() => document.visibilityState), { message: '页面不可见（visibilityState），量出来的滚动和计时都不可信' }).toBe('visible');
}

/**
 * 打开一个地址，等页面加载完（load）。
 * CI 的 macOS WebKit 偶尔把页面请求发出去以后一直等不到响应：同一时间服务照常应答别的检查，页面一片空白，trace 里这个请求没有响应，
 * 15 秒后 page.goto 超时。本机没复现出来；本机同一个 WebKit 常写下网络进程的 ExcUserFault 报告（didReceiveInvalidMessage），
 * 和 microsoft/playwright#42385 后面几条说的一样。所以 10 秒还没拿到响应时在测试结果上记一条、重新打开一次；第二次照常按 navigationTimeout 等。
 * 只重开这一次导航，检查本身不重试。
 */
export async function openPage(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url, { waitUntil: 'commit', timeout: 10_000 });
  } catch (err) {
    if (!(err instanceof errors.TimeoutError)) throw err;
    const t0 = Date.now();
    const healthz = await fetch(`${BASE_URL}/healthz`, { signal: AbortSignal.timeout(3000) }).then(
      (r) => String(r.status),
      (e: unknown) => String(e),
    );
    const msg = `${url} 10 秒没有响应（同一时间服务的 /healthz 返回 ${healthz}，用了 ${Date.now() - t0}ms），重新打开一次`;
    note(test.info(), '页面请求没有响应', msg);
    console.warn(`[页面请求没有响应] ${test.info().project.name} ${test.info().title}：${msg}`);
    await page.goto(url, { waitUntil: 'commit' });
  }
  await page.waitForLoadState('load');
}

/** 打开批阅页，等提交栏出来；触屏尺寸先点一下页面左边的空白，让站点按「最近一次是手指操作」进入触屏输入方式。 */
export async function openReview(page: Page, touch: boolean, pageId: string): Promise<void> {
  await openPage(page, `/p/${pageId}`);
  await page.locator('.dock .submit-bar').waitFor();
  await expectVisible(page);
  await page.waitForTimeout(300);
  const vp = page.viewportSize()!;
  if (touch) {
    await page.touchscreen.tap(3, Math.round(vp.height * 0.6));
    await page.waitForTimeout(150);
  }
  await expect(page.locator('html'), '输入方式').toHaveAttribute('data-input', touch ? 'touch' : 'mouse');
}

/** 等元素和它里面的动画（例如弹窗、底部面板滑进来）播完，再量位置或按坐标点它。 */
export async function animationsDone(page: Page, selector: string): Promise<void> {
  await page.locator(selector).first().evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))));
}

/** 按坐标点元素中心（触屏用 tap）。不用 locator.click()：它会先把元素滚进视口，那一下不是用户操作。 */
export async function pressAt(page: Page, touch: boolean, locator: Locator): Promise<void> {
  const b = await locator.boundingBox();
  if (!b) throw new Error(`元素不在页面上：${locator}`);
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

/** 普通的点：触屏 tap，鼠标 click（会自动滚进视口）。 */
export async function press(touch: boolean, locator: Locator): Promise<void> {
  if (touch) await locator.tap();
  else await locator.click();
}

export const scrollYOf = (page: Page) => page.evaluate(() => Math.round(window.scrollY * 10) / 10);

/**
 * 等程序滚动（跳题、跳批注的平滑滚动）落到位：先轮询到 measure() 的 ok 为真（最多 timeout），再等滚动停下，
 * 返回停下后的结果（调用方以它为准）。机器忙时平滑滚动可能晚几百毫秒才开始、中途还会卡一下，只看「停没停」不可靠。
 */
export async function waitLanded<T extends { ok: boolean }>(page: Page, measure: () => Promise<T>, timeout = 6000): Promise<T> {
  const deadline = Date.now() + timeout;
  let s = await measure();
  while (!s.ok && Date.now() < deadline) {
    await page.waitForTimeout(100);
    s = await measure();
  }
  await page.evaluate(() => window.__ab.settle());
  return measure();
}

/** 滚到页面 30% 处并等滚动停下。 */
export async function toMid(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo({ top: Math.round((document.documentElement.scrollHeight - innerHeight) * 0.3), behavior: 'instant' }));
  await page.evaluate(() => window.__ab.settle());
}

export interface StepResult {
  ok: boolean;
  detail: string;
  notes: string[];
}

/** 一步动作的结果：备注（例如「焦点不在总评框」，调用方决定算不算失败）；allowScroll 为真时这一步允许页面滚动。 */
export type StepOutcome = string | void | { note?: string; allowScroll?: boolean };

/**
 * 一串动作，每步之后记一次 scrollY，和上一步比；每一步都不动才算过（allowScroll 的那一步除外，见 moveFocus）。
 */
export async function steps(page: Page, list: [string, () => Promise<StepOutcome>][]): Promise<StepResult> {
  let prev = await scrollYOf(page);
  const y0 = prev;
  const parts: string[] = [];
  const notes: string[] = [];
  let ok = true;
  for (const [label, act] of list) {
    const out = await act();
    const { note, allowScroll } = typeof out === 'object' ? out : { note: out || undefined, allowScroll: false };
    if (note) notes.push(`${label}：${note}`);
    await page.waitForTimeout(80);
    const y = await scrollYOf(page);
    const moved = Math.abs(y - prev) > 1;
    if (moved && !allowScroll) ok = false;
    parts.push(`${note ? `${label}(${note})` : label} ${moved ? `→${y}${allowScroll ? '（被挡住的控件滚出来）' : ''}` : '不动'}`);
    prev = y;
  }
  return { ok, notes, detail: `起点 ${y0}；${parts.join('，')}` };
}

/**
 * 按一次 Tab（或 Shift+Tab）移动焦点。焦点落到的控件本来就完整露着时页面不该动；本来被挡住时允许滚动，但滚完必须露出来。
 */
export async function moveFocus(page: Page, key: string): Promise<{ note?: string; allowScroll?: boolean }> {
  await page.evaluate(() => {
    const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), textarea:not([disabled]), select, [tabindex]:not([tabindex="-1"])';
    const before = new WeakMap<Element, boolean>();
    for (const el of document.querySelectorAll(sel)) before.set(el, window.__ab.unobscured(el));
    (window as unknown as { __abBefore: WeakMap<Element, boolean> }).__abBefore = before;
  });
  await page.keyboard.press(key);
  await page.waitForTimeout(60);
  return page.evaluate(async () => {
    await window.__ab.settle();
    const el = document.activeElement;
    const was = el ? (window as unknown as { __abBefore: WeakMap<Element, boolean> }).__abBefore.get(el) : undefined;
    const now = !!el && window.__ab.unobscured(el);
    const name = el ? `${el.tagName.toLowerCase()}「${((el as HTMLElement).innerText || el.getAttribute('aria-label') || (el as HTMLInputElement).placeholder || '').trim().slice(0, 10)}」` : '无';
    if (was === false) return now ? { allowScroll: true } : { note: `焦点到了被挡住的 ${name}，没有滚出来`, allowScroll: true };
    return {};
  });
}

/** 把一项数据（不判定，只记录）挂到测试结果上，报告里能看到。 */
export function note(testInfo: TestInfo, type: string, description: string): void {
  testInfo.annotations.push({ type, description });
}

/** Tab 键：WebKit（Safari）默认 Tab 只停在文本框上，Option+Tab 才停在每个控件上。 */
export const tabKey = (browserName: string) => (browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
export const shiftTabKey = (browserName: string) => (browserName === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab');
