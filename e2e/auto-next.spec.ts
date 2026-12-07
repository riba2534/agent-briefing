/**
 * 提交批阅后自动进入下一份（PR #9）：连着批完一个空间、页头下的提示、焦点和滚动、「返回查看」和后退、不该跳的情况、
 * 跳过打不开的、找下一份太慢、提示的停留时间。
 * 连批走所有尺寸；只和逻辑、计时有关的（提交失败、跳过、计时）只在电脑和手机上跑，三种引擎都跑。
 */
import { createSpace, web, type Session, type SpaceRef } from './support/api';
import { expect, expectVisible, press, test, waitLanded, type Page } from './support/test';

// 「批完了」会列出这个人别的空间：用自己注册的账号，不受并行的其他测试建的空间影响
test.use({ ownAccount: true });

const filler = Array.from({ length: 14 }, (_, i) => `第 ${i + 1} 段：这里是一段用来把页面撑长的正文，看看提交后的页面是不是从顶部开始，提示条会不会盖住内容。`).join('\n\n');
function md(slug: string, title: string, extra = ''): string {
  return `---\ntitle: ${title}\nsummary: ${title} 的摘要。\nslug: ${slug}\n---\n\n## 背景\n${filler}\n${extra}\n## 需要你决定\n\`\`\`decision\nid: pick\nquestion: 选哪个？\ntype: single\noptions: [甲, 乙]\nrecommended: 甲\n\`\`\`\n`;
}

interface Seeded {
  space: SpaceRef;
  pages: { id: string; title: string; slug: string }[];
}

/**
 * 建一个空间，发几份待批阅。待处理最早来的在前，这里从最后一个标题倒着发：最后一个标题最先发、排在队首，
 * pages 按 titles 的顺序返回（pages 最后一项是第一份）。
 */
async function seed(account: Session, name: string, titles: string[]): Promise<Seeded> {
  const space = await createSpace(name, account);
  const pages: Seeded['pages'] = [];
  for (const [i, title] of [...titles.entries()].reverse()) {
    const slug = `p-${i}`;
    const p = await space.publish(md(slug, title));
    pages[i] = { id: p.id, title, slug };
    // 列表按发布时间排序，隔开一点保证顺序确定
    await new Promise((r) => setTimeout(r, 15));
  }
  return { space, pages };
}

const uniq = (testInfo: { project: { name: string }; testId: string }) => `${testInfo.project.name} ${testInfo.testId.slice(0, 6)}`;

async function answer(page: Page, touch: boolean, label: string) {
  await press(touch, page.locator('.dec .opt', { hasText: label }).first());
}

async function fillComment(page: Page, touch: boolean, text: string) {
  const input = page.locator('.dock input.comment');
  if (!(await input.isVisible())) await press(touch, page.locator('.dock .comment-toggle'));
  await input.fill(text);
  // 让总评框失焦（平板、手机上会收起）
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** 点结论按钮、在确认弹窗里确认。keyboard 为真时全程用键盘：焦点到结论按钮回车，弹窗里 Tab 到「确认提交」回车。 */
async function submit(page: Page, touch: boolean, verdict: string, { keyboard = false } = {}) {
  const btn = page.getByRole('button', { name: verdict, exact: true });
  if (keyboard) {
    await btn.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').waitFor();
    const onConfirm = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText?.trim() === '确认提交');
    for (let i = 0; i < 6 && !(await onConfirm()); i++) await page.keyboard.press('Tab');
    // Safari 默认 Tab 不经过按钮（系统没开「全键盘控制」），直接把焦点放到「确认提交」上
    if (!(await onConfirm())) await page.getByRole('dialog').getByRole('button', { name: '确认提交' }).focus();
    await page.keyboard.press('Enter');
    return;
  }
  await press(touch, btn);
  const confirm = page.getByRole('dialog').getByRole('button', { name: '确认提交' });
  await confirm.waitFor();
  await press(touch, confirm);
}

async function waitPath(page: Page, id: string, timeout = 8000) {
  await page.waitForURL((u) => u.pathname === `/p/${id}`, { timeout });
  await page.locator('h1').waitFor();
}

function state(page: Page) {
  return page.evaluate(() => {
    const notice = document.querySelector('.advanced');
    const h1 = document.querySelector('h1');
    const desc = h1?.getAttribute('aria-describedby');
    const dock = document.querySelector('.dock .submit-bar');
    const nr = notice?.getBoundingClientRect();
    const dr = dock?.getBoundingClientRect();
    return {
      path: location.pathname,
      title: h1?.textContent?.trim(),
      scrollY: Math.round(scrollY),
      activeIsH1: document.activeElement === h1,
      described: desc ? (document.getElementById(desc)?.textContent?.trim() ?? null) : null,
      notice: notice ? (notice.textContent ?? '').replace(/\s+/g, ' ').trim() : null,
      overlapDock: !!(nr && dr && nr.bottom > dr.top && nr.top < dr.bottom),
      modalOpen: !!document.querySelector('[role=dialog]'),
    };
  });
}

function submittedView(page: Page) {
  return page.evaluate(() => {
    const text = document.querySelector('.r-banners')?.textContent ?? '';
    const shown = (n: string) => [...document.querySelectorAll('button')].some((b) => (b.textContent ?? '').trim() === n && b.getClientRects().length > 0);
    return {
      banner: /提交了批阅，结论/.test(text),
      verdict: text.match(/结论\s*(同意|要求修改|否决)/)?.[1] ?? null,
      reopen: shown('修改批阅'),
      copy: [...document.querySelectorAll('button')].some((b) => (b.textContent ?? '').includes('复制给 Agent 的提示') || (b.textContent ?? '').includes('复制提示')),
    };
  });
}

const qPos = (page: Page) => page.locator('.q-pos').first().textContent();

test('连着批完一个空间：同意（电脑上全程键盘）→ 返回查看 → 修改批阅后重提 → 要求修改 → 否决 → 后退 → 批完了', async ({ page, touch, account }, testInfo) => {
  const { space, pages } = await seed(account, `连批 ${uniq(testInfo)}`, ['连批 1', '连批 2', '连批 3', '连批 4']);
  await seed(account, `别处 ${uniq(testInfo)}`, ['别处的一份']);
  const [p1, p2, p3, p4] = pages as [Seeded['pages'][number], Seeded['pages'][number], Seeded['pages'][number], Seeded['pages'][number]];

  await page.goto(`/p/${p4.id}`);
  await page.locator('.queue-nav').waitFor();
  await expectVisible(page);
  if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));
  expect(await qPos(page)).toContain('1/4');

  await test.step('存草稿、下一题不跳', async () => {
    await answer(page, touch, '甲');
    await page.waitForTimeout(1600);
    const next = page.locator('.next-btn');
    if (await next.isVisible()) await press(touch, next);
    await page.waitForTimeout(400);
    expect(new URL(page.url()).pathname).toBe(`/p/${p4.id}`);
  });

  await test.step('同意后自动进入下一份：页头下的提示、滚动在顶部、焦点在标题', async () => {
    await submit(page, touch, '同意并提交', { keyboard: !touch });
    await waitPath(page, p3.id);
    await page.waitForTimeout(150);
    const s = await state(page);
    expect(s).toMatchObject({ path: `/p/${p3.id}`, title: '连批 3', scrollY: 0, activeIsH1: true, overlapDock: false });
    expect(s.notice).toContain('已提交「连批 4」，结论 同意');
    expect(s.notice).toContain('返回查看');
    expect(s.described).toMatch(/^已提交「连批 4」，结论 同意.*现在打开的是下一份待批阅/);
    expect(await qPos(page)).toContain('1/3');
  });

  await test.step('「返回查看」回到刚提交的那一份，提交后的状态都在', async () => {
    await press(touch, page.getByRole('link', { name: /^返回查看上一份/ }));
    await waitPath(page, p4.id);
    await page.locator('.r-banners .banner').first().waitFor();
    expect(await submittedView(page)).toEqual({ banner: true, verdict: '同意', reopen: true, copy: true });
  });

  await test.step('修改批阅后重新提交，同样进入下一份', async () => {
    await press(touch, page.getByRole('button', { name: '修改批阅' }).first());
    await page.getByRole('button', { name: '同意并提交' }).waitFor();
    await answer(page, touch, '乙');
    await submit(page, touch, '同意并提交');
    await waitPath(page, p3.id);
    expect((await state(page)).notice).toContain('已提交「连批 4」，结论 同意');
  });

  await test.step('要求修改', async () => {
    await fillComment(page, touch, '第二段写得不清楚');
    await submit(page, touch, '要求修改');
    await waitPath(page, p2.id);
    await page.waitForTimeout(150);
    const s = await state(page);
    expect(s).toMatchObject({ path: `/p/${p2.id}`, activeIsH1: true, scrollY: 0 });
    expect(s.notice).toContain('已提交「连批 3」，结论 要求修改');
  });

  if (!touch) {
    await test.step('电脑：到了新页面直接按 J 去第一题', async () => {
      await page.keyboard.press('j');
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => !!document.activeElement?.closest('.dec'))).toBe(true);
    });
  }

  await test.step('否决', async () => {
    await fillComment(page, touch, '方向不对，换个思路');
    await submit(page, touch, '否决');
    await waitPath(page, p1.id);
    await page.waitForTimeout(150);
    expect((await state(page)).notice).toContain('已提交「连批 2」，结论 否决');
  });

  await test.step('浏览器后退回到刚提交的那一份，前进回来', async () => {
    await page.goBack();
    await waitPath(page, p2.id);
    await page.locator('.r-banners .banner').first().waitFor();
    expect(await submittedView(page)).toEqual({ banner: true, verdict: '否决', reopen: true, copy: true });
    await page.goForward();
    await waitPath(page, p1.id);
    await page.getByRole('button', { name: '同意并提交' }).waitFor();
  });

  await test.step('最后一份：留在本页，显示批完了，焦点在主操作上', async () => {
    await answer(page, touch, '甲');
    await submit(page, touch, '同意并提交');
    await page.locator('section[aria-label="待批阅都批完了"]').waitFor({ timeout: 8000 });
    // 回到顶部是平滑滚动，机器忙时（CI 上 2050 宽的 Firefox 用 CPU 画）中途会停顿：先等到顶，再等滚动停下
    const done = await waitLanded(page, () =>
      page.evaluate(() => {
        const sec = document.querySelector('section[aria-label="待批阅都批完了"]');
        const d = {
          path: location.pathname,
          text: (sec?.textContent ?? '').replace(/\s+/g, ' ').trim(),
          focusInDone: !!sec?.contains(document.activeElement),
          modal: !!document.querySelector('[role=dialog]'),
          scrollY: Math.round(scrollY),
        };
        return { ...d, ok: d.scrollY < 5 && d.focusInDone && !d.modal };
      }),
    );
    expect(done).toMatchObject({ path: `/p/${p1.id}`, focusInDone: true, modal: false });
    expect(done.scrollY).toBeLessThan(5);
    expect(done.text).toContain(`「${space.name}」里的待批阅都批完了`);
    expect(done.text).toContain('别的空间还有');
  });
});

test.describe('不该跳、跳过打不开的、太慢时留在本页', () => {
  // 这一组要拦截请求：WebKit 里 Service Worker 控制的页面发出的请求拦不到，先不让它注册
  test.use({ serviceWorkers: 'block' });
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '和尺寸无关，只在电脑和手机上跑'));

  async function open(page: Page, touch: boolean, id: string) {
    await page.goto(`/p/${id}`);
    await page.getByRole('button', { name: '同意并提交' }).waitFor();
    await expectVisible(page);
    if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));
  }
  const notJumped = async (page: Page, id: string) => {
    await page.waitForTimeout(1200);
    const s = await state(page);
    expect(s).toMatchObject({ path: `/p/${id}`, modalOpen: false, notice: null });
  };

  test('提交失败（断网、服务出错、版本冲突）不跳；切换版本不跳', async ({ page, touch, account }, testInfo) => {
    const { space, pages } = await seed(account, `失败 ${uniq(testInfo)}`, ['失败 1', '失败 2']);
    const e = pages[1]!;
    await open(page, touch, e.id);
    await answer(page, touch, '甲');
    await page.waitForTimeout(1500);

    await test.step('断网', async () => {
      await page.route('**/review/submit', (r) => r.abort('connectionrefused'));
      await submit(page, touch, '同意并提交');
      await notJumped(page, e.id);
      await page.unroute('**/review/submit');
      // 网络失败后页面会当成离线（直到下一次请求成功），重新打开一次
      await open(page, touch, e.id);
    });

    await test.step('服务返回 500', async () => {
      await page.route('**/review/submit', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: '服务器出错了' }, errors: [] }) }));
      await submit(page, touch, '同意并提交');
      await notJumped(page, e.id);
      await page.unroute('**/review/submit');
    });

    await test.step('服务整个连不上（所有接口都拒绝连接）', async () => {
      await page.route('**/api/**', (r) => r.abort('connectionrefused'));
      await submit(page, touch, '同意并提交');
      await notJumped(page, e.id);
      await page.unroute('**/api/**');
      await open(page, touch, e.id);
    });

    await test.step('版本冲突：Agent 刚发了新版本', async () => {
      await space.update(e.slug, md(e.slug, e.title, '\n补充一段。\n'));
      await submit(page, touch, '同意并提交');
      await page.waitForTimeout(1200);
      const s = await state(page);
      expect(s).toMatchObject({ path: `/p/${e.id}`, notice: null });
      await expect(page.locator('.banner.revise[role=alert]')).toBeVisible();
    });

    await test.step('切换版本', async () => {
      await page.goto(`/p/${e.id}`);
      await page.locator('select.ver').selectOption('1');
      await page.waitForURL((u) => u.search.includes('v=1'));
      await page.waitForTimeout(500);
      expect(new URL(page.url()).pathname).toBe(`/p/${e.id}`);
    });
  });

  test('下一份打不开（404、已归档）时跳过；找下一份超过 4 秒时留在本页，之后也不再跳', async ({ page, touch, account }, testInfo) => {
    const { pages } = await seed(account, `跳过 ${uniq(testInfo)}`, ['跳过 1', '跳过 2', '跳过 3', '跳过 4', '跳过 5']);
    const [e1, e2, e3, e4, e5] = pages as [Seeded['pages'][number], Seeded['pages'][number], Seeded['pages'][number], Seeded['pages'][number], Seeded['pages'][number]];

    await test.step('下一份详情 404：跳过它去再下一份', async () => {
      await open(page, touch, e4.id);
      await answer(page, touch, '甲');
      await page.route(`**/api/web/pages/${e3.id}`, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'not_found', message: '页面不存在' }, errors: [] }) }));
      await submit(page, touch, '同意并提交');
      await waitPath(page, e2.id);
      expect((await state(page)).notice).toContain('已提交「跳过 4」');
      await page.unroute(`**/api/web/pages/${e3.id}`);
    });

    await test.step('下一份已归档：绕回第一份；找下一份时弹窗按钮写「正在找下一份」', async () => {
      await web('POST', `/pages/${e1.id}/archive`, undefined, account);
      await answer(page, touch, '甲');
      // 拉队列的请求拖 2 秒：这段时间里确认弹窗留着，按钮写「正在找下一份」
      await page.route('**/pages?status=pending', async (r) => {
        await new Promise((res) => setTimeout(res, 2000));
        await r.continue().catch(() => {});
      });
      await submit(page, touch, '同意并提交');
      await expect(page.getByRole('dialog').locator('.btn.primary')).toHaveText('已提交，正在找下一份…');
      await waitPath(page, e5.id);
      await page.unroute('**/pages?status=pending');
      expect((await state(page)).notice).toContain('已提交「跳过 2」');
    });

    await test.step('找下一份超过 4 秒：弹窗关掉留在本页，迟到的结果也不再跳', async () => {
      await open(page, touch, e3.id);
      await answer(page, touch, '甲');
      await page.route('**/pages?status=pending', async (r) => {
        await new Promise((res) => setTimeout(res, 6000));
        await r.continue().catch(() => {});
      });
      const submitted = page.waitForResponse((r) => r.url().includes('/review/submit') && r.request().method() === 'POST');
      await submit(page, touch, '同意并提交');
      // 4 秒从提交成功算起：CI 上慢的机器先存草稿、再提交，要一两秒（实测 1.6 秒）；4 秒到了以后，macOS 上的 WebKit
      // 回到顶部、画「批完了」、弹窗收起又要两三秒（实测 2.8 秒）。所以等提交返回后，最多轮询 9 秒到弹窗关掉。
      // 不会因此放过「没按时放弃」：队列请求拖了 6 秒，没按时放弃的话 6 秒时就跳走了，下面核对地址会失败
      await submitted;
      await expect.poll(async () => (await state(page)).modalOpen, { timeout: 9000 }).toBe(false);
      expect((await state(page)).path).toBe(`/p/${e3.id}`);
      await page.waitForTimeout(6500);
      expect((await state(page)).path).toBe(`/p/${e3.id}`);
      await expect(page.locator('section.next-up')).toBeVisible();
      await page.unroute('**/pages?status=pending');
    });
  });
});

test.describe('提示的停留时间', () => {
  test.beforeEach(({ size }) => test.skip(size !== 'desktop' && size !== 'phone', '和尺寸无关，只在电脑和手机上跑'));

  const anchorTop = (page: Page) =>
    page.evaluate(() => {
      let p = document.getElementById('e2e-anchor');
      const tb = document.querySelector('.topbar')!.getBoundingClientRect().bottom;
      if (!p) {
        p = [...document.querySelectorAll<HTMLElement>('.overview, .doc-body p')].find((e) => e.getBoundingClientRect().top > tb + 20)!;
        p.id = 'e2e-anchor';
      }
      const n = document.querySelector('.advanced')?.getBoundingClientRect();
      return { top: p.getBoundingClientRect().top, topbar: tb, notice: !!n, noticeTop: n?.top ?? 0, noticeBottom: n?.bottom ?? 0 };
    });

  test('10 秒后收起；电脑上悬停时不收、移开后接着计时；触屏上滚出屏幕后收起，正在看的段落不跳；被顶栏挡住一半时收起也不跳', async ({ page, touch, account }, testInfo) => {
    const { pages } = await seed(account, `计时 ${uniq(testInfo)}`, ['计时 1', '计时 2', '计时 3', '计时 4']);
    const [t1, t2, t3, t4] = pages as [Seeded['pages'][number], Seeded['pages'][number], Seeded['pages'][number], Seeded['pages'][number]];
    await page.goto(`/p/${t4.id}`);
    await page.getByRole('button', { name: '同意并提交' }).waitFor();
    await expectVisible(page);
    if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));

    await test.step('10 秒后收起', async () => {
      await answer(page, touch, '甲');
      await submit(page, touch, '同意并提交');
      await waitPath(page, t3.id);
      await page.waitForTimeout(8000);
      expect((await state(page)).notice, '8 秒时还在').not.toBeNull();
      await page.waitForTimeout(2800);
      expect(await state(page)).toMatchObject({ notice: null, scrollY: 0 });
    });

    await answer(page, touch, '甲');
    await submit(page, touch, '同意并提交');
    await waitPath(page, t2.id);
    if (!touch) {
      await test.step('悬停时不收，移开后接着计时', async () => {
        await page.locator('.advanced').hover();
        await page.waitForTimeout(11_000);
        expect((await state(page)).notice, '悬停 11 秒').not.toBeNull();
        await page.mouse.move(5, 500);
        await page.waitForTimeout(800);
        expect((await state(page)).notice, '刚移开').not.toBeNull();
        await page.waitForTimeout(10_000);
        expect((await state(page)).notice, '移开 10 秒后').toBeNull();
      });
    } else {
      await test.step('已经滚出屏幕时收起，正在看的那段不跳', async () => {
        await page.evaluate(() => window.scrollTo(0, 700));
        await page.waitForTimeout(300);
        const before = await anchorTop(page);
        await page.waitForTimeout(10_500);
        const after = await anchorTop(page);
        expect(after.notice).toBe(false);
        expect(Math.abs(after.top - before.top), `段落位置 ${before.top} → ${after.top}`).toBeLessThan(1.5);
      });
    }

    await test.step('提示被顶栏挡住一半时收起，正在看的那段不跳', async () => {
      await answer(page, touch, '甲');
      await submit(page, touch, '同意并提交');
      await waitPath(page, t1.id);
      await page.evaluate(() => {
        const n = document.querySelector('.advanced')!.getBoundingClientRect();
        const tb = document.querySelector('.topbar')!.getBoundingClientRect().bottom;
        window.scrollTo(0, n.top - tb + n.height / 2);
      });
      await page.waitForTimeout(300);
      const before = await anchorTop(page);
      expect(before.noticeTop < before.topbar && before.noticeBottom > before.topbar, '提示一半在顶栏下面').toBe(true);
      await page.waitForTimeout(10_500);
      const after = await anchorTop(page);
      expect(after.notice).toBe(false);
      expect(Math.abs(after.top - before.top), `段落位置 ${before.top} → ${after.top}`).toBeLessThan(1.5);
    });
  });
});

