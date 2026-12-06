/**
 * 触屏上提交栏什么时候让开、贴在哪里：选字、点选段落、写批注的底部面板、在题目里打字、软键盘（模拟）、浏览器工具栏伸缩，
 * 以及所有尺寸上双指放大后提交栏回到文档流。
 * 软键盘、工具栏和缩放只能在桌面浏览器里模拟（替换 window.visualViewport，见 support/in-page.ts），不等于 iPadOS 真机。
 */
import { expect, openReview, test, type Page } from './support/test';

const bar = (page: Page) => page.evaluate(() => window.__ab.bar());

/** 选中正文里第一段较长的段落的一段文字，这段摆在屏幕中间偏下。 */
async function selectInParagraph(page: Page) {
  return page.evaluate(async () => {
    const p = [...document.querySelectorAll('.doc-body [data-block] p')].find((x) => !x.closest('.dec') && (x.textContent ?? '').length > 40)!;
    window.scrollTo({ top: scrollY + p.getBoundingClientRect().top - innerHeight * 0.55, behavior: 'instant' });
    await window.__ab.frame();
    const tn = [...p.childNodes].find((n) => n.nodeType === 3 && (n.textContent ?? '').length > 20)!;
    const range = document.createRange();
    range.setStart(tn, 2);
    range.setEnd(tn, 14);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
}

test.describe('触屏', () => {
  test.beforeEach(({ touch }) => test.skip(!touch, '只在触屏尺寸检查'));

  test('选中文字后出现选字入口、提交栏让开；点入口打开写批注的底部面板，提交栏仍让开', async ({ page, touch, longPage }) => {
    const p = await longPage();
    await openReview(page, touch, p.id);
    await selectInParagraph(page);
    const act = page.locator('.touch-act');
    await expect(act, '选字入口').toBeVisible();
    await page.waitForTimeout(300);
    expect((await bar(page)).visible, '选字时提交栏应该让开').toBe(false);
    const cover = await page.evaluate(() => window.__ab.cover());
    test.info().annotations.push({ type: '遮挡（选字时）', description: `${cover.px}px（${(cover.ratio * 100).toFixed(1)}%）：${cover.items.join('；')}` });

    await act.tap();
    await page.locator('.pop.as-sheet').waitFor();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.waitForTimeout(300);
    expect((await bar(page)).visible, '写批注的面板开着时提交栏应该让开').toBe(false);
    await page.locator('.pop.as-sheet button', { hasText: '取消' }).first().tap();
    await expect(page.locator('.pop.as-sheet')).toHaveCount(0);
  });

  test('点选一段正文后出现整段批注的入口、提交栏让开', async ({ page, touch, longPage }) => {
    const p = await longPage();
    await openReview(page, touch, p.id);
    const pick = await page.evaluate(async () => {
      const p = [...document.querySelectorAll('.doc-body [data-block] p')].find((x) => !x.closest('.dec') && (x.textContent ?? '').length > 40)!;
      window.scrollTo({ top: scrollY + p.getBoundingClientRect().top - innerHeight * 0.4, behavior: 'instant' });
      await window.__ab.frame();
      const r = p.getBoundingClientRect();
      return { x: Math.round(r.left + 30), y: Math.round(r.top + 8) };
    });
    await page.touchscreen.tap(pick.x, pick.y);
    await expect(page.locator('.touch-act'), '整段批注的入口').toBeVisible();
    await page.waitForTimeout(300);
    expect((await bar(page)).visible, '点选段落后提交栏应该让开').toBe(false);
  });

  test('在题目的填空里打字时提交栏让开；软键盘弹出、键盘开着滚动页面时也一直让开', async ({ page, touch, longPage }) => {
    const p = await longPage();
    await openReview(page, touch, p.id);
    const ta = page.locator('.dec .opts textarea').first();
    await ta.scrollIntoViewIfNeeded();
    await ta.tap();
    await page.waitForTimeout(500);
    expect((await bar(page)).visible, '在题目里打字（外接键盘）时提交栏应该让开').toBe(false);

    const kb = Math.round(page.viewportSize()!.height * 0.36);
    const seen: string[] = [];
    for (const off of [0, Math.round(kb * 0.5), kb - 60, kb]) {
      await page.evaluate(([k, o]) => window.__vv({ kb: k, offsetTop: o }), [kb, off]);
      await page.waitForTimeout(120);
      const b = await bar(page);
      if (b.visible || !b.kb) seen.push(`键盘 ${kb}px、offsetTop ${off}：${b.visible ? '提交栏出现了' : ''}${b.kb ? '' : '没判为键盘'}`);
    }
    expect(seen).toEqual([]);
  });

  test('焦点在总评里时，提交栏贴在软键盘上方，键盘开着滚动页面时跟着可视视口底边走', async ({ page, touch, longPage }) => {
    const p = await longPage();
    await openReview(page, touch, p.id);
    const toggle = page.locator('.dock .comment-toggle');
    if (await toggle.isVisible()) await toggle.tap();
    else await page.locator('.dock input.comment').tap();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.activeElement?.classList.contains('comment')), '焦点在总评框').toBe(true);
    const kb = Math.round(page.viewportSize()!.height * 0.36);
    const bad: string[] = [];
    for (const off of [0, Math.round(kb * 0.5), kb - 60, kb]) {
      await page.evaluate(([k, o]) => window.__vv({ kb: k, offsetTop: o }), [kb, off]);
      await page.waitForTimeout(120);
      const b = await bar(page);
      const ok = b.visible && b.bottom <= b.vvBottom + 1 && b.bottom >= b.vvBottom - 24 && b.top >= b.vvTop && !!b.kb;
      if (!ok) bad.push(`offsetTop ${off}：提交栏 ${b.top}–${b.bottom}${b.visible ? '' : '（隐藏）'}，可视视口 ${b.vvTop}–${b.vvBottom}${b.kb ? '' : '，没判为键盘'}`);
    }
    expect(bad).toEqual([]);
  });

  test('浏览器工具栏伸缩：可视视口少 70px 不当成键盘；视口高度变化时提交栏一直贴底', async ({ page, touch, longPage }) => {
    const p = await longPage();
    await openReview(page, touch, p.id);
    const toggle = page.locator('.dock .comment-toggle');
    if (await toggle.isVisible()) await toggle.tap();
    else await page.locator('.dock input.comment').tap();
    await page.waitForTimeout(300);
    await page.evaluate(() => window.__vv({ kb: 70, offsetTop: 0 }));
    await page.waitForTimeout(120);
    expect((await bar(page)).kb, '可视视口少 70px（工具栏级别）不算键盘').toBeNull();
    await page.evaluate(() => window.__vvReset());
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.waitForTimeout(400);
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight * 0.4, behavior: 'instant' }));
    const vp = page.viewportSize()!;
    const seq: { h: number; gap: number; kb: string | null }[] = [];
    for (const h of [vp.height + 64, vp.height - 40, vp.height]) {
      await page.setViewportSize({ width: vp.width, height: h });
      await page.waitForTimeout(250);
      const b = await bar(page);
      seq.push({ h, gap: b.innerHeight - b.bottom, kb: b.kb });
    }
    expect(new Set(seq.map((s) => s.gap)).size, `提交栏离底边的距离：${seq.map((s) => `${s.h}→${s.gap}px`).join('，')}`).toBe(1);
    expect(seq.filter((s) => s.kb)).toEqual([]);
  });
});

test('双指放大后提交栏不再悬浮，缩回后恢复', async ({ page, touch, browserName, context, longPage }) => {
  const p = await longPage();
  await openReview(page, touch, p.id);
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight * 0.3, behavior: 'instant' }));
  let zoomed: string;
  if (browserName === 'chromium') {
    // Chromium 用真实的页面缩放
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await page.waitForTimeout(400);
    zoomed = (await bar(page)).dockPos;
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  } else {
    await page.evaluate(() => window.__vv({ scale: 2 }));
    await page.waitForTimeout(200);
    zoomed = (await bar(page)).dockPos;
    await page.evaluate(() => window.__vvReset());
  }
  await page.waitForTimeout(300);
  const back = (await bar(page)).dockPos;
  expect({ zoomed, back }).toEqual({ zoomed: expect.not.stringMatching(/sticky/), back: 'sticky' });
});
