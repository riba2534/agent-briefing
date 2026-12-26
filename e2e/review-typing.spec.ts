/**
 * 输入和聚焦时页面不跟着滚（PR #10 那一类）：在正文、提交栏、侧栏（触屏是批注面板）、写批注浮层里的输入框点进去、打字、
 * Tab 进出，页面的 scrollY 不变；焦点移到本来被挡住的控件时允许滚动，但滚完要露出来。
 * 每一步都和上一步比 scrollY，差超过 1px 算动了。点击一律按坐标点（pressAt），见 support/test.ts 的说明。
 */
import { annotateBlock, type PageRef } from './support/api';
import { animationsDone, expect, moveFocus, note, openReview, press, pressAt, scrollYOf, shiftTabKey, steps, tabKey, test, toMid, type Locator, type Page } from './support/test';

/** 长页面加 9 条整段批注（撑高侧栏，「要求修改」也不用再写总评）。 */
async function annotatedPage(page: Page, longPage: () => Promise<PageRef>, touch: boolean): Promise<PageRef> {
  const p = await longPage();
  await openReview(page, touch, p.id);
  const blocks = await page.evaluate(() => [...document.querySelectorAll('.doc-body [data-block]')].map((e) => e.getAttribute('data-block')!).filter(Boolean));
  for (const b of blocks.slice(0, 9)) await annotateBlock(p, b, `整段批注 ${b}：这一条写得长一些，用来撑高侧栏`);
  await openReview(page, touch, p.id);
  return p;
}

/** 光标到行首、行尾：macOS 上 Home/End 是翻页，要用 Cmd+方向键。 */
const LINE_ENDS = process.platform === 'darwin' ? ['Meta+ArrowLeft', 'Meta+ArrowRight'] : ['Home', 'End'];

/** 等到 check() 为真（最多 3 秒：CI 的 macOS WebKit 上点下去到焦点进去、面板打开要几百毫秒），返回最后一次的结果。 */
async function until(page: Page, check: () => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    if (await check()) return true;
    await page.waitForTimeout(50);
  }
  return check();
}

/** 按坐标点进输入框，确认焦点真的进去了。 */
async function tapInto(page: Page, touch: boolean, el: Locator): Promise<string> {
  await pressAt(page, touch, el);
  return (await until(page, () => el.evaluate((e) => e === document.activeElement))) ? '' : '焦点没进输入框';
}

/** 打开批注面板（触屏尺寸；电脑上侧栏一直在）：等面板滑上来停下。 */
async function openSheet(page: Page, touch: boolean): Promise<void> {
  const annoBtn = page.locator('.dock .anno-btn');
  if (!(await annoBtn.isVisible())) return;
  await press(touch, annoBtn);
  await page.locator('.review-page.sheet-on .r-side').waitFor();
  await animationsDone(page, '.review-page.sheet-on .r-side');
}

const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

/** 点进总评框（窄的触屏尺寸上总评收在「总评」按钮后面）。 */
async function focusComment(page: Page, touch: boolean): Promise<string> {
  const toggle = page.locator('.dock .comment-toggle');
  if (await toggle.isVisible()) await pressAt(page, touch, toggle);
  else await pressAt(page, touch, page.locator('.dock input.comment'));
  const ok = await until(page, () => page.evaluate(() => !!document.activeElement?.classList.contains('comment')));
  // 焦点进去以后页面要是会动，就在这时候动：等滚动停下再交给调用方量
  await page.evaluate(() => window.__ab.settle());
  return ok ? '' : '焦点不在总评框';
}

function expectStill(r: { ok: boolean; detail: string; notes: string[] }, what: string) {
  expect(r.notes, `${what}：${r.detail}`).toEqual([]);
  expect(r.ok, `${what}：${r.detail}`).toBe(true);
}

test('每个输入框：点进去、打几个字、Tab 出去再 Shift+Tab 回来，页面不动（焦点到被挡住的控件时除外）', async ({ page, touch, browserName, longPage }) => {
  await annotatedPage(page, longPage, touch);
  const tab = tabKey(browserName);
  const shiftTab = shiftTabKey(browserName);
  // 正文里的输入框都摆出来：选「其他」出现补充框，展开一道题的备注
  // 触屏尺寸上一律用 tap：用鼠标点一下站点就切回鼠标输入方式，排版跟着变
  await press(touch, page.locator('.dec .opt', { hasText: '其他' }).first());
  await press(touch, page.locator('.dec .dec-foot button', { hasText: '备注' }).first());
  await blur(page);
  await page.waitForTimeout(200);

  const inputs = page.locator('.doc-body :is(textarea, input.input):not([disabled])');
  const n = await inputs.count();
  expect(n, '正文里的输入框（填空、「其他」、备注）').toBeGreaterThanOrEqual(3);
  const results: string[] = [];
  const check = async (what: string, focus: () => Promise<string | void>) => {
    const r = await steps(page, [
      ['点进去', focus],
      ['打字', async () => void (await page.keyboard.type('abc 你好', { delay: 30 }))],
      ['Tab 出去', () => moveFocus(page, tab)],
      ['Shift+Tab 回来', () => moveFocus(page, shiftTab)],
    ]);
    if (!r.ok || r.notes.length) results.push(`${what}：${r.detail}`);
    await blur(page);
    await page.waitForTimeout(300);
  };

  for (let i = 0; i < n; i++) {
    const el = inputs.nth(i);
    // 摆在没被挡住的区域中间
    await el.evaluate(async (e) => {
      const r = e.getBoundingClientRect();
      const top = window.__ab.bandTop(window.__ab.rect(e));
      const bottom = window.__ab.bandBottom(window.__ab.rect(e));
      window.scrollTo({ top: scrollY + r.top - (top + (bottom - top - r.height) / 2), behavior: 'instant' });
      await window.__ab.settle();
    });
    const label = await el.evaluate((e) => e.getAttribute('aria-label') || (e as HTMLInputElement).placeholder || e.className);
    await check(`正文「${label}」`, () => tapInto(page, touch, el));
  }

  await toMid(page);
  await check('提交栏的总评框', () => focusComment(page, touch));

  // 侧栏（触屏是批注面板）里编辑最后一条批注
  await toMid(page);
  await openSheet(page, touch);
  await page.evaluate(async () => {
    const s = document.querySelector('.r-side')!;
    s.scrollTop = s.scrollHeight;
    await window.__ab.frame();
  });
  await pressAt(page, touch, page.locator('.r-side .anno-item').last().locator('button', { hasText: '编辑' }));
  await page.locator('.r-side .anno-item.editing textarea').waitFor();
  await check('侧栏里编辑批注', () => tapInto(page, touch, page.locator('.r-side .anno-item.editing textarea')));
  await page.keyboard.press('Escape');
  if (touch && (await page.locator('.r-side .sheet-close').isVisible())) await pressAt(page, touch, page.locator('.r-side .sheet-close'));
  await page.locator('.review-page.sheet-on').waitFor({ state: 'detached' });
  await page.evaluate(() => window.__ab.settle());

  // 选字后写批注的浮层（电脑）或底部面板（触屏）
  await toMid(page);
  await selectText(page, touch);
  await expect(page.locator('.pop textarea')).toBeVisible();
  await check('写批注的浮层', () => tapInto(page, touch, page.locator('.pop textarea')));

  expect(results).toEqual([]);
});

/** 选中正文第二段较长的段落里的一段文字（放在屏幕下方），打开写批注的浮层；返回打开那一下页面滚了多少。 */
async function selectText(page: Page, touch: boolean): Promise<number> {
  const pos = await page.evaluate(async () => {
    const p = [...document.querySelectorAll('.doc-body [data-block] p')].filter((x) => !x.closest('.dec') && (x.textContent ?? '').length > 30)[1]!;
    window.scrollTo({ top: scrollY + p.getBoundingClientRect().top - innerHeight * 0.78, behavior: 'instant' });
    await window.__ab.frame();
    const tn = [...p.childNodes].find((n) => n.nodeType === 3 && (n.textContent ?? '').length > 20)!;
    const range = document.createRange();
    range.setStart(tn, 2);
    range.setEnd(tn, 12);
    const rr = range.getBoundingClientRect();
    return { x1: rr.left + 2, x2: rr.right - 2, y: rr.top + rr.height / 2 };
  });
  if (touch) {
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('.doc-body [data-block] p')].filter((x) => !x.closest('.dec') && (x.textContent ?? '').length > 30)[1]!;
      const tn = [...p.childNodes].find((n) => n.nodeType === 3 && (n.textContent ?? '').length > 20)!;
      const range = document.createRange();
      range.setStart(tn, 2);
      range.setEnd(tn, 12);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await page.locator('.touch-act').waitFor();
    await animationsDone(page, '.touch-act');
    await pressAt(page, touch, page.locator('.touch-act'));
    await page.locator('.pop textarea').waitFor();
    await animationsDone(page, '.pop');
    return 0;
  }
  await page.mouse.move(pos.x1, pos.y);
  await page.mouse.down();
  await page.mouse.move(pos.x2, pos.y, { steps: 5 });
  await page.mouse.up();
  await page.locator('.sel-btn').waitFor();
  await animationsDone(page, '.sel-btn');
  const y0 = await scrollYOf(page);
  await pressAt(page, touch, page.locator('.sel-btn'));
  await page.locator('.pop textarea').waitFor();
  await animationsDone(page, '.pop');
  await page.waitForTimeout(200);
  return (await scrollYOf(page)) - y0;
}

/** PR #10 的 still-* 检查。 */
test.describe('焦点在不随正文滚动的地方时页面不跟着滚', () => {
  test('点进总评框（触屏点「总评」），页面不动', async ({ page, touch, longPage }) => {
    await annotatedPage(page, longPage, touch);
    await toMid(page);
    const r = await steps(page, [[touch ? '点「总评」' : '点总评框', () => focusComment(page, touch)]]);
    expectStill(r, '点进总评框');
  });

  test('从正文 Tab 进提交栏、Tab 到总评框，页面不动；Shift+Tab 回正文，回到的控件不被提交栏挡住', async ({ page, touch, browserName, longPage }) => {
    await annotatedPage(page, longPage, touch);
    await toMid(page);
    const tab = tabKey(browserName);
    await page.evaluate(() => {
      const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), textarea:not([disabled]), select, [tabindex]:not([tabindex="-1"])';
      const all = [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
      const i = all.findIndex((e) => e.closest('.dock'));
      all[i - 1]!.focus({ preventScroll: true });
    });
    const list: [string, () => Promise<string>][] = [
      [
        `${tab} 进提交栏`,
        async () => {
          await page.keyboard.press(tab);
          return page.evaluate(() => (document.activeElement?.closest('.dock') ? '' : '焦点没进提交栏'));
        },
      ],
    ];
    // 窄的尺寸上总评框收在「总评」按钮后面，Tab 到不了
    if (await page.locator('.dock input.comment').isVisible()) {
      list.push([
        'Tab 到总评框',
        async () => {
          for (let i = 0; i < 6; i++) {
            if (await page.evaluate(() => document.activeElement?.classList.contains('comment'))) return '';
            await page.keyboard.press('Tab');
            await page.waitForTimeout(40);
          }
          return page.evaluate(() => (document.activeElement?.classList.contains('comment') ? '' : '焦点不在总评框'));
        },
      ]);
    }
    const r = await steps(page, list);
    // Shift+Tab 回到提交栏前面的控件：它要露在提交栏上方（让位恢复了）
    await page.evaluate(() => {
      const first = [...document.querySelectorAll<HTMLElement>('.dock button, .dock input')].find((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')!;
      first.focus({ preventScroll: true });
    });
    await page.keyboard.press(shiftTabKey(browserName));
    await page.waitForTimeout(100);
    const back = await page.evaluate(async () => {
      await window.__ab.settle();
      const el = document.activeElement!;
      const target = el.closest('.opt') ?? el;
      return { inDoc: !!el.closest('.review-main') && !el.closest('.dock'), what: el.className || el.tagName, over: window.__ab.overlaps(window.__ab.rect(target)) };
    });
    expectStill(r, 'Tab 进提交栏');
    expect(back, 'Shift+Tab 回到正文的控件').toMatchObject({ inDoc: true, over: [] });
  });

  test('在总评框里逐个敲字、长按、退格、方向键、全选、复制粘贴、撤销、超出宽度、中文输入法，页面都不动', async ({ page, touch, browserName, context, longPage }) => {
    await annotatedPage(page, longPage, touch);
    await toMid(page);
    const cdp = browserName === 'chromium' ? await context.newCDPSession(page) : null;
    const val = () => page.evaluate(() => document.querySelector<HTMLInputElement>('.dock input.comment')!.value);
    const mod = 'ControlOrMeta';
    expect(await focusComment(page, touch)).toBe('');
    const r = await steps(page, [
      ['逐个敲字', async () => { for (const ch of 'dddddd') { await page.keyboard.type(ch); await page.waitForTimeout(50); } }],
      ['长按', async () => { for (let i = 0; i < 30; i++) await page.keyboard.down('d'); await page.keyboard.up('d'); }],
      ['退格', async () => { for (let i = 0; i < 8; i++) await page.keyboard.press('Backspace'); }],
      ['方向键', async () => { for (const k of ['ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowRight', ...LINE_ENDS, 'Shift+ArrowLeft', 'ArrowRight']) await page.keyboard.press(k); }],
      ['全选', async () => { await page.keyboard.press(`${mod}+A`); return page.evaluate(() => { const c = document.activeElement as HTMLInputElement; return c.selectionStart === 0 && c.selectionEnd === c.value.length ? '' : '没全选'; }); }],
      ['复制粘贴', async () => { const before = (await val()).length; await page.keyboard.press(`${mod}+C`); await page.keyboard.press('ArrowRight'); await page.keyboard.press(`${mod}+V`); return (await val()).length > before ? '' : '粘贴没生效'; }],
      ['撤销', async () => { const before = await val(); await page.keyboard.press(`${mod}+Z`); return (await val()) !== before ? '' : '撤销没生效'; }],
      ['超出宽度继续输入', async () => { await page.keyboard.type('这是一段很长的总评，用来检查文字超过输入框宽度以后继续输入页面会不会跟着滚动'.repeat(3), { delay: 5 }); return page.evaluate(() => { const c = document.activeElement as HTMLInputElement; return c.scrollWidth > c.clientWidth ? '' : '没超出宽度'; }); }],
      ['中文输入法', async () => {
        if (cdp) {
          // Chromium 走真实的组字流程：拼音逐个字母组字，再选词上屏；WebKit、Firefox 只能模拟上屏
          for (const t of ['n', 'ni', 'ni h', 'ni ha', 'ni hao']) await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
          await cdp.send('Input.insertText', { text: '你好' });
        } else {
          await page.keyboard.insertText('你好');
        }
        return (await val()).endsWith('你好') ? '' : '没上屏';
      }],
    ]);
    expectStill(r, '总评框里输入');
  });
});

test('在侧栏（触屏是批注面板）里编辑一条批注并打字，页面不动', async ({ page, touch, longPage }) => {
  await annotatedPage(page, longPage, touch);
  await toMid(page);
  await openSheet(page, touch);
  await page.evaluate(async () => {
    const s = document.querySelector('.r-side')!;
    s.scrollTop = s.scrollHeight;
    await window.__ab.settle();
  });
  const r = await steps(page, [
    ['点「编辑」', async () => {
      await pressAt(page, touch, page.locator('.r-side .anno-item').last().locator('button', { hasText: '编辑' }));
      await page.locator('.r-side .anno-item.editing textarea').waitFor();
    }],
    ['点进输入框', async () => {
      if (!(await page.evaluate(() => !!document.activeElement?.closest('.r-side .anno-item.editing')))) await pressAt(page, touch, page.locator('.r-side .anno-item.editing textarea'));
      return (await until(page, () => page.evaluate(() => !!document.activeElement?.closest('.r-side')))) ? '' : '焦点不在侧栏';
    }],
    ['打字', async () => void (await page.keyboard.type('侧栏里改批注 abc', { delay: 40 }))],
  ]);
  expectStill(r, '侧栏里编辑批注');
});

test('选字后写批注（电脑是跟着正文的浮层，触屏是底部面板），打开和打字时页面都不动', async ({ page, touch, longPage }) => {
  await annotatedPage(page, longPage, touch);
  await toMid(page);
  const opened = await selectText(page, touch);
  // 浮层画在提交栏上面，打开时不该为了提交栏多滚
  expect(Math.abs(opened), `打开浮层时滚了 ${opened}px`).toBeLessThanOrEqual(1);
  if (!(await page.evaluate(() => !!document.activeElement?.closest('.pop')))) await pressAt(page, touch, page.locator('.pop textarea'));
  await until(page, () => page.evaluate(() => !!document.activeElement?.closest('.pop')));
  await page.evaluate(() => window.__ab.settle());
  const r = await steps(page, [
    ['打字', async () => void (await page.keyboard.type('写一条批注 abc', { delay: 40 }))],
    ['退格', async () => { for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace'); }],
  ]);
  expectStill(r, '写批注');
});

test('打开确认提交的弹窗、在弹窗里 Tab，页面不动', async ({ page, touch, browserName, longPage }) => {
  await annotatedPage(page, longPage, touch);
  await toMid(page);
  const tab = tabKey(browserName);
  const r = await steps(page, [
    ['点「要求修改」', async () => {
      await pressAt(page, touch, page.locator('.dock .btns .btn.warn'));
      if (!(await until(page, async () => (await page.locator('.modal').count()) > 0))) return '弹窗没打开';
      await animationsDone(page, '.modal');
      return '';
    }],
    ['弹窗里 Tab', async () => { for (let i = 0; i < 3; i++) { await page.keyboard.press(tab); await page.waitForTimeout(60); } return page.evaluate(() => (document.activeElement?.closest('.modal') ? '' : '焦点跑出弹窗')); }],
  ]);
  expectStill(r, '确认弹窗');
});

test('矮窗口（高 420）里打开顶栏的「切换空间」菜单、Tab 过每一项，页面不动', async ({ page, touch, browserName, longPage }) => {
  // 菜单要够长：多建几个空间
  const { web } = await import('./support/api');
  for (let i = 0; i < 8; i++) await web('POST', '/spaces', { name: `菜单撑长 ${i + 1}` });
  await annotatedPage(page, longPage, touch);
  const vp = page.viewportSize()!;
  await page.setViewportSize({ width: vp.width, height: 420 });
  await page.waitForTimeout(300);
  await toMid(page);
  const tab = tabKey(browserName);
  const r = await steps(page, [
    ['打开菜单', async () => {
      await pressAt(page, touch, page.locator('.topbar .space-switch'));
      if (!(await until(page, async () => (await page.locator('.space-menu').count()) > 0))) return '菜单没打开';
      await animationsDone(page, '.space-menu');
      // 空间列表是打开以后才去取的：没到之前菜单里没有几项，再按 Tab 焦点就出了菜单，页面跟着滚
      if (!(await until(page, async () => (await page.locator('.space-menu .menu-scroll .menu-item').count()) > 8))) return '空间列表没出来';
      return '';
    }],
    ['Tab 过菜单项', async () => {
      let inMenu = 0;
      for (let i = 0; i < 9; i++) {
        await page.keyboard.press(tab);
        await page.waitForTimeout(60);
        if (await page.evaluate(() => !!document.activeElement?.closest('.space-menu'))) inMenu++;
      }
      return inMenu > 0 ? '' : '焦点没进菜单';
    }],
  ]);
  expectStill(r, '顶栏菜单');
});

test('电脑（只记数据）：确认弹窗关掉、焦点回到提交栏的按钮后，PageDown 一次翻多少', async ({ page, touch, longPage }, testInfo) => {
  test.skip(touch, '只在键盘尺寸记录');
  await annotatedPage(page, longPage, touch);
  const pageDown = async () => {
    await toMid(page);
    const y0 = await scrollYOf(page);
    await page.keyboard.press('PageDown');
    await page.evaluate(() => window.__ab.settle());
    return Math.round((await scrollYOf(page)) - y0);
  };
  await page.mouse.click(5, 450);
  const d0 = await pageDown();
  await toMid(page);
  await pressAt(page, touch, page.locator('.dock .btns .btn.warn'));
  await page.locator('.modal').waitFor();
  await pressAt(page, touch, page.locator('.modal button', { hasText: '再看看' }).first());
  await page.locator('.modal').waitFor({ state: 'detached' });
  await page.evaluate(() => window.__ab.settle());
  const where = await page.evaluate(() => (document.activeElement?.closest('.dock') ? `提交栏的「${(document.activeElement as HTMLElement).innerText.trim()}」` : (document.activeElement?.tagName ?? '无')));
  const d1 = await pageDown();
  note(testInfo, 'PageDown', `焦点在正文时 ${d0}px；关掉确认弹窗、焦点在${where}时 ${d1}px`);
});
