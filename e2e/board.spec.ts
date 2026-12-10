/**
 * 看板和活页（事项、展示页）：进入空间默认落在看板、没有横向溢出、卡片内容和链接不被悬浮元素（顶栏等）挡住、
 * 窄屏上下排时「等你」在最前、点卡片进活页、活页上没有提交栏和作答、挂了事项的方案在概要卡上方显示事项条、
 * 空间卡片上的「事项 N 件，等你 M 件」。
 */
import { createSpace, fixture, type SpaceRef } from './support/api';
import { expect, expectVisible, openPage, openReview, press, pressAt, test, type Page } from './support/test';

// 用自己的账号：要看空间卡片，管理员账号下有并行的其他测试建的空间
test.use({ ownAccount: true });

const uniq = (testInfo: { project: { name: string }; testId: string }) => `${testInfo.project.name} ${testInfo.testId.slice(0, 6)}`;

/** 一件事项。extra 是额外的 front matter 行。 */
function itemMd(slug: string, title: string, state: string, extra: string[] = [], body = ''): string {
  return [
    '---',
    `title: ${title}`,
    'type: item',
    `slug: ${slug}`,
    `summary: ${title}的现状：这一句话写得长一些，看卡片在窄屏上换行以后会不会把别的内容挤出去或者撑出横向滚动条。`,
    `state: ${state}`,
    ...extra,
    '---',
    '',
    body || '## 现状\n\n正文第一段。\n\n## 还差什么\n\n- [ ] 一件事\n- [ ] 另一件事',
  ].join('\n');
}

const DISPLAY = [
  '---',
  'title: 飞书消息摘要',
  'type: display',
  'slug: feishu-digest',
  'summary: 12-11 08:00–12:00：3 个群在聊发布排期，1 条消息在等你回复。',
  'refresh: 4h',
  '---',
  '',
  '```metrics',
  '新消息: 214 条',
  '活跃的群: 12 个',
  '```',
].join('\n');

/** 一个空间：四列各有事项、一件已完结、一个展示页、一份挂在「等你」那件事上的方案。 */
async function seedBoard(space: SpaceRef) {
  const needs = await space.publish(
    itemMd('backup', '数据库每日备份', 'needs_you', [
      'stage: { steps: [调研, 出方案, 实施, 验收], current: 出方案 }',
      'next: 在「备份保留多久」那份方案里选 30 天还是 90 天',
      'due: 2026-01-01',
    ]),
  );
  await space.publish(itemMd('migrate', '日志迁移到对象存储', 'working', ['stage: { steps: [盘点, 迁移, 切换], current: 迁移 }', 'refresh: 1d']));
  await space.publish(itemMd('vendor', '等供应商回复报价', 'waiting', ['next: 等对方周五前回邮件']));
  await space.publish(itemMd('parked', '换监控方案', 'on_hold'));
  await space.publish(itemMd('old', '上个月的证书续期', 'done'));
  const display = await space.publish(DISPLAY);
  const plan = await space.publish(fixture('long.md', { slug: 'retention', title: '备份保留多久' }).replace(/^slug: .*$/m, 'slug: retention\nitem: backup'));
  return { needs, display, plan };
}

/** 横向溢出的像素（大于 0 就是有横向滚动条）。 */
const overflowX = (page: Page) => page.evaluate(() => Math.round(document.documentElement.scrollWidth - innerWidth));

test('进入空间落在看板：没有横向溢出，卡片内容和链接不被悬浮元素挡住，等你一列在最前；点卡片进活页，活页上没有提交栏', async ({ page, touch, size, account }, testInfo) => {
  const space = await createSpace(`看板 ${uniq(testInfo)}`, account);
  const { needs } = await seedBoard(space);

  // 从空间列表进来（地址不带参数）默认落在看板
  await openPage(page, `/s/${space.id}`);
  await page.waitForURL(`**/s/${space.id}/board`);
  await page.locator('.board .bd-cols').waitFor();
  await expectVisible(page);
  if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));

  await expect(page.locator('.side-link.on .label')).toHaveText('看板');
  await expect(page.locator('.bd-pending')).toContainText('1 份等你处理');
  await expect(page.locator('.lv-display')).toHaveCount(1);
  await expect(page.locator('.bd-col')).toHaveCount(4);
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);

  // 列的顺序：DOM 里等你在最前；窄屏一列一列往下排时等你在最上面，宽屏同一行从左到右
  const cols = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.bd-col')].map((c) => ({ key: c.dataset.col, ...c.getBoundingClientRect().toJSON() })));
  expect(cols.map((c) => c.key)).toEqual(['needs_you', 'working', 'waiting', 'on_hold']);
  const first = cols[0]!;
  for (const c of cols.slice(1)) {
    expect(c.top > first.top + 1 || (Math.abs(c.top - first.top) <= 1 && c.left > first.left), `${c.key} 排在等你后面`).toBe(true);
  }
  if (size === 'phone') expect(new Set(cols.map((c) => Math.round(c.left))).size, '手机上四列上下排').toBe(1);
  if (size === 'wide') expect(new Set(cols.map((c) => Math.round(c.top))).size, '宽屏四列一行').toBe(1);

  // 每张卡片的每块内容都能完整露出（不被顶栏等悬浮元素挡住），每个链接的中心点点得到它自己
  const res = await page.evaluate(async () => {
    const ab = window.__ab;
    const fails: string[] = [];
    const label = (el: Element) => `${el.className}「${((el as HTMLElement).innerText || '').trim().slice(0, 12)}」`;
    const parts = [...document.querySelectorAll('.bd-pending, .lv-card :is(.lv-title, .lv-stage, .lv-summary, .lv-next, .lv-facts, .lv-pending, .lv-foot)')];
    for (const el of parts) {
      const r = await ab.reveal(el);
      if (!r.ok) fails.push(`${label(el)} 被${r.over?.join('、') || '视口'}挡住（高 ${r.h}）`);
    }
    const links = [...document.querySelectorAll('.lv-card a[href], .bd-pending a[href]')];
    for (const el of links) {
      await ab.reveal(el);
      if (!ab.unobscured(el)) fails.push(`${label(el)} 被盖住`);
    }
    return { n: parts.length + links.length, fails };
  });
  expect(res.n, '检查的内容和链接数').toBeGreaterThanOrEqual(20);
  expect(res.fails).toEqual([]);

  // 「等你」那张卡：阶段、下一步、逾期、挂着的待处理页面
  const card = page.locator(`.lv-card[data-card="${needs.id}"]`);
  await expect(card.locator('.lv-stage-text')).toHaveText('第 2/4 步 · 出方案');
  await expect(card.locator('.lv-due')).toContainText('已逾期');
  await expect(card.locator('.lv-pending')).toContainText('备份保留多久');

  // 点卡片（不点标题文字，点摘要那一块；标题链接铺满整张卡片，按坐标点）进活页
  await card.locator('.lv-summary').scrollIntoViewIfNeeded();
  await pressAt(page, touch, card.locator('.lv-summary'));
  await page.waitForURL(`**/p/${needs.id}`);
  await page.locator('.live-page .lv-head').waitFor();
  await expect(page.locator('.dock, .submit-bar, .dec, .blk-add')).toHaveCount(0);
  await expect(page.locator('.live-page h1')).toHaveText('数据库每日备份');
  await expect(page.locator('.live-page .r-status')).toContainText('等你');
  await expect(page.locator('.lv-related .lv-rel')).toHaveCount(1);
  expect(await overflowX(page), '活页横向溢出（px）').toBeLessThanOrEqual(0);
  // 活页上的内容同样不被悬浮元素挡住
  const live = await page.evaluate(async () => {
    const ab = window.__ab;
    const fails: string[] = [];
    for (const el of document.querySelectorAll('.live-page :is(.r-head, .lv-head .lv-sec, .doc-body > *, .lv-rel)')) {
      const r = await ab.reveal(el);
      if (!r.ok) fails.push(`${el.className} 被${r.over?.join('、') || '视口'}挡住`);
    }
    return fails;
  });
  expect(live).toEqual([]);
});

test('挂了事项的方案：概要卡上方显示事项条，点「看这件事的梳理」进事项页；空间卡片显示事项数和等你的数', async ({ page, touch, account }, testInfo) => {
  const name = `事项条 ${uniq(testInfo)}`;
  const space = await createSpace(name, account);
  const { needs, plan } = await seedBoard(space);

  await openReview(page, touch, plan.id);
  const bar = page.locator('.review-page .item-bar');
  await expect(bar).toBeVisible();
  await expect(bar.locator('.ib-title')).toHaveText('数据库每日备份');
  await expect(bar).toContainText('第 2/4 步 · 出方案');
  const [barBox, ovBox] = [await bar.boundingBox(), await page.locator('.review-page .overview').boundingBox()];
  expect(barBox!.y + barBox!.height, '事项条在概要卡上方').toBeLessThanOrEqual(ovBox!.y + 1);
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  const r = await page.evaluate(async () => {
    const el = document.querySelector('.item-bar .ib-link')!;
    await window.__ab.reveal(el);
    return window.__ab.unobscured(el);
  });
  expect(r, '「看这件事的梳理」没被挡住').toBe(true);
  await press(touch, bar.locator('.ib-link'));
  await page.waitForURL(`**/p/${needs.id}`);
  await page.locator('.live-page').waitFor();

  await openPage(page, '/');
  const items = page.locator('.space-card', { hasText: name }).locator('.sc-items');
  await expect(items).toContainText('事项 4 件');
  await expect(items).toContainText('等你 1 件');
  expect(await overflowX(page), '空间列表横向溢出（px）').toBeLessThanOrEqual(0);
});

test('没有事项、展示页的空间：进入空间照旧是页面列表，看板是空状态', async ({ page, account }, testInfo) => {
  const space = await createSpace(`空看板 ${uniq(testInfo)}`, account);
  await space.publish(fixture('long.md', { slug: 'plain' }));
  await openPage(page, `/s/${space.id}`);
  await page.locator('.list').waitFor();
  expect(new URL(page.url()).pathname).toBe(`/s/${space.id}`);
  await openPage(page, `/s/${space.id}/board`);
  await expect(page.locator('.main-pane .empty')).toContainText('看板上还没有东西');
  await expect(page.locator('.bd-pending')).toContainText('1 份等你处理');
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
});
