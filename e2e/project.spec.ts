/**
 * 项目控制台：看板卡片上的项目标签（阶段、环境、自动化等级）和「只看项目」筛选、挂着的方案上的审批标签、
 * 事项页的项目信息和项目时间线、批阅页的审批条、待处理列表的审批。都不被悬浮元素挡住、没有横向溢出；
 * 网站上没有执行动作的按钮。
 */
import { createSpace, fixture, type SpaceRef } from './support/api';
import { expect, expectVisible, openPage, openReview, press, test, type Page } from './support/test';

test.use({ ownAccount: true });

const uniq = (testInfo: { project: { name: string }; testId: string }) => `${testInfo.project.name} ${testInfo.testId.slice(0, 6)}`;

function itemMd(slug: string, title: string, state: string, extra: string[] = []): string {
  return [
    '---',
    `title: ${title}`,
    'type: item',
    `slug: ${slug}`,
    `summary: ${title}的现状：这一句话写得长一些，看卡片在窄屏上换行以后会不会把项目标签挤出去或者撑出横向滚动条。`,
    `state: ${state}`,
    ...extra,
    '---',
    '',
    '## 现状\n\n正文第一段。',
  ].join('\n');
}

const PROJECT = [
  'project:',
  '  phase: 测试环境联调（第二轮，含对账和退款两条链路）',
  '  env: [test-lane-payment-gateway-v2, 开发机测试实例]',
  '  automation: full',
  '  allowed: [派 Worker, 改联调分支, 部署测试环境, 在联调群里提问]',
  '  manual: [合入主干, 生产上线]',
  '  scope: 只在测试环境和两个联调群里自动推进，直到用例全部通过',
  '  policy_rev: 7',
];

/** 一个空间：两件项目（一件挂着要你本人做的合入审批）、一件普通事项、一个展示页。 */
async function seed(space: SpaceRef) {
  const pay = await space.publish(itemMd('pay', '支付网关切换', 'needs_you', [...PROJECT, 'next: 在「合入网关」那份方案里确认']));
  const recon = await space.publish(itemMd('recon', '对账服务', 'working', ['project: { phase: 方案评审, automation: assist }']));
  const plain = await space.publish(itemMd('plain', '换监控方案', 'waiting'));
  await space.publish(['---', 'title: 飞书消息摘要', 'type: display', 'slug: digest', 'summary: 3 个群在聊发布排期。', '---', '', '正文'].join('\n'));
  const plan = await space.publish(
    fixture('long.md', { slug: 'pay-merge', title: '合入网关' }).replace(
      /^slug: .*$/m,
      'slug: pay-merge\nitem: pay\napproval: { action: merge, target: "payment-gateway !128 → main（合入后由你本人在发布平台上线）", risk: high }',
    ),
  );
  return { pay, recon, plain, plan };
}

const overflowX = (page: Page) => page.evaluate(() => Math.round(document.documentElement.scrollWidth - innerWidth));

/** 这些元素都能完整露出（不被顶栏等悬浮元素挡住），里面的链接中心点点得到它自己。 */
async function unobscured(page: Page, selector: string) {
  return page.evaluate(async (sel) => {
    const ab = window.__ab;
    const fails: string[] = [];
    const els = [...document.querySelectorAll(sel)];
    for (const el of els) {
      const r = await ab.reveal(el);
      if (!r.ok) fails.push(`${el.className} 被${r.over?.join('、') || '视口'}挡住（高 ${r.h}）`);
    }
    for (const el of els.flatMap((e) => [...e.querySelectorAll('a[href]')])) {
      await ab.reveal(el);
      if (!ab.unobscured(el)) fails.push(`${el.className} 的链接被盖住`);
    }
    return { n: els.length, fails };
  }, selector);
}

test('看板：项目卡片标出阶段、环境、自动化等级，挂着的审批标出「你手动做」；「只看项目」筛掉普通事项和展示页', async ({ page, touch, account }, testInfo) => {
  const space = await createSpace(`项目看板 ${uniq(testInfo)}`, account);
  const { pay, recon, plain } = await seed(space);

  await openPage(page, `/s/${space.id}/board`);
  await page.locator('.board .bd-cols').waitFor();
  await expectVisible(page);
  if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));

  const payCard = page.locator(`.lv-card[data-card="${pay.id}"]`);
  await expect(payCard.locator('.pj-badges .chip')).toHaveText([/测试环境联调/, /test-lane-payment-gateway-v2/, '全自动']);
  await expect(payCard.locator('.lv-pending .ap-exec.is-owner')).toHaveText('你手动做');
  await expect(page.locator(`.lv-card[data-card="${recon.id}"] .pj-auto`)).toHaveText('半自动');
  await expect(page.locator(`.lv-card[data-card="${plain.id}"] .pj-badges`)).toHaveCount(0);
  await expect(page.locator('.bd-pending')).toContainText('其中 1 份审批，1 份要你本人做');
  await expect(page.locator('.board button', { hasText: /执行|合入|上线/ })).toHaveCount(0);
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  const r = await unobscured(page, '.bd-filter, .lv-card .pj-badges, .lv-card .lv-pending');
  expect(r.n).toBeGreaterThanOrEqual(4);
  expect(r.fails).toEqual([]);

  // 只看项目：普通事项和展示页不见了，四列还在
  await press(touch, page.locator('.bd-filter-opt[data-filter="project"]'));
  await page.waitForURL('**/board?filter=project');
  await expect(page.locator(`.lv-card[data-card="${plain.id}"]`)).toHaveCount(0);
  await expect(page.locator('.lv-display')).toHaveCount(0);
  await expect(page.locator('.lv-card[data-card]')).toHaveCount(2);
  await expect(page.locator('.bd-col')).toHaveCount(4);
  await expect(page.locator('.bd-filter-opt.on')).toHaveAttribute('data-filter', 'project');
  // 按自动化等级：只剩全自动那件
  await press(touch, page.locator('.bd-filter-opt[data-filter="full"]'));
  await page.waitForURL('**/board?filter=full');
  await expect(page.locator('.lv-card[data-card]')).toHaveCount(1);
  // 回到全部：三件事项都回来了，展示页也回来了
  await press(touch, page.locator('.bd-filter-opt[data-filter="all"]'));
  await expect(page.locator('.bd-col .lv-card')).toHaveCount(3);
  await expect(page.locator('.lv-display')).toHaveCount(1);
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
});

test('事项页：项目信息（含始终由你本人做的硬边界）和项目时间线；时间线里挂着的方案点得开', async ({ page, touch, account }, testInfo) => {
  const space = await createSpace(`项目详情 ${uniq(testInfo)}`, account);
  const { pay, plan } = await seed(space);

  await openPage(page, `/p/${pay.id}`);
  await page.locator('.live-page .pj-panel').waitFor();
  await expectVisible(page);
  if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));
  const panel = page.locator('.pj-panel');
  await expect(panel).toContainText('测试环境联调');
  await expect(panel).toContainText('test-lane-payment-gateway-v2');
  await expect(panel).toContainText('全自动');
  await expect(panel.locator('.pj-hard')).toContainText('合入、正式发布、生产上线、生产写入');
  await expect(panel).toContainText('Agent 本地策略的副本');
  await expect(page.locator('.lv-rel .ap-exec.is-owner')).toHaveText('你手动做');

  const timeline = page.locator('section.pt');
  await expect(timeline.locator('.pt-item').first()).toBeVisible();
  await expect(timeline.locator('.pt-item')).toHaveCount(4);
  await expect(timeline.locator('.pt-item').first()).toContainText('合入网关');
  await expect(timeline.locator('.pt-item.k-project_change')).toContainText('自动化等级：全自动');
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  const r = await unobscured(page, '.pj-panel, .lv-rel, .pt-item');
  expect(r.n).toBeGreaterThanOrEqual(6);
  expect(r.fails).toEqual([]);

  await press(touch, timeline.locator('.pt-item').first().locator('a'));
  await page.waitForURL(`**/p/${plan.id}`);
});

test('批阅页的审批条在概要卡上方，写清这一步由你本人做；待处理列表标出动作和风险', async ({ page, touch, account }, testInfo) => {
  const space = await createSpace(`审批 ${uniq(testInfo)}`, account);
  const { plan } = await seed(space);

  await openReview(page, touch, plan.id);
  const bar = page.locator('.review-page .ap-bar');
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('合入');
  await expect(bar).toContainText('高风险');
  await expect(bar).toContainText('Agent 不会执行');
  await expect(page.locator('.review-page .item-bar')).toBeVisible();
  const [barBox, ovBox] = [await bar.boundingBox(), await page.locator('.review-page .overview').boundingBox()];
  expect(barBox!.y + barBox!.height, '审批条在概要卡上方').toBeLessThanOrEqual(ovBox!.y + 1);
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  const r = await unobscured(page, '.ap-bar');
  expect(r.fails).toEqual([]);

  await openPage(page, `/s/${space.id}?status=pending`);
  await page.locator('.list').waitFor();
  const row = page.locator('.list .row', { hasText: '合入网关' });
  await expect(row.locator('.pl-approval .ap-action')).toHaveText('合入');
  await expect(row.locator('.pl-approval .ap-risk')).toHaveText('高风险');
  expect(await overflowX(page), '列表横向溢出（px）').toBeLessThanOrEqual(0);
});
