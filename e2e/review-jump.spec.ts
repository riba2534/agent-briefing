/**
 * 跳转的落点：点概要卡的题目、提交栏的「下一题」、快捷键 J/K、侧栏（触屏是批注面板）里的批注、键盘 Tab 到被挡住的选项之后，
 * 目标完整露在顶栏和提交栏之间（卡片比这段区域高时顶端对齐）。
 */
import { annotateBlock, fixture, type PageRef, type SpaceRef } from './support/api';
import { expect, openReview, pressAt, press, tabKey, test, waitLanded, type Page } from './support/test';

/**
 * 概要卡、「下一题」、J / K 在两种页面上各跑一遍：长页面（5 道题），以及同样的正文里夹着三道细项的页面（minor.md）：
 * 细项收成一行，不在概要卡的题目清单里，「下一题」、J / K 也跳过它们，只在 3 道主要的题之间走。
 * keys：从页头开始依次按的键和应该落到的题（J 去下一道没答的、必答优先，K 回上一题）。
 */
const VARIANTS: { name: string; cards: number; keys: [string, string][]; open: (longPage: () => Promise<PageRef>, space: SpaceRef) => Promise<PageRef> }[] = [
  { name: '', cards: 5, keys: [['j', 'storage'], ['j', 'retention'], ['j', 'when'], ['k', 'extra']], open: (longPage) => longPage() },
  {
    name: '（带细项）',
    cards: 3,
    keys: [['j', 'storage'], ['j', 'when'], ['k', 'notify']],
    open: (_longPage, space) => space.publish(fixture('minor.md', { slug: 'e2e-minor-jump' })),
  },
];

const decIds = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.doc .dec')].map((e) => e.id.slice(4)));
const cardState = (page: Page, id: string) => page.evaluate((i) => window.__ab.card(i), id);
const describe = (s: Awaited<ReturnType<typeof cardState>>) =>
  `卡片 ${s.top}–${s.bottom}（高 ${s.cardH}），顶栏下沿 ${s.bandTop}，提交栏上沿 ${s.limit}${s.coveredOpts ? `，被挡住的选项 ${s.coveredOpts}/${s.opts}` : ''}${s.over.length ? `，压着 ${s.over.join('、')}` : ''}`;

for (const v of VARIANTS) {
  test(`点概要卡的每一题、点提交栏的「下一题」，题目卡片落在顶栏和提交栏之间${v.name}`, async ({ page, touch, longPage, space }) => {
    const p = await v.open(longPage, space);
    await openReview(page, touch, p.id);
    const ids = await decIds(page);
    expect(ids.length).toBe(v.cards);
    await expect(page.locator('.overview .todo')).toHaveCount(v.cards);
    const fails: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.waitForTimeout(100);
      await press(touch, page.locator('.overview .todo').nth(i));
      const s = await waitLanded(page, () => cardState(page, ids[i]!));
      if (!s.ok) fails.push(`概要卡第 ${i + 1} 题：${describe(s)}`);
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.evaluate(() => window.__ab.frame());
    const next = page.locator('.dock .next-btn');
    await expect(next).toBeVisible();
    await pressAt(page, touch, next);
    const s = await waitLanded(page, () => cardState(page, ids[0]!));
    if (!s.ok) fails.push(`提交栏「下一题」：${describe(s)}`);
    expect(fails).toEqual([]);
  });

  test(`电脑：快捷键 J 去下一道没答的题、K 回上一题，落点在顶栏和提交栏之间${v.name}`, async ({ page, touch, longPage, space }) => {
    test.skip(touch, '快捷键只在键盘尺寸上检查');
    const p = await v.open(longPage, space);
    await openReview(page, touch, p.id);
    const fails: string[] = [];
    await page.locator('h1').click({ position: { x: 2, y: 2 } });
    for (const [key, id] of v.keys) {
      await page.keyboard.press(key);
      const s = await waitLanded(page, () => cardState(page, id));
      if (!s.ok) fails.push(`${key.toUpperCase()} 到 ${id}：${describe(s)}`);
    }
    expect(fails).toEqual([]);
  });
}

test('点侧栏（触屏是批注面板）里的批注，被批注的段落落在顶栏和提交栏之间', async ({ page, touch, longPage }) => {
  const p = await longPage();
  await openReview(page, touch, p.id);
  // 批注挂在页面靠后的几段上：从顶部跳过去要滚很远，落点正好在提交栏附近
  const blocks = await page.evaluate(() => [...document.querySelectorAll('.doc-body [data-block]')].map((e) => e.getAttribute('data-block')!).filter(Boolean));
  const picked = [blocks[1]!, blocks[Math.floor(blocks.length / 2)]!, blocks[blocks.length - 1]!];
  for (const b of picked) await annotateBlock(p, b, `整段批注〔${b}〕`);
  await openReview(page, touch, p.id);
  const fails: string[] = [];
  for (const [i, b] of picked.entries()) {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const annoBtn = page.locator('.dock .anno-btn');
    if (await annoBtn.isVisible()) {
      await press(touch, annoBtn);
      await page.locator('.r-side .anno-item').first().waitFor();
      await page.waitForTimeout(300);
    }
    const item = page.locator('.r-side .anno-item', { hasText: `整段批注〔${b}〕` });
    await item.scrollIntoViewIfNeeded();
    await press(touch, item.locator('.qt'));
    const st = await waitLanded(page, () =>
      page.evaluate((id) => {
        const el = document.querySelector(`.doc-body [data-block="${CSS.escape(id)}"]`)!;
        const r = window.__ab.rect(el);
        const clear = window.__ab.clear(el);
        const sheet = !!document.querySelector('.review-page.sheet-on');
        return { ok: clear && !sheet, top: Math.round(r.top), bottom: Math.round(r.bottom), bandTop: Math.round(window.__ab.bandTop(r)), bandBottom: Math.round(window.__ab.bandBottom(r)), sheet };
      }, b),
    );
    if (!st.ok) fails.push(`第 ${i + 1} 条批注（${b}）：段落 ${st.top}–${st.bottom}，可见区域 ${st.bandTop}–${st.bandBottom}${st.sheet ? '，批注面板没收起' : ''}`);
  }
  expect(fails).toEqual([]);
});

test('电脑：键盘 Tab 到被提交栏挡住的选项时，浏览器把它滚到提交栏上方', async ({ page, touch, browserName, longPage }) => {
  test.skip(touch, '键盘 Tab 只在键盘尺寸上检查');
  const p = await longPage();
  await openReview(page, touch, p.id);
  // 第 3 题是多选，每个选项都是一个 Tab 停靠点；第二个选项正好在提交栏后面，焦点先放在第一个选项上（不滚动）
  const before = await page.evaluate(async () => {
    const opts = document.querySelectorAll('.dec')[2]!.querySelectorAll('.opt');
    const bar = document.querySelector('.dock .submit-bar')!.getBoundingClientRect();
    window.scrollTo({ top: scrollY + opts[1]!.getBoundingClientRect().top - (bar.top + 10), behavior: 'instant' });
    await window.__ab.frame();
    opts[0]!.querySelector('input')!.focus({ preventScroll: true });
    return window.__ab.overlaps(window.__ab.rect(opts[1]!));
  });
  expect(before, 'Tab 之前第二个选项应该压在提交栏下面').not.toEqual([]);
  await page.keyboard.press(tabKey(browserName));
  // 站点在焦点到了之后的下一帧才把它滚出来（Safari 不认 scroll-padding，见 dock.ts 的 useRevealTabFocus）。
  // CI 的 macOS WebKit 忙的时候，那一帧要晚几百毫秒，只等 100ms 加 settle 会在滚动开始前就量。所以先等到位，再等滚动停下
  const after = await waitLanded(page, () =>
    page.evaluate(() => {
      const opt = document.querySelectorAll('.dec')[2]!.querySelectorAll('.opt')[1]!;
      const focused = opt.contains(document.activeElement);
      const over = window.__ab.overlaps(window.__ab.rect(opt));
      return { ok: focused && over.length === 0, focused, over };
    }),
  );
  expect({ focused: after.focused, over: after.over }).toEqual({ focused: true, over: [] });
});
