/**
 * 汇报页面：打开一份汇报、一下点完「已阅」、写批注后已阅、自动进入下一份、撤回已阅、列表里的记号和类型筛选；
 * 关键数字、折叠块、内联图片的显示；方案页的两类通用判定（悬浮元素挡住的高度、在提交栏里打字页面不动）在汇报页上也要过。
 */
import { annotateBlock, BASE_URL, createSpace, fixture, submitReview, type PageRef, type Session, type SpaceRef } from './support/api';
import { MAX_COVER } from './support/limits';
import { expect, expectVisible, note, openReview, press, steps, test, toMid, type Page } from './support/test';

// 提交后自动进入下一份、列表的数字都和「这个人有哪些页面」有关：用自己注册的账号
test.use({ ownAccount: true });

const uniq = (testInfo: { project: { name: string }; testId: string }) => `${testInfo.project.name} ${testInfo.testId.slice(0, 6)}`;

/** 一份短方案（一道单选题）。 */
function planMd(slug: string, title: string): string {
  return `---\ntitle: ${title}\nsummary: ${title} 的摘要。\nslug: ${slug}\n---\n\n## 背景\n一段正文。\n\n## 需要你决定\n\`\`\`decision\nid: pick\nquestion: 选哪个？\ntype: single\noptions: [甲, 乙]\nrecommended: 甲\n\`\`\`\n`;
}

/** Agent 取结果（会标为已取走）。 */
async function agentReview(space: SpaceRef, slug: string): Promise<{ status: string; review: { verdict: string; comment: string; annotations: { kind: string; body: string }[] } | null; markdown?: string; next: string }> {
  const res = await fetch(`${BASE_URL}/api/v1/pages/${slug}/review`, { headers: { authorization: `Bearer ${space.key}` } });
  expect(res.status).toBe(200);
  return res.json();
}

async function waitPath(page: Page, id: string) {
  await page.waitForURL((u) => u.pathname === `/p/${id}`, { timeout: 8000 });
  await page.locator('h1').waitFor();
}

/** 提交栏里的按钮（看得见的）。 */
function dockButtons(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.dock .submit-bar button')]
      .filter((b) => b.getClientRects().length > 0)
      .map((b) => ({ name: (b.getAttribute('aria-label') || b.textContent || '').trim(), primary: b.classList.contains('primary') })),
  );
}

/** 一个空间里先发一份方案、再发一份汇报：待处理列表按更新时间倒序，汇报排第一、方案第二。 */
async function seed(account: Session, name: string, report = 'report.md'): Promise<{ space: SpaceRef; plan: PageRef; report: PageRef }> {
  const space = await createSpace(name, account);
  const plan = await space.publish(planMd('plan-1', '一份方案'));
  await new Promise((r) => setTimeout(r, 20));
  const rep = await space.publish(fixture(report, { slug: 'report-1', title: '一份汇报' }));
  return { space, plan, report: rep };
}

test('打开汇报：页头标「汇报」「待阅」，汇报概要卡，提交栏只有「已阅」；关键数字、折叠块、图片都显示，没有横向溢出', async ({ page, touch, account }, testInfo) => {
  const { report } = await seed(account, `打开 ${uniq(testInfo)}`);
  await openReview(page, touch, report.id);

  await test.step('页头和概要卡', async () => {
    await expect(page.locator('.chip.type-tag').first()).toHaveText('汇报');
    await expect(page.getByText('待阅', { exact: true }).first()).toBeVisible();
    const ov = page.locator('.overview.report-ov');
    await expect(ov).toContainText('不需要你做决定');
    await expect(ov.locator('.rp-outcome')).toContainText('部分完成');
    await expect(ov.locator('.rp-link').first()).toContainText('PR #13');
    await expect(ov.locator('.rp-link').first()).toContainText('github.com');
    await expect(ov.locator('.rp-link').nth(1)).toContainText('example.com');
    await expect(page.locator('.overview .todo')).toHaveCount(0);
  });

  await test.step('提交栏：只有一个主操作「已阅」，没有必答和三种结论', async () => {
    const bar = page.locator('.dock .submit-bar');
    await expect(bar).not.toContainText('必答');
    const buttons = await dockButtons(page);
    expect(buttons.filter((b) => b.primary).map((b) => b.name)).toEqual(['已阅']);
    for (const n of ['同意并提交', '要求修改', '否决']) expect(buttons.map((b) => b.name)).not.toContain(n);
  });

  await test.step('关键数字、折叠块、图片', async () => {
    await expect(page.locator('.doc .metrics .metric')).toHaveCount(4);
    await expect(page.locator('.doc .metrics')).toContainText('795 项通过');
    const fold = page.locator('details.fold').first();
    expect(await fold.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false);
    await fold.locator('summary').scrollIntoViewIfNeeded();
    await press(touch, fold.locator('summary'));
    await expect.poll(() => fold.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(true);
    const img = page.locator('.doc figure img').first();
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth)).toBe(960);
    const fit = await img.evaluate((i) => {
      const r = i.getBoundingClientRect();
      const body = i.closest('.doc-body')!.getBoundingClientRect();
      return { inside: r.left >= body.left - 0.5 && r.right <= body.right + 0.5, ratio: Math.round((r.width / r.height) * 100) / 100 };
    });
    expect(fit, '图片不超出正文，宽高比不变').toEqual({ inside: true, ratio: Math.round((960 / 420) * 100) / 100 });
    expect(await page.evaluate(() => Math.round(document.documentElement.scrollWidth - innerWidth)), '横向溢出（px）').toBeLessThanOrEqual(0);
  });
});

test('一下点完「已阅」：不弹确认框，自动进入下一份，提示「已阅」；Agent 取到 acknowledged、「不需要做什么」', async ({ page, touch, account }, testInfo) => {
  const { space, plan, report } = await seed(account, `已阅 ${uniq(testInfo)}`);
  await openReview(page, touch, report.id);
  await expect(page.locator('.q-pos').first()).toContainText('待处理');

  await press(touch, page.getByRole('button', { name: '已阅', exact: true }));
  // 不弹确认框：一下就提交，直接进入下一份（方案）
  await waitPath(page, plan.id);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const notice = page.locator('.advanced');
  await expect(notice).toContainText('已阅「一份汇报」');
  await expect(notice).toContainText('返回查看');
  expect(await page.evaluate(() => Math.round(scrollY))).toBe(0);

  const r = await agentReview(space, 'report-1');
  expect(r.status).toBe('collected');
  expect(r.review?.verdict).toBe('acknowledged');
  expect(r.next).toBe('用户已阅，没有意见，不需要做什么。');
  expect(r.markdown).not.toContain('## 决定');
});

test('写了批注和总评再「已阅」：按钮写明一起交出去，点一下完成；返回查看能撤回已阅；Agent 拿到批注、总评和按类型的下一步', async ({ page, touch, account }, testInfo) => {
  const { space, plan, report } = await seed(account, `批注 ${uniq(testInfo)}`);
  await openReview(page, touch, report.id);
  const block = await page.evaluate(() => [...document.querySelectorAll('.doc-body [data-block]')].find((e) => e.tagName !== 'H2' && (e.textContent ?? '').includes('试跑三次'))?.getAttribute('data-block') ?? null);
  expect(block).not.toBeNull();
  await annotateBlock(report, block!, '恢复演练的结果补一句', account);
  await openReview(page, touch, report.id);

  const ack = page.locator('.dock .submit-bar .btn.primary');
  await expect(ack).toHaveAccessibleName('已阅，提交 1 条批注');
  const input = page.locator('.dock input.comment');
  if (!(await input.isVisible())) await press(touch, page.locator('.dock .comment-toggle'));
  await input.fill('整体可以');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(ack).toHaveAccessibleName('已阅，提交 1 条批注和总评');

  await press(touch, ack);
  await waitPath(page, plan.id);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.advanced')).toContainText('已阅「一份汇报」，提交了 1 条批注和总评');

  await test.step('返回查看：已阅后的状态，可以撤回；撤回后批注和总评都还在', async () => {
    await press(touch, page.getByRole('link', { name: /^返回查看上一份/ }));
    await waitPath(page, report.id);
    await expect(page.locator('.dock .submit-bar')).toContainText('批注 1 条');
    await press(touch, page.locator('.dock').getByRole('button', { name: '撤回已阅', exact: true }));
    await expect(page.locator('.dock .submit-bar .btn.primary')).toHaveAccessibleName('已阅，提交 1 条批注和总评');
    await press(touch, page.locator('.dock .submit-bar .btn.primary'));
    await waitPath(page, plan.id);
  });

  const r = await agentReview(space, 'report-1');
  expect(r.review).toMatchObject({ verdict: 'acknowledged', comment: '整体可以' });
  expect(r.review?.annotations.map((a) => [a.kind, a.body])).toEqual([['comment', '恢复演练的结果补一句']]);
  expect(r.next).toContain('用户已阅，留下了 1 条批注（1 条评论）和总评。');
  expect(r.next).toContain('评论：');
  expect(r.next).toContain('总评：');
});

test('列表：汇报有「汇报」记号和「待阅」，类型筛选写进地址、只列汇报', async ({ page, touch, account }, testInfo) => {
  const { space, report } = await seed(account, `列表 ${uniq(testInfo)}`);
  await page.goto(`/s/${space.id}`);
  await expectVisible(page);
  const row = page.locator('.row', { hasText: '一份汇报' }).first();
  await expect(row.locator('.chip.type-tag')).toHaveText('汇报');
  await expect(row).toContainText('待阅');
  const planRow = page.locator('.row', { hasText: '一份方案' }).first();
  await expect(planRow.locator('.chip.type-tag')).toHaveCount(0);
  await expect(planRow).toContainText('待批阅');

  const seg = page.getByRole('group', { name: '按类型筛选' });
  await expect(seg).toContainText('汇报');
  await press(touch, seg.getByRole('link', { name: /^汇报/ }));
  await page.waitForURL((u) => u.searchParams.get('type') === 'report');
  await expect(page.locator('.row', { hasText: '一份汇报' })).toHaveCount(1);
  await expect(page.locator('.row', { hasText: '一份方案' })).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.row', { hasText: '一份方案' })).toHaveCount(0);
  await expect(page.locator('.row', { hasText: '一份汇报' })).toHaveCount(1);

  await press(touch, page.locator('.row a', { hasText: '一份汇报' }).first());
  await waitPath(page, report.id);
});

test('汇报页：悬浮元素合计挡住的高度不超过门槛（待阅、已阅），每段正文都能露出来', async ({ page, touch, size, account }, testInfo) => {
  const limit = MAX_COVER[size]!;
  const { space } = await seed(account, `遮挡 ${uniq(testInfo)}`);
  const long = await space.publish(fixture('report.md', { slug: 'report-long', title: '长汇报' }));
  await openReview(page, touch, long.id);
  await toMid(page);
  const cover = await page.evaluate(() => window.__ab.cover());
  note(testInfo, '遮挡（待阅）', `${cover.px}px（${(cover.ratio * 100).toFixed(1)}%）：${cover.items.join('；')}`);
  expect(cover.ratio, `待阅时挡住 ${cover.px}px：${cover.items.join('；')}`).toBeLessThanOrEqual(limit);

  const rev = await page.evaluate(async () => {
    for (const d of document.querySelectorAll('details.fold')) (d as HTMLDetailsElement).open = true;
    const doc = document.querySelector('.doc-body')!;
    const list = [...doc.querySelectorAll('[data-block] :is(p, li, h2, h3, tr, .alert, .metric, figure, summary)'), ...document.querySelectorAll('.overview .ov-summary, .overview .rp-link, .overview .rp-ask')];
    const fails: string[] = [];
    for (const el of list) {
      const r = await window.__ab.reveal(el);
      if (!r.ok) fails.push(`「${((el as HTMLElement).innerText || '').trim().slice(0, 14)}」被${r.over?.join('、') || '视口'}挡住（高 ${r.h}）`);
    }
    return { n: list.length, fails };
  });
  expect(rev.n, '检查的内容条数').toBeGreaterThan(20);
  expect(rev.fails, `${rev.n} 项里露不全的`).toEqual([]);

  const ro = await space.publish(fixture('report.md', { slug: 'report-ro', title: '已阅的长汇报' }));
  await submitReview(ro, 'approve', '', account);
  await openReview(page, touch, ro.id);
  await toMid(page);
  const roCover = await page.evaluate(() => window.__ab.cover());
  note(testInfo, '遮挡（已阅）', `${roCover.px}px（${(roCover.ratio * 100).toFixed(1)}%）：${roCover.items.join('；')}`);
  expect(roCover.ratio, `已阅时挡住 ${roCover.px}px：${roCover.items.join('；')}`).toBeLessThanOrEqual(limit);
});

test('汇报页：点进提交栏的总评框、打字、收起，页面不动', async ({ page, touch, account }, testInfo) => {
  const { space } = await seed(account, `打字 ${uniq(testInfo)}`);
  const long = await space.publish(fixture('report.md', { slug: 'report-typing', title: '打字用的长汇报' }));
  await openReview(page, touch, long.id);
  await toMid(page);
  const r = await steps(page, [
    [
      touch ? '点「总评」' : '点总评框',
      async () => {
        const toggle = page.locator('.dock .comment-toggle');
        const box = (await toggle.isVisible()) ? toggle : page.locator('.dock input.comment');
        const b = (await box.boundingBox())!;
        if (touch) await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
        else await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        await page.waitForTimeout(250);
        return page.evaluate(() => (document.activeElement?.classList.contains('comment') ? '' : '焦点不在总评框'));
      },
    ],
    ['打字', async () => void (await page.keyboard.type('abc 你好', { delay: 30 }))],
    ['收起', async () => void (await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()))],
  ]);
  expect(r.notes, r.detail).toEqual([]);
  expect(r.ok, r.detail).toBe(true);
  await expect(page.locator('.dock .submit-bar .btn.primary')).toHaveAccessibleName('已阅，提交总评');
});
