/**
 * 方案的两种新结论「不归我管，别跟了」「先放着」和待处理的顺序：
 * - 概要卡里的按钮、提交栏「更多」里的菜单都点得到；点一下就交出去（不弹确认框）、进入下一份；返回查看、撤回；Agent 取到的值和 next；
 * - 加了入口以后提交栏不变高、进度文字不被挤没，菜单整个在视口里；
 * - 待处理最早来的在前：列表、页头的第几份、/next；取走、移动、归档后恢复、撤回不改位置。
 */
import { BASE_URL, createSpace, web, type Session, type SpaceRef } from './support/api';
import { expect, expectVisible, openReview, press, pressAt, test, toMid, type Page } from './support/test';

// 提交后进入下一份、/next 都和「这个人有哪些页面」有关：用自己注册的账号
test.use({ ownAccount: true });

const uniq = (testInfo: { project: { name: string }; testId: string }) => `${testInfo.project.name} ${testInfo.testId.slice(0, 6)}`;

/** 一份短方案（两道必答单选题）；minor 时第一题后面夹一道细项（收成一行，不展开就按推荐办）。 */
function planMd(slug: string, title: string, minor = false): string {
  return [
    '---',
    `title: ${title}`,
    `summary: ${title} 的摘要。`,
    `slug: ${slug}`,
    '---',
    '',
    '## 背景',
    '一段正文。',
    '',
    '## 需要你决定',
    '```decision',
    'id: pick',
    'question: 选哪个？',
    'options: [甲, 乙]',
    'recommended: 甲',
    '```',
    '',
    ...(minor ? ['```decision', 'id: fmt', 'question: 用什么格式？', 'options: [表格, 列表]', 'recommended: 表格', 'minor: true', '```', ''] : []),
    '```decision',
    'id: when',
    'question: 什么时候做？',
    'options: [这周, 下周]',
    '```',
    '',
  ].join('\n');
}

interface Seeded {
  space: SpaceRef;
  pages: { id: string; slug: string; title: string }[];
}

/** 按顺序发几份方案：先发的排在待处理前面。minorFirst：第一份带一道细项。 */
async function seed(account: Session, name: string, titles: string[], minorFirst = false): Promise<Seeded> {
  const space = await createSpace(name, account);
  const pages: Seeded['pages'] = [];
  for (const [i, title] of titles.entries()) {
    const slug = `v-${i}`;
    const p = await space.publish(planMd(slug, title, minorFirst && i === 0));
    pages.push({ id: p.id, slug, title });
    // 列表按发布时间排序，隔开一点保证顺序确定
    await new Promise((r) => setTimeout(r, 15));
  }
  return { space, pages };
}

interface AgentResult {
  status: string;
  review: { verdict: string; comment: string; decisions: { skipped: boolean }[] } | null;
  markdown?: string;
  next: string;
}

/** Agent 取结果；peek 时不标为已取走。 */
async function agentReview(space: SpaceRef, slug: string, peek = false): Promise<AgentResult> {
  const res = await fetch(`${BASE_URL}/api/v1/pages/${slug}/review${peek ? '?peek=true' : ''}`, { headers: { authorization: `Bearer ${space.key}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as AgentResult;
}

async function waitPath(page: Page, id: string) {
  await page.waitForURL((u) => u.pathname === `/p/${id}`, { timeout: 8000 });
  await page.locator('h1').waitFor();
}

const notice = (page: Page) => page.locator('.advanced').textContent().then((t) => (t ?? '').replace(/\s+/g, ' ').trim());
const qPos = (page: Page) => page.locator('.q-pos').first().textContent();

async function fillComment(page: Page, touch: boolean, text: string) {
  const input = page.locator('.dock input.comment');
  if (!(await input.isVisible())) await pressAt(page, touch, page.locator('.dock .comment-toggle'));
  await input.fill(text);
  // 让总评框失焦（平板、手机上会收起）
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

test('概要卡里点「不归我管，别跟了」（页面带一道细项）：一下交出去、不弹确认框，进入下一份，提示写结论；Agent 取到 not_mine，next 说停止跟进并归档', async ({ page, touch, account }, testInfo) => {
  const { space, pages } = await seed(account, `不归我管 ${uniq(testInfo)}`, ['第一份', '第二份'], true);
  const [a, b] = pages as [Seeded['pages'][number], Seeded['pages'][number]];
  await openReview(page, touch, a.id);
  expect(await qPos(page)).toContain('1/2');
  await expect(page.locator('#dec-fmt.dec-mini')).toBeVisible();

  const quick = page.locator('.overview .ov-quick');
  await expect(quick).toBeVisible();
  // 一打开就在第一屏里（不用滚动）：手机上也一样
  const box = (await quick.boundingBox())!;
  const vh = page.viewportSize()!.height;
  expect(box.y + box.height, '概要卡里的两个按钮在第一屏').toBeLessThan(vh * 0.8);

  await press(touch, quick.getByRole('button', { name: '不归我管，别跟了' }));
  await waitPath(page, b.id);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await notice(page)).toContain('已提交「第一份」，结论 不归我管，别跟了');
  expect(await qPos(page)).toContain('1/1');

  const r = await agentReview(space, a.slug);
  expect(r.status).toBe('collected');
  expect(r.review?.verdict).toBe('not_mine');
  expect(r.review?.decisions.every((d) => d.skipped)).toBe(true);
  expect(r.next).toContain('停止跟进，不要再为它发新版本或新页面');
  expect(r.next).toContain(`POST /api/v1/pages/${a.slug}/archive`);
  expect(r.markdown).toContain('# 批阅结果：不归我管，别跟了（第 1 版）');
  // 细项没展开：不归我管时只列出推荐，不说按推荐办
  expect(r.markdown).toContain('fmt 用什么格式？→ 细项，没展开：推荐的是「表格」');
  expect(r.next).not.toContain('细项');
});

test('提交栏「更多」里选「先放着」（写了总评）：两下点到，菜单在视口里；进入下一份；返回查看能撤回；再交一次 Agent 取到 on_hold 和总评', async ({ page, touch, account }, testInfo) => {
  const { space, pages } = await seed(account, `先放着 ${uniq(testInfo)}`, ['第一份', '第二份']);
  const [a, b] = pages as [Seeded['pages'][number], Seeded['pages'][number]];
  await openReview(page, touch, a.id);
  await toMid(page);
  await fillComment(page, touch, '等张三那边定了再说');

  await test.step('点「更多」：菜单向上弹出，整个在视口里，两项的中心点都点得到；按 Esc 收起', async () => {
    const more = page.locator('.dock .more-btn');
    await expect(more).toBeVisible();
    await pressAt(page, touch, more);
    const menu = page.locator('.dock .quick-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveText([/^不归我管，别跟了/, /^先放着/]);
    const fit = await menu.evaluate((m) => {
      const r = m.getBoundingClientRect();
      const items = [...m.querySelectorAll('[role=menuitem]')].map((it) => {
        const ir = it.getBoundingClientRect();
        const hit = document.elementFromPoint(ir.left + ir.width / 2, ir.top + ir.height / 2);
        return !!hit && it.contains(hit);
      });
      return { inside: r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5, items };
    });
    expect(fit).toEqual({ inside: true, items: [true, true] });
    if (!touch) {
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await pressAt(page, touch, more);
      await expect(menu).toBeVisible();
    }
    await pressAt(page, touch, menu.getByRole('menuitem', { name: /^先放着/ }));
  });

  await waitPath(page, b.id);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await notice(page)).toContain('已提交「第一份」，结论 先放着');
  const peek = await agentReview(space, a.slug, true);
  expect(peek).toMatchObject({ status: 'reviewed', review: { verdict: 'on_hold', comment: '等张三那边定了再说' } });

  await test.step('返回查看：横幅写「先放着」，按钮是「撤回」；撤回后回到待批阅，概要卡里的按钮又出来了', async () => {
    await press(touch, page.getByRole('link', { name: /^返回查看上一份/ }));
    await waitPath(page, a.id);
    const banner = page.locator('.r-banners .banner.on_hold');
    await expect(banner).toContainText('结论 先放着');
    await press(touch, banner.getByRole('button', { name: '撤回' }));
    await expect(page.locator('.overview .ov-quick')).toBeVisible();
    await expect(page.locator('.r-head .status').first()).toContainText('待批阅');
    expect((await agentReview(space, a.slug, true)).status).toBe('pending');
  });

  await test.step('再交一次：Agent 取到 on_hold、总评还在，next 说不做也不催', async () => {
    await press(touch, page.locator('.overview .ov-quick').getByRole('button', { name: '先放着' }));
    await waitPath(page, b.id);
    const r = await agentReview(space, a.slug);
    expect(r.review).toMatchObject({ verdict: 'on_hold', comment: '等张三那边定了再说' });
    expect(r.next).toContain('现在不要做，也不要催用户');
  });
});

test('加了入口以后：提交栏一行（手机两行）不变高，进度文字没被挤没；概要卡按钮和「更多」都在', async ({ page, touch, size, account }, testInfo) => {
  const { pages } = await seed(account, `入口 ${uniq(testInfo)}`, ['一份']);
  await openReview(page, touch, pages[0]!.id);
  await expectVisible(page);
  const m = await page.evaluate(() => {
    const bar = document.querySelector('.dock .submit-bar')!;
    const text = document.querySelector('.dock .progress-text');
    const btns = [...bar.querySelectorAll('button')].filter((b) => b.getClientRects().length > 0);
    // 按钮高矮不一（「下一题」比结论按钮矮）：按垂直中线分行，相差 12px 以内算同一行
    const mids = btns.map((x) => { const r = x.getBoundingClientRect(); return (r.top + r.bottom) / 2; }).sort((x, y) => x - y);
    const rows = mids.filter((y, i) => i === 0 || y - mids[i - 1]! > 12).length;
    return {
      height: Math.round(bar.getBoundingClientRect().height),
      rows,
      clipped: text ? text.scrollWidth - text.clientWidth : 0,
      more: !!bar.querySelector('.more-btn') && (bar.querySelector('.more-btn') as HTMLElement).getClientRects().length > 0,
    };
  });
  const phone = size === 'phone';
  // 和加入口之前一样：电脑、平板一行（60–64px），手机两行（112px 左右）
  expect(m.rows, `按钮占的行数（高 ${m.height}px）`).toBe(phone ? 2 : 1);
  expect(m.height, '提交栏高度').toBeLessThanOrEqual(phone ? 116 : 66);
  expect(m.clipped, '进度文字被截掉的宽度').toBeLessThanOrEqual(1);
  expect(m.more).toBe(true);
  await expect(page.locator('.overview .ov-quick .quick-btn')).toHaveCount(2);
});

test('待处理最早来的在前：列表、页头第几份、/next 打开队首；取走、移动、归档后恢复、撤回不改位置', async ({ page, touch, size, account }, testInfo) => {
  test.skip(size !== 'desktop' && size !== 'phone', '和尺寸无关，只在电脑和手机上跑');
  const { space, pages } = await seed(account, `顺序 ${uniq(testInfo)}`, ['最早的', '第二份', '第三份', '最新的']);
  const [p0, p1, p2, p3] = pages as [Seeded['pages'][number], Seeded['pages'][number], Seeded['pages'][number], Seeded['pages'][number]];
  const titles = () =>
    page.evaluate(() => [...document.querySelectorAll('.list .row:not(.head):not(.folder) .c-title .title a')].map((a) => (a.textContent ?? '').trim()));

  // 每一步都会改页面的更新时间：最早的 归档又恢复；第二份 移到目录里；第三份 交了「先放着」又撤回；最新的 被 Agent 取走
  await web('POST', `/pages/${p0.id}/archive`, undefined, account);
  await web('POST', `/pages/${p0.id}/restore`, undefined, account);
  const { folder } = await web<{ folder: { id: string } }>('POST', `/spaces/${space.id}/folders`, { parentId: null, name: '挪过去' }, account);
  await web('POST', `/pages/${p1.id}/move`, { folderId: folder.id }, account);
  await web('POST', `/pages/${p2.id}/review/submit`, { version: 1, verdict: 'on_hold', answers: {}, comment: '' }, account);
  await web('POST', `/pages/${p2.id}/review/reopen`, { version: 1 }, account);
  await web('POST', `/pages/${p3.id}/review/submit`, { version: 1, verdict: 'not_mine', answers: {}, comment: '' }, account);
  expect((await agentReview(space, p3.slug)).status).toBe('collected');

  await page.goto(`/s/${space.id}?status=pending`);
  await expectVisible(page);
  await expect.poll(titles).toEqual(['最早的', '第二份', '第三份']);
  await page.goto(`/s/${space.id}`);
  await expect.poll(titles).toEqual(['最新的', '第三份', '第二份', '最早的']);

  await openReview(page, touch, p0.id);
  expect(await qPos(page)).toContain('1/3');
  await page.goto('/next');
  await waitPath(page, p0.id);
  await openReview(page, touch, p2.id);
  expect(await qPos(page)).toContain('3/3');
});
