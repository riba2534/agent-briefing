/**
 * 工作台（/s/:spaceId/dashboard）：首屏说清等你定、在做、受阻各几件，事情很多时也看得到项目和变化；每一块都打得开、直接用地址打开、后退回到原处；
 * 页面开着时 Agent 又发了快照，不刷新就跟着变，正在看的、正在写的都不动；「都看过了」跨设备、不自动标、和批阅无关；
 * 搜索、筛选、深链接；去原页面处理；过时、来源取不到、接口出错和断网；别人的空间；快照里的 HTML 只当文字；键盘和触屏。
 * 数据用内置示例（support/api.ts 的 snapshot），时间都换成以现在为准。
 */
import { busySnapshot, createSpace, fixture, itemOf, putSnapshot, registerUser, snapshot, web, type PageRef, type Snapshot, type SpaceRef } from './support/api';
import { animationsDone, expect, expectVisible, note, openPage, openReview, press, pressAt, scrollYOf, shiftTabKey, tabKey, test, type Locator, type Page } from './support/test';

const VIEWS = [
  { view: 'overview', tab: '概览', sees: '家庭照片归档' },
  { view: 'tasks', tab: '任务', sees: '修手机上的目录遮挡' },
  { view: 'timeline', tab: '动态', sees: '2020 年的照片搬完' },
  { view: 'decisions', tab: '待决定', sees: '旧硬盘上的照片要不要删' },
  { view: 'schedule', tab: '日程与承诺', sees: '月底前把 2019 年的相册发给家人' },
  { view: 'actions', tab: '自动代办', sees: '回复了一条读者留言' },
  { view: 'materials', tab: '资料', sees: '目录说明' },
  { view: 'health', tab: '系统状态', sees: '日历接口昨晚超时两次，今早已恢复' },
];

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
const root = (space: SpaceRef) => `/s/${space.id}/dashboard/work-progress`;
/** 网页取工作台数据的接口（不含 /events、/templates 这些）。 */
const DATA_API = /\/api\/web\/spaces\/[^/]+\/dashboards\/work-progress(\?|$)/;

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

/**
 * 横向溢出的像素（大于 0 就是有横向滚动条）。和 clientWidth 比，不和 innerWidth 比：Chromium 模拟手机时 innerWidth 会跟着内容变宽，
 * 溢出了也看不出来。
 */
const overflowX = (page: Page) => page.evaluate(() => Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth));

/** 一份没有题目的短方案，点「同意」就能交。 */
const plan = (slug: string, title: string, item?: string) =>
  ['---', `title: ${title}`, `summary: ${title}，选一个做法。`, `slug: ${slug}`, ...(item ? [`item: ${item}`] : []), '---', '', '## 背景', '', '两种做法都试过，差别不大。'].join('\n');

/** 示例快照、「旧硬盘上的照片要不要删」对应的方案，另有一份只挂在「博客改版」下面、快照里没写的方案。 */
async function seed(space: SpaceRef, data: Snapshot = snapshot()): Promise<{ storage: PageRef; launch: PageRef }> {
  const storage = await space.publish(plan('photo-storage', '旧硬盘上的照片要不要删'));
  await space.publish(['---', 'title: 博客改版', 'type: item', 'slug: blog-redesign', 'summary: 新首页在试用。', 'state: working', '---', '', '## 现状', '', '正文。'].join('\n'));
  const launch = await space.publish(plan('blog-launch', '新首页什么时候换上', 'blog-redesign'));
  await putSnapshot(space, data);
  return { storage, launch };
}

/** 打开工作台，等内容出来；触屏尺寸先点一下左边的空白，进入触屏输入方式。 */
async function openDashboard(page: Page, touch: boolean, space: SpaceRef, query = ''): Promise<void> {
  await openPage(page, `${root(space)}${query}`);
  await page.locator('.db-content').waitFor();
  await expectVisible(page);
  if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));
  await expect(page.locator('html'), '输入方式').toHaveAttribute('data-input', touch ? 'touch' : 'mouse');
}

/** 同一个测试里再次回到前台：2 秒内的几次会合并成一次（foreground.ts 的 MERGE_MS），没触发就隔一会儿再来，直到 seen 通过。 */
const comeBack = (page: Page, seen: () => Promise<void>) =>
  expect(async () => {
    await toBackground(page);
    await toForeground(page);
    await seen();
  }).toPass({ timeout: 10_000 });

const tab = (page: Page, name: string) => page.locator('.db-tabs').getByRole('link', { name });
/** 工作台里的按钮：顶栏「当前空间」那个按钮的名字带着空间名，不限定范围会一起匹配上。 */
const button = (page: Page, name: string) => page.locator('.db-page').getByRole('button', { name });

/** 这些元素都能完整露出、不被顶栏和分块导航盖住；里面的链接和按钮点得到自己。 */
async function covered(page: Page, selector: string): Promise<{ n: number; fails: string[] }> {
  return page.evaluate(async (sel) => {
    const ab = window.__ab;
    const fails: string[] = [];
    const name = (el: Element) => `${el.className || el.tagName}「${((el as HTMLElement).innerText || '').trim().slice(0, 12)}」`;
    const els = [...document.querySelectorAll(sel)].filter((el) => ab.visible(el));
    for (const el of els) {
      const r = await ab.reveal(el);
      if (!r.ok) fails.push(`${name(el)} 被${r.over?.join('、') || '视口'}挡住（高 ${r.h}）`);
    }
    for (const el of els.flatMap((e) => [e, ...e.querySelectorAll('*')]).filter((e) => e.matches('a[href],button') && ab.visible(e))) {
      await ab.reveal(el);
      const hit = ab.hits(el);
      if (!hit.ok) fails.push(`${name(el)} 点到的是 ${hit.at}`);
    }
    return { n: els.length, fails };
  }, selector);
}

/** 单栏时概览里的项目是收着的：都点开。宽屏上没有展开按钮，什么都不做。刚换到概览时机器慢的话还没画出来，先等项目出来再数。 */
async function openCards(page: Page, touch: boolean): Promise<void> {
  await expect(page.locator('.db-cards')).toBeVisible();
  const closed = page.locator('.db-project-toggle[aria-expanded="false"]').filter({ visible: true });
  while ((await closed.count()) > 0) await press(touch, closed.first());
}

/** 概览里收着的（等你定的、项目、「还有 N 个项目」）一次全打开，量布局用；不管按钮这时露不露着。 */
async function openAll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    document.querySelectorAll<HTMLElement>('.db-content button[aria-expanded="false"]').forEach((b) => b.click());
    await window.__ab.frame();
  });
  await expect(page.locator('.db-content button[aria-expanded="false"]')).toHaveCount(0);
}

/** 往下滚到页头整个看不见。 */
async function scrollPastHead(page: Page): Promise<void> {
  await page.locator('.db-head').evaluate((el) => window.scrollTo({ top: scrollY + el.getBoundingClientRect().bottom + 24, behavior: 'instant' }));
  await page.evaluate(() => window.__ab.settle());
  await expect(page.locator('.db-head')).not.toBeInViewport();
}

/** 元素上沿离视口顶部多远。 */
const topOf = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().top);

test('打开固定地址：首屏说清等你定、在做、受阻各几件，项目卡片写着阶段和下一步；没有横向溢出，关键内容没被盖住', async ({ page, touch, space }, testInfo) => {
  await seed(space);
  await openPage(page, `/s/${space.id}/dashboard`);
  await page.waitForURL(`**${root(space)}`);
  await openDashboard(page, touch, space);

  const says = page.locator('.db-says');
  await expect(says).toHaveText('3 件等你定，2 件在做，1 件受阻，1 件在等');
  await expect(says).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.db-need').first().locator('h3')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.db-need').first().locator('h3')).toHaveText('旧硬盘上的照片要不要删');
  await expect(page.locator('.db-stuck a')).toHaveText(['家庭照片归档']);

  const card = page.locator('.db-project', { hasText: '家庭照片归档' }).first();
  await expect(card.locator('h3')).toHaveText('家庭照片归档');
  await expect(card.locator('.db-project-head .chip')).toHaveText('迁移');
  for (const part of ['h3', '.chip', '.status', '.db-project-sum']) await expect(card.locator(part).first(), `第一个项目的 ${part} 在首屏`).toBeInViewport({ ratio: 1 });
  await openCards(page, touch);
  await expect(card.locator('.db-project-next')).toContainText('搬 2020 年之后的，搬完再核对一遍总数');
  const nextBottom = await card.locator('.db-project-next').evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
  const { width, height } = page.viewportSize()!;
  note(testInfo, '第一个项目的下一步', `下沿 ${nextBottom}px，视口高 ${height}px`);
  // 宽屏上项目不收，下一步也在首屏；单栏时点开才有
  if (width >= 1180) expect(nextBottom, '第一个项目的阶段和下一步在首屏').toBeLessThanOrEqual(height);

  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  // 「最近的变化」在宽屏上自己就粘着，不拿它和自己比
  const res = await covered(page, '.db-head-btns, .db-says, .db-need, .db-project-head, .db-project-sum, .db-project-next, .db-work, .db-quiet li');
  expect(res.n).toBeGreaterThanOrEqual(12);
  expect(res.fails).toEqual([]);
  await expect(page.locator('.db-change').first()).toBeVisible();
});

/** 「还有 n 件等你定」那一行。这份数据里每件都有截止；其中几件快到期要看现在几点。 */
const restText = (n: number) => new RegExp(`^还有 ${n} 件等你定，其中 ${n} 件有截止(（\\d+ 件快到期）)?，看全部$`);

/** 首屏（没滚动时）整个露出来的这些元素，返回它们的文字。 */
const inFirstScreen = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    if (scrollY !== 0) throw new Error('页面已经滚动过了');
    return [...document.querySelectorAll<HTMLElement>(sel)].filter((el) => el.checkVisibility() && el.getBoundingClientRect().bottom <= innerHeight).map((el) => el.innerText.trim());
  }, selector);

test('事情很多时（15 件等你定、9 个项目、291 件任务、200 条动态）：首屏仍看得出件数、最急的几件、哪些项目在做什么、哪个受阻；变化在首屏，单栏时在第二屏以内', async ({ page, touch, space }, testInfo) => {
  await putSnapshot(space, busySnapshot());
  await openDashboard(page, touch, space);
  const { width, height } = page.viewportSize()!;
  const phone = width < 600;
  const columns = width >= 1180;

  expect(await inFirstScreen(page, '.db-says')).toEqual(['15 件等你定，22 件在做，3 件受阻，20 件在等']);
  expect(await inFirstScreen(page, '.db-stuck a'), '受阻的是哪几个项目').toEqual(phone ? ['示例项目 3', '示例项目 4'] : ['示例项目 3', '示例项目 4', '示例项目 5']);
  // 最急的在最前面：截止写在任务上的也算
  expect((await inFirstScreen(page, '.db-need h3')).map((s) => s.split('：')[0])).toEqual(phone ? ['第 1 件要定的'] : ['第 1 件要定的', '第 2 件要定的', '第 3 件要定的']);
  expect(await inFirstScreen(page, '.db-needs .db-more')).toEqual([expect.stringMatching(restText(phone ? 14 : 12))]);

  // 名字、阶段、状态、现状都露出来才算看得到一个项目；宽屏上还要看得到一件在做的
  const parts = ['h3', '.chip', '.db-project-head .status', '.db-project-sum', ...(columns ? ['.db-work:has(.mark.halo)'] : [])];
  const cards = await Promise.all(parts.map((p) => inFirstScreen(page, `.db-project[data-lead] ${p}`)));
  note(testInfo, '首屏看得到的项目', `${cards[0]!.join('、')}；视口 ${width}×${height}`);
  // iPad 横屏只有 820 高，看得到一个整的
  for (const [i, seen] of cards.entries()) expect(seen.length, `首屏露出几个项目的 ${parts[i]}`).toBeGreaterThanOrEqual(height < 844 ? 1 : 2);

  if (columns) expect((await inFirstScreen(page, '.db-change')).length, '首屏看得到几处变化').toBeGreaterThanOrEqual(2);
  else {
    const bottom = await page.locator('.db-change').nth(1).evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
    note(testInfo, '第二处变化', `下沿 ${bottom}px，两屏 ${height * 2}px`);
    expect(bottom, '前两处变化在第二屏以内').toBeLessThanOrEqual(height * 2);
  }
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
});

test('收着的点一下就展开、再点收起：等你定的看得到建议和影响，单栏时项目看得到下一步和手上的事；来了新快照还开着', async ({ page, touch, space }) => {
  const data = busySnapshot();
  await putSnapshot(space, data);
  await openDashboard(page, touch, space);
  const columns = page.viewportSize()!.width >= 1180;

  const need = page.locator('.db-need').first();
  const inside = [need.getByText('第 1 件建议按时间排'), need.getByText('第 1 件晚定一天，清单晚一天'), need.getByText('两种办法都试过'), need.getByText('在和 Agent 的对话里告诉它')];
  for (const x of inside) await expect(x).toBeHidden();
  // 点标题那里就行，不用对准按钮
  await pressAt(page, touch, need.locator('h3'));
  for (const x of inside) await expect(x).toBeVisible();
  await expect(page.locator('.db-need').nth(1).locator('.db-need-rec')).toBeHidden();

  const cards = page.locator('.db-project[data-lead]').filter({ visible: true });
  const more = button(page, '还有 4 个项目');
  const [next, work] = [cards.first().locator('.db-project-next'), cards.first().locator('.db-work')];
  if (columns) {
    await expect(cards).toHaveCount(9);
    await expect(more).toBeHidden();
    await expect(page.locator('.db-project-toggle').first()).toBeHidden();
  } else {
    await expect(cards).toHaveCount(5);
    await expect(next).toBeHidden();
    // 点那句现状就行，不用对准按钮。上面那一件展开以后，它可能在屏幕外面
    await cards.first().locator('.db-project-sum').scrollIntoViewIfNeeded();
    await pressAt(page, touch, cards.first().locator('.db-project-sum'));
    await press(touch, more);
    await expect(cards).toHaveCount(9);
  }
  await expect(next).toContainText('核对完交给另一位复核');
  await expect(next).toBeVisible();
  // 等你定的再多，也列得出在做的
  await expect(work.filter({ hasText: '在做' }).first()).toBeVisible();

  await toBackground(page);
  itemOf(data.projects, 'p0').next = '复核的人已经约好';
  await putSnapshot(space, data);
  await toForeground(page);
  await expect(next).toContainText('复核的人已经约好');
  await expect(next).toBeVisible();
  await expect(inside[0]!).toBeVisible();

  await press(touch, need.locator('.db-need-toggle'));
  for (const x of inside) await expect(x).toBeHidden();
  if (!columns) {
    await press(touch, page.locator('.db-more-projects'));
    await expect(cards).toHaveCount(5);
    await press(touch, cards.first().locator('.db-project-toggle'));
    await expect(next).toBeHidden();
  }
});

test('正在看的时候来了更急的：点开的那一件、摊开的那一两件还列着，也没有自己收起；点开的项目排到后面去也还列着', async ({ page, touch, space }) => {
  const phone = page.viewportSize()!.width < 744;
  const columns = page.viewportSize()!.width >= 1180;
  const soon = (i: number) => ({ id: `soon-${i}`, project_id: 'p8', title: `更急的第 ${i + 1} 件`, state: 'open', due_at: new Date(Date.now() + (i + 1) * 60_000).toISOString(), recommendation: '先办这件' });
  const refresh = async (data: Snapshot) => {
    await putSnapshot(space, data);
    await comeBack(page, () => expect(page.locator('.db-need h3').first()).toHaveText('更急的第 1 件', { timeout: 1500 }));
  };
  const need = (i: number) => page.locator('.db-need', { hasText: `第 ${i} 件要定的` });
  const more = page.locator('.db-needs .db-more').filter({ visible: true });

  // 很多件：点开手机上唯一的一件、别的尺寸的第三件，再来三件更急的
  const lots = busySnapshot();
  await putSnapshot(space, lots);
  await openDashboard(page, touch, space);
  const reading = need(phone ? 1 : 3);
  await press(touch, reading.locator('.db-need-toggle'));
  if (!columns) await press(touch, page.locator('.db-project', { hasText: '示例项目 5' }).locator('.db-project-toggle'));
  lots.decisions.push(soon(0), soon(1), soon(2));
  // 点开的第 5 个项目没有等你定的了：从前五个里排到最后
  lots.decisions = lots.decisions.filter((d) => d.project_id !== 'p4');
  for (const t of lots.tasks) if (t.project_id === 'p4' && t.state === 'needs_you') t.state = 'done';
  await refresh(lots);
  await expect(reading.locator('.db-need-rec')).toBeVisible();
  const listed = await page.locator('.db-need').filter({ visible: true }).count();
  expect(listed, '最急的几件，加上正在看的').toBe(phone ? 2 : 4);
  const total = Number((await page.locator('.db-say-needs b').textContent())!);
  await expect(more).toHaveText(restText(total - listed));
  if (!columns) await expect(page.locator('.db-project', { hasText: '示例项目 5' }).locator('.db-project-next')).toBeVisible();
  // 收起以后还在原处，不会一点就没了
  await press(touch, reading.locator('.db-need-toggle'));
  await expect(reading.locator('.db-need-rec')).toBeHidden();
  await expect(reading).toBeVisible();

  // 只有两件、手机以外都摊开着：来了第三件，那两件还摊开着
  const two = busySnapshot({ needs: 2 });
  await putSnapshot(space, two);
  await openDashboard(page, touch, space);
  await expect(need(2)).toBeVisible();
  two.decisions.push(soon(0));
  await refresh(two);
  for (const i of [1, 2]) await expect(need(i).locator('.db-need-rec')).toBeVisible({ visible: !phone });
  await expect(need(2)).toBeVisible();
  await expect(more).toHaveCount(0);
  if (phone) return;
  // 件数多了，摊着的也能自己收起；又只剩两件时重新摊开，再来一件还开着
  const toggle = need(1).locator('.db-need-toggle');
  await expect(toggle).toHaveText('收起');
  await press(touch, toggle);
  await expect(need(1).locator('.db-need-rec')).toBeHidden();
  const third = two.decisions.pop()!;
  await putSnapshot(space, two);
  await comeBack(page, () => expect(page.locator('.db-need')).toHaveCount(2, { timeout: 1500 }));
  await expect(need(1).locator('.db-need-rec')).toBeVisible();
  two.decisions.push(third);
  await refresh(two);
  for (const i of [1, 2]) await expect(need(i).locator('.db-need-rec')).toBeVisible();
});

test('等你定的只有标题和去处时：手机以外没有展开按钮，直接去处理；手机上点开才有去处', async ({ page, touch, space }) => {
  for (const i of [1, 2, 3]) await space.publish(plan(`pick-${i}`, `挑一种做法 ${i}`));
  await putSnapshot(space, busySnapshot({ needs: 0 }));
  await openDashboard(page, touch, space);
  const phone = page.viewportSize()!.width < 744;
  const row = page.locator('.db-need').first();
  await expect(row.locator('h3')).toHaveText(/挑一种做法/);
  await expect(page.locator('.db-need-toggle').filter({ visible: true })).toHaveCount(phone ? 1 : 0);
  if (phone) await press(touch, row.locator('.db-need-toggle'));
  await press(touch, row.getByRole('link', { name: '去处理' }));
  await page.waitForURL('**/p/*');
});

test('等你定的一件没有、只有一两件、刚好三件，项目很多，标题很长：首屏都看得到项目，没有横向溢出；只有一两件时手机以外不用点就看得到建议', async ({ page, touch, space }) => {
  const long = '，把散在各处的照片、扫描件和旧手机里的视频全部收到一起，按年份和地点重新排一遍并且核对总数';
  const phone = page.viewportSize()!.width < 600;
  const scenes: [name: string, needs: number, options: Parameters<typeof busySnapshot>[0]][] = [
    ['一件没有', 0, { blocked: 0 }],
    ['一件', 1, { blocked: 1 }],
    ['两件', 2, {}],
    ['三件', 3, {}],
    ['项目很多', 15, { projects: 32 }],
    ['标题很长', 15, { long }],
  ];
  for (const [name, needs, options] of scenes) {
    await putSnapshot(space, busySnapshot({ needs, ...options }));
    await openDashboard(page, touch, space);
    await expect(page.locator('.db-says'), name).toContainText(needs === 0 ? '没有等你定的事' : `${needs} 件等你定`);
    const listed = needs > 2 ? (phone ? 1 : 3) : needs;
    await expect(page.locator('.db-need').filter({ visible: true }), name).toHaveCount(listed);
    await expect(page.locator('.db-needs .db-more').filter({ visible: true }), `${name}：看全部`).toHaveCount(needs > listed ? 1 : 0);
    await expect(page.locator('.db-need-rec').filter({ visible: true }), `${name}：不用点就看得到的建议`).toHaveCount(needs <= 2 && !phone ? needs : 0);
    // 摊开的也能再展开：关联任务、完整的截止在里面
    await expect(page.locator('.db-need-toggle').filter({ visible: true }), `${name}：展开按钮`).toHaveCount(listed);
    expect((await inFirstScreen(page, '.db-project[data-lead] .db-project-head')).length, `${name}：首屏看得到的项目`).toBeGreaterThanOrEqual(1);
    for (const state of ['收着', '全展开']) {
      if (state === '全展开') await openAll(page);
      expect(await overflowX(page), `${name}（${state}）横向溢出（px）`).toBeLessThanOrEqual(0);
      const wide = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.db-overview *')]
          .filter((el) => el.checkVisibility() && el.getClientRects().length > 0 && el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
          .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
      );
      expect([...new Set(wide)], `${name}（${state}）伸出屏幕右边的元素`).toEqual([]);
    }
  }
});

test('长标题、长英文单词能换行：每一块都没有横向溢出，标题不被截断', async ({ page, touch, space }) => {
  const word = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft-0123456789';
  const long = `把散在各处的照片、扫描件和旧手机里的视频全部收到一起，按年份和地点重新排一遍并且核对总数 ${word}`;
  const data = snapshot();
  for (const list of [data.tasks, data.events, data.decisions, data.commitments, data.agenda, data.actions]) for (const x of list) x.title = long;
  for (const p of data.projects) Object.assign(p, { name: long, stage: '第二轮核对（含补搬）', summary: `${long}${long}`, next: long, owner: word });
  for (const t of data.tasks) Object.assign(t, { owner: word, summary: long, next: long });
  for (const d of data.decisions) Object.assign(d, { recommendation: long, impact: long });
  data.health.issues.push(word);
  await seed(space, data);
  for (const { view } of [...VIEWS, { view: 'project' }]) {
    await openDashboard(page, touch, space, view === 'project' ? '?project=photo-archive' : `?view=${view}`);
    if (view === 'overview') await openAll(page);
    const title = page.locator('.db-content :is(h2, h3, h4, .ds-title, .db-change-title)', { hasText: word }).first();
    if (view !== 'health') await expect(title, view).toBeVisible();
    expect(await overflowX(page), `${view} 横向溢出（px）`).toBeLessThanOrEqual(0);
    // 页面没有横向滚动，不代表里面没有被裁掉的：标题的内容不能比它自己宽，也不能伸出视口
    const cut = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.db-content :is(h2, h3, h4, .ds-title, .db-change-title, .db-work-title, .db-need p)')]
        .filter((el) => el.getClientRects().length > 0 && (el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5))
        .map((el) => `${el.className || el.tagName} ${el.scrollWidth}/${el.clientWidth}`),
    );
    expect(cut, `${view} 里被截断的标题`).toEqual([]);
  }
});

test('每一块都从导航打得开、直接用地址也打得开；导航能滑到最后一块；点进项目再后退回到原来的位置', async ({ page, touch, space }) => {
  await seed(space);
  await openDashboard(page, touch, space);
  for (const { view, tab: name, sees } of [...VIEWS.slice(1), VIEWS[0]!]) {
    await press(touch, tab(page, name));
    await page.waitForURL(`**?view=${view}`);
    await expect(tab(page, name)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.db-content').getByText(sees).first()).toBeVisible();
    expect(await overflowX(page), `${name} 横向溢出（px）`).toBeLessThanOrEqual(0);
  }
  for (const { view, tab: name, sees } of VIEWS) {
    await openPage(page, `${root(space)}?view=${view}`);
    await expect(page.locator('.db-content').getByText(sees).first()).toBeVisible();
    await expect(tab(page, name)).toBeInViewport({ ratio: 1 });
  }

  // 往下看了一截再换块：从那一块的开头看起，标题露在导航下面
  await openDashboard(page, touch, space);
  for (const name of ['任务', '动态']) {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await page.evaluate(() => window.__ab.settle());
    await press(touch, tab(page, name));
    await expect(tab(page, name)).toHaveAttribute('aria-current', 'page');
    await page.evaluate(() => window.__ab.settle());
    const title = page.locator('.db-content h2').first();
    await expect(title).toContainText(name);
    expect(await title.evaluate((el) => ({ clear: window.__ab.clear(el), over: window.__ab.overlaps(window.__ab.rect(el)) })), `${name} 的标题`).toEqual({ clear: true, over: [] });
  }

  // 导航从头滑到尾，最后一块整个露出来、点得到
  await openDashboard(page, touch, space);
  const last = tab(page, '系统状态');
  await page.locator('.db-tabs').evaluate((el) => el.scrollTo({ left: el.scrollWidth, behavior: 'instant' }));
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await last.evaluate((el) => window.__ab.hits(el)), '最后一块点得到').toEqual({ ok: true });

  // 点进项目详情，后退回到原来的位置
  const card = page.locator('.db-project', { hasText: '阳台传感器' });
  await card.evaluate((el) => window.scrollTo({ top: scrollY + el.getBoundingClientRect().top - 260, behavior: 'instant' }));
  await page.evaluate(() => window.__ab.settle());
  const before = await scrollYOf(page);
  if (page.viewportSize()!.height < 1000) expect(before).toBeGreaterThan(0);
  await press(touch, card.locator('h3 a'));
  await page.waitForURL('**?project=garden-sensor');
  await expect(page.locator('.ds-pd-name h2')).toHaveText('阳台传感器');
  await expect(page.locator('.ds-now')).toContainText('收到配件后更换并校准');
  expect(await overflowX(page), '项目详情横向溢出（px）').toBeLessThanOrEqual(0);
  await page.goBack();
  await expect(card).toBeVisible();
  await expect.poll(() => scrollYOf(page), { message: '后退后的滚动位置' }).toBeCloseTo(before, -0.5);
});

test('页面开着时 Agent 又发了快照：回到前台就更新；展开的任务、搜索的字、焦点和滚动位置都不变，提示有新变化', async ({ page, touch, space }) => {
  const data = snapshot();
  for (let i = 0; i < 14; i++) data.tasks.push({ id: `copy-${i}`, project_id: 'photo-archive', title: `搬第 ${i + 1} 箱冲洗的照片`, state: 'discovered', summary: '还没开始扫。', updated_at: minutesAgo(600 + i).toISOString() });
  await seed(space, data);
  await openDashboard(page, touch, space, '?view=tasks');
  const row = page.locator('#task-photo-copy');
  await press(touch, row.locator('summary'));
  await expect(row.locator('details')).toHaveAttribute('open', '');
  const search = page.getByRole('searchbox');
  await press(touch, search);
  await search.pressSequentially('搬');
  await page.waitForURL(/[?&]q=/);
  await expect(page.locator('#task-blog-toc')).toHaveCount(0);
  await scrollPastHead(page);
  const [y, top] = [await scrollYOf(page), await topOf(row)];

  await toBackground(page);
  itemOf(data.tasks, 'photo-copy').summary = '已搬 6 个文件夹，还剩 2 个。';
  data.events.unshift({ id: 'ev-new', project_id: 'photo-archive', task_id: 'photo-copy', kind: 'progress', at: new Date().toISOString(), title: '2021 年的照片搬完' });
  await putSnapshot(space, data);
  await toForeground(page);

  await expect(row).toContainText('已搬 6 个文件夹，还剩 2 个。');
  // 任务变了，又记了一条它的动态：是同一件事，算一处
  await expect(page.locator('.db-arrived')).toHaveText('有 1 处新变化');
  await expect(row.locator('details')).toHaveAttribute('open', '');
  await expect(search).toHaveValue('搬');
  await expect(search).toBeFocused();
  expect(await scrollYOf(page), '滚动位置').toBe(y);
  expect(Math.abs((await topOf(row)) - top), '展开的任务在屏幕上的位置').toBeLessThanOrEqual(1);

  // 点提示：到概览里「最近的变化」，提示收起
  // 按坐标点：locator.click() 会先把它「滚进视口」，页面一动它就收起来了，那一下不是用户操作
  await animationsDone(page, '.db-arrived');
  await pressAt(page, touch, page.locator('.db-arrived-go'));
  await page.waitForURL('**?view=overview');
  await expect(page.locator('#changes')).toBeFocused();
  await expect(page.locator('#changes')).toContainText('2021 年的照片搬完');
  await page.evaluate(() => window.__ab.settle());
  // 宽屏上这一块自己也粘着，不能用「和悬浮元素重叠」判断，看点不点得到
  expect(await page.locator('#changes h2').evaluate((el) => window.__ab.unobscured(el)), '「最近的变化」的标题露在导航下面').toBe(true);
  await expect(page.locator('.db-arrived, .db-head-arrived')).toHaveCount(0);
});

test('看动态看到一半时上面来了几条新的：正在看的那一条留在原处', async ({ page, touch, space }) => {
  const data = snapshot();
  for (let i = 0; i < 40; i++) data.events.push({ id: `old-${i}`, project_id: 'photo-archive', kind: 'progress', at: minutesAgo(3000 + i * 45).toISOString(), title: `第 ${40 - i} 箱照片扫完`, detail: '抽查过，都能打开。' });
  await seed(space, data);
  await openDashboard(page, touch, space, '?view=timeline');
  const reading = page.locator('[data-event="old-20"]');
  await reading.evaluate((el) => window.scrollTo({ top: scrollY + el.getBoundingClientRect().top - innerHeight / 2, behavior: 'instant' }));
  await page.evaluate(() => window.__ab.settle());
  const top = await topOf(reading);

  await toBackground(page);
  for (const i of [1, 2, 3]) data.events.unshift({ id: `new-${i}`, project_id: 'photo-archive', kind: 'progress', at: new Date().toISOString(), title: `新搬完第 ${i} 批`, detail: '都核对过。' });
  await putSnapshot(space, data);
  await toForeground(page);
  await expect(page.locator('[data-event="new-3"]')).toBeAttached();
  await page.evaluate(() => window.__ab.settle());
  expect(Math.abs((await topOf(reading)) - top), '正在看的那一条移动了（px）').toBeLessThanOrEqual(2);
  await expect(page.locator('.db-arrived')).toContainText('有 3 处新变化');
});

test('新变化的提示：停在最上面时写在页头里，滚下去以后浮在导航下面；都不盖住别的能点的东西、不推动内容', async ({ page, touch, space }) => {
  const data = snapshot();
  // 高的屏幕上，几个收着的项目不够一屏：多放几个、都打开，页头才滚得出去
  for (let i = 0; i < 12; i++) {
    data.projects.push({ id: `more-${i}`, name: `别的事 ${i + 1}`, stage: '进行中', summary: '按计划在做。', next: '做完这一件再看下一件。' });
    data.tasks.push({ id: `more-task-${i}`, project_id: `more-${i}`, title: `别的事 ${i + 1} 的第一件`, state: 'running' });
  }
  await seed(space, data);
  await openDashboard(page, touch, space);
  await openAll(page);
  const change = async (summary: string) => {
    await toBackground(page);
    itemOf(data.tasks, 'photo-copy').summary = summary;
    await putSnapshot(space, data);
    await toForeground(page);
  };
  /** 和提示叠在一起的、别的能点的东西。 */
  const under = (selector: string) =>
    page.evaluate((sel) => {
      const tip = window.__ab.rect(document.querySelector(sel)!);
      return [...document.querySelectorAll<HTMLElement>('.topbar :is(a, button), .db-head :is(a, button), .db-nav a')]
        .filter((el) => window.__ab.visible(el) && !el.matches(sel))
        .filter((el) => {
          const r = window.__ab.rect(el);
          return r.left < tip.right - 1 && r.right > tip.left + 1 && r.top < tip.bottom - 1 && r.bottom > tip.top + 1;
        })
        .map((el) => el.innerText.trim());
    }, selector);
  const says = page.locator('.db-says');
  const at0 = await topOf(says);
  await change('已搬 6 个文件夹，还剩 2 个。');
  await expect(page.locator('.db-head-arrived')).toHaveText('有 1 处新变化');
  await expect(page.locator('.db-arrived')).toHaveCount(0);
  expect(await scrollYOf(page)).toBe(0);
  expect(await topOf(says), '内容没被推下去').toBeCloseTo(at0, 0);
  expect(await under('.db-head-arrived')).toEqual([]);

  // 一点点往下滚：不管停在哪，提示总有一处看得见（页头那句正在滚到顶栏底下、还露着一部分的也算）
  const end = await page.locator('.db-head').evaluate((el) => Math.ceil(el.getBoundingClientRect().bottom) + 24);
  const lost: number[] = [];
  for (let y = 0; y <= end; y += 12) {
    await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), y);
    const seen = () =>
      page.evaluate(() => {
        const bar = document.querySelector('.topbar')!.getBoundingClientRect().bottom;
        const [head, floating] = ['.db-head-arrived', '.db-arrived-go'].map((sel) => document.querySelector(sel));
        return (!!floating && window.__ab.hits(floating).ok) || (!!head && head.getBoundingClientRect().bottom > bar);
      });
    if (!(await seen())) {
      await page.waitForTimeout(400); // 换成浮着的要等一下观察器和入场动画
      if (!(await seen())) lost.push(y);
    }
  }
  expect(lost, '这些滚动位置上看不到提示').toEqual([]);

  await scrollPastHead(page);
  await animationsDone(page, '.db-arrived');
  expect(await under('.db-arrived')).toEqual([]);
  // 已经浮着的时候再来一处：正在看的不动
  const card = page.locator('.db-project h3').last();
  const before = await topOf(card);
  itemOf(data.projects, 'garden-sensor').next = '配件到了，周末换。';
  await putSnapshot(space, data);
  await comeBack(page, () => expect(page.locator('.db-arrived')).toContainText('有 2 处新变化', { timeout: 1500 }));
  expect(Math.abs((await topOf(card)) - before), '正在看的移动了（px）').toBeLessThanOrEqual(1);
  // 不看：关掉以后哪里都没有了
  await pressAt(page, touch, page.getByRole('button', { name: '不看这个提示' }));
  await expect(page.locator('.db-arrived, .db-head-arrived')).toHaveCount(0);
});

test('一直开着不动：轮询自己取到新的内容', async ({ page, touch, size, space }) => {
  test.skip(size !== 'desktop' && size !== 'phone', '要真等一轮（20 秒），和尺寸无关，只在电脑和手机上跑');
  const data = snapshot();
  await seed(space, data);
  await openDashboard(page, touch, space);
  itemOf(data.projects, 'photo-archive').next = '只剩 2023 年的了。';
  await openCards(page, touch);
  await putSnapshot(space, data);
  await expect(page.locator('.db-project-next', { hasText: '只剩 2023 年的了。' })).toBeVisible({ timeout: 30_000 });
});

test('两台设备：刷新和切换分块不会自己标已读；一边点「都看过了」，另一边回到前台后「新」就没了；待批的方案还是待批', async ({ page, browser, context, touch, account, space }) => {
  const data = snapshot();
  const { launch } = await seed(space, data);
  await openDashboard(page, touch, space, '?view=tasks');
  await expect(page.locator('.db-head-hint')).toContainText('不代表同意任何事');
  await press(touch, button(page, '都看过了'));
  await expect(page.locator('.db-head-meta')).toContainText('上次看过之后没有新变化');

  itemOf(data.tasks, 'blog-toc').state = 'reviewing';
  await putSnapshot(space, data);
  const other = await browser.newContext({ ...test.info().project.use, storageState: await context.storageState() });
  try {
    const phone = await other.newPage();
    const isNew = (p: Page) => p.locator('#task-blog-toc .db-new');
    await openDashboard(page, touch, space, '?view=tasks');
    await openPage(phone, `${root(space)}?view=tasks`);
    await expect(isNew(phone)).toHaveText('新');

    // 刷新、换到别的块再回来，仍然是新的；服务器上记的也没动
    await page.reload();
    await expect(isNew(page)).toHaveText('新');
    for (const { tab: name } of VIEWS) await press(touch, tab(page, name));
    await press(touch, tab(page, '任务'));
    await expect(isNew(page)).toHaveText('新');
    const read = () => web<{ read: { revision: number } }>('GET', `/spaces/${space.id}/dashboards/work-progress`, undefined, account).then((r) => r.read.revision);
    expect(await read()).toBe(1);

    await press(touch, button(page, '都看过了'));
    await expect(isNew(page)).toHaveCount(0);
    expect(await read()).toBe(2);
    await toBackground(phone);
    await toForeground(phone);
    await expect(isNew(phone)).toHaveCount(0);
    await expect(phone.locator('.db-head-meta')).toContainText('上次看过之后没有新变化');

    // 已读只记看到哪里：方案还是待批，工作台上照样列着
    const { page: detail } = await web<{ page: { status: string } }>('GET', `/pages/${launch.id}`, undefined, account);
    expect(detail.status).toBe('pending');
    await press(touch, tab(page, '待决定'));
    await expect(page.locator(`[data-ask="${launch.id}"]`)).toContainText('去处理');
  } finally {
    await other.close();
  }
});

test('任务：搜索、按状态和谁在做筛选写进地址；没有结果时能清除；?task= 展开那一条并滚到看得见的地方', async ({ page, touch, space }) => {
  await seed(space);
  await openDashboard(page, touch, space, '?view=tasks');
  const shown = () => page.locator('.ds-view [data-task]:visible').evaluateAll((els) => els.map((e) => e.getAttribute('data-task')).sort());

  await page.getByRole('searchbox').fill('照片');
  await expect.poll(shown).toEqual(['photo-copy', 'photo-verify']);
  await expect(page).toHaveURL(/[?&]q=/);
  await page.getByRole('searchbox').fill('');
  await expect(page).not.toHaveURL(/[?&]q=/);

  await press(touch, page.locator('.ds-choice', { hasText: '返工中' }));
  await expect(page).toHaveURL(/state=rework/);
  await expect.poll(shown).toEqual(['blog-toc']);
  await page.getByLabel('按谁在做筛选').selectOption('整理助手');
  await expect(page).toHaveURL(/owner=/);
  await expect(page.locator('.ds-nomatch')).toContainText('没有符合条件的任务');
  await press(touch, button(page, '清除筛选'));
  await expect(page).not.toHaveURL(/state=|owner=|q=/);
  await expect.poll(shown).toEqual(['blog-toc', 'garden-probe', 'loose-domain', 'photo-copy', 'photo-verify']);
  await page.getByLabel('按谁在做筛选').selectOption('整理助手');
  await expect.poll(shown).toEqual(['photo-copy']);

  // 深链接：一条没做完的，一条收在「已完成」里的
  for (const [id, sees] of [['garden-probe', '下次核对'], ['blog-home', '新首页']] as const) {
    await openDashboard(page, touch, space, `?task=${id}`);
    const row = page.locator(`#task-${id}`);
    await expect(row.locator('details')).toHaveAttribute('open', '');
    await expect(row).toContainText(sees);
    await expect(row.locator('.ds-title')).toBeInViewport({ ratio: 1 });
    await expect.poll(() => row.locator('summary').evaluate((el) => window.__ab.overlaps(window.__ab.rect(el))), { message: `${id} 没被顶栏、导航盖住` }).toEqual([]);
    await expect(tab(page, '任务')).toHaveAttribute('aria-current', 'page');
  }
});

test.describe('去处理', () => {
  // 提交以后会找下一份：用自己的账号，不受并行的其他测试影响
  test.use({ ownAccount: true });

  /** 在批阅页上同意并提交，等它离开这一份（有下一份时自动进入）或者说「批完了」。 */
  async function approve(page: Page, touch: boolean, target: PageRef) {
    await page.waitForURL(`**/p/${target.id}`);
    await page.locator('.dock .submit-bar').waitFor();
    await press(touch, page.getByRole('button', { name: '同意并提交' }));
    const submitted = page.waitForResponse((r) => r.url().includes('/review/submit') && r.ok());
    await press(touch, page.getByRole('dialog').getByRole('button', { name: '确认提交' }));
    await submitted;
  }

  test('「去处理」进到原来的批阅页，在那里提交后工作台上不再列它；工作台上没有同意、批准的按钮', async ({ page, touch, space }) => {
    const { storage, launch } = await seed(space);
    for (const { view } of VIEWS) {
      await openDashboard(page, touch, space, `?view=${view}`);
      await expect(page.locator('.db-page').getByRole('button', { name: /同意|批准|通过|否决|执行|提交/ }), view).toHaveCount(0);
    }
    await openDashboard(page, touch, space, '?view=decisions');
    await expect(tab(page, '待决定')).toContainText('3');
    const row = page.locator(`[data-ask="${launch.id}"]`);
    await expect(row).toContainText('新首页什么时候换上');
    await press(touch, row.getByRole('link', { name: '去处理' }));
    await approve(page, touch, launch);

    await openDashboard(page, touch, space, '?view=decisions');
    await expect(page.locator('[data-ask="dc-storage"]')).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(tab(page, '待决定')).toContainText('2');
    await openDashboard(page, touch, space);
    await expect(page.locator('.db-says')).toContainText('2 件等你定');
    await expect(page.locator('.db-content')).not.toContainText('新首页什么时候换上');

    // 快照里写了的那一条（待决定的 page 指着方案）也一样：Agent 还没来得及更新快照，也不能再当成等你定的
    // 手机上要先点开这一件；只剩两件时别的尺寸一直摊开
    const need = page.locator('.db-need', { hasText: '旧硬盘上的照片要不要删' });
    const more = need.locator('.db-need-toggle');
    if (await more.isVisible()) await press(touch, more);
    await press(touch, need.getByRole('link', { name: '去处理' }));
    await approve(page, touch, storage);
    await openDashboard(page, touch, space);
    await expect(page.locator('.db-says')).toContainText('1 件等你定');
    await expect(page.locator('.db-need', { hasText: '旧硬盘上的照片要不要删' })).toHaveCount(0);
  });
});

test('过时和来源取不到：16 分钟没核对一打开就提示；日历取不到时日程沿用上次的内容并写明是什么时候的', async ({ page, touch, space }) => {
  const data = snapshot();
  await putSnapshot(space, data, minutesAgo(30));
  data.agenda = [];
  data.health.state = 'error';
  Object.assign(itemOf(data.health.sources, 'calendar'), { state: 'error', detail: '日历接口超时' });
  await putSnapshot(space, data, minutesAgo(16));

  await openDashboard(page, touch, space, '?view=schedule');
  await expect(page.locator('.db-content .banner')).toContainText('已经 16 分钟没有核对，内容可能过时');
  await expect(page.locator('.db-content .banner')).toBeInViewport();
  const agenda = page.locator('.db-block', { has: page.getByRole('heading', { name: '日程', exact: true }) });
  await expect(agenda.locator('.db-source-notice')).toHaveText('日历暂时取不到，这里是 30 分钟前核对的内容');
  await expect(agenda).toContainText('一起看新首页');
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  await press(touch, tab(page, '系统状态'));
  await expect(page.locator('[data-source="calendar"]')).toContainText('日程用的是 30 分钟前核对的旧内容');

  // 恢复核对以后提示自己消失
  await toBackground(page);
  await putSnapshot(space, snapshot());
  await toForeground(page);
  await expect(page.locator('.db-content .banner')).toHaveCount(0);
});

test.describe('出错', () => {
  // 要拦页面发的请求：Service Worker 转发的请求 page.route 拦不到
  test.use({ serviceWorkers: 'block' });

  /** 旧内容还在，提示里说了原因，能重试。 */
  async function keepsOld(page: Page, reason: RegExp) {
    const banner = page.locator('.db-content .banner');
    await expect(banner).toContainText('没能取到新的内容', { timeout: 25_000 });
    await expect(banner).toContainText(reason);
    await expect(banner.getByRole('button', { name: '现在重试' })).toBeVisible();
    await expect(page.locator('.db-says')).toContainText('2 件在做');
    await expect(page.locator('.db-project', { hasText: '家庭照片归档' }).first()).toBeVisible();
    expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  }

  async function changeNext(space: SpaceRef, data: Snapshot) {
    itemOf(data.projects, 'photo-archive').next = '恢复以后才看到这一句。';
    await putSnapshot(space, data);
  }
  const recovered = async (page: Page, touch: boolean, timeout: number) => {
    await openCards(page, touch);
    await expect(page.locator('.db-project-next', { hasText: '恢复以后才看到这一句。' })).toBeVisible({ timeout });
    await expect(page.locator('.db-content .banner')).toHaveCount(0);
  };

  test('接口 500：旧内容还在，说明原因；点「现在重试」、或者什么都不点，恢复后都会更新', async ({ page, touch, space }) => {
    const data = snapshot();
    await seed(space, data);
    await openDashboard(page, touch, space);
    const fail = () => page.route(DATA_API, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"internal","message":"服务器出错"}}' }));
    await fail();
    await toBackground(page);
    await toForeground(page);
    await keepsOld(page, /服务器出错.*会自动重试/);
    await page.unroute(DATA_API);
    await press(touch, button(page, '现在重试'));
    await expect(page.locator('.db-content .banner')).toHaveCount(0);

    // 不点：过几秒自己再取
    await fail();
    await comeBack(page, () => expect(page.locator('.db-content .banner')).toBeVisible({ timeout: 1500 }));
    await changeNext(space, data);
    await page.unroute(DATA_API);
    await recovered(page, touch, 15_000);
  });

  test('服务器一直不回应：15 秒后说明，旧内容还在；恢复后自己更新', async ({ page, touch, size, space }) => {
    test.skip(size !== 'desktop' && size !== 'phone', '要真等 15 秒超时，和尺寸无关，只在电脑和手机上跑');
    const data = snapshot();
    await seed(space, data);
    await openDashboard(page, touch, space);
    await page.route(DATA_API, () => {});
    await toBackground(page);
    await toForeground(page);
    await keepsOld(page, /服务器很久没有回应/);
    await changeNext(space, data);
    await page.unroute(DATA_API);
    await recovered(page, touch, 20_000);
  });

  test('断网：旧内容还在，有说明；联网后自动更新，不用点', async ({ page, context, touch, space }) => {
    const data = snapshot();
    await seed(space, data);
    await openDashboard(page, touch, space);
    await context.setOffline(true);
    await toBackground(page);
    await toForeground(page);
    await keepsOld(page, /会自动重试/);
    // 断网时换一块看照样可以
    await press(touch, tab(page, '任务'));
    await expect(page.locator('#task-blog-toc')).toBeVisible();
    await press(touch, tab(page, '概览'));
    await changeNext(space, data);
    await context.setOffline(false);
    await recovered(page, touch, 8_000);
  });

  test('一打开就取不到：说明没能加载出来，点「重试」就好了', async ({ page, touch, space }) => {
    await seed(space);
    await page.route(DATA_API, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"internal","message":"服务器出错"}}' }));
    await openPage(page, root(space));
    const empty = page.locator('.empty.is-error');
    await expect(empty).toContainText('没能加载出来');
    await expect(empty).toContainText('服务器出错');
    await page.unroute(DATA_API);
    await press(touch, empty.getByRole('button', { name: '重试' }));
    await expect(page.locator('.db-says')).toContainText('等你定');
  });
});

test('别人空间的工作台和不存在的空间一样打不开；没有工作台的空间侧栏没有入口，直接打开地址是说明，发来快照后自己出现', async ({ page, touch, space }) => {
  const theirs = await createSpace('别人的空间', await registerUser());
  await putSnapshot(theirs, snapshot());
  const seen: string[] = [];
  for (const id of [theirs.id, 'sp_nosuchspace00000']) {
    await openPage(page, `/s/${id}/dashboard/work-progress`);
    await expect(page.locator('.empty')).toContainText('找不到这个空间');
    seen.push((await page.locator('main, #root').first().innerText()).trim());
  }
  expect(seen[0]).toBe(seen[1]);
  expect(seen[0]).not.toContain('家庭照片归档');

  await space.publish(fixture('long.md', { slug: 'plain' }));
  await openPage(page, `/s/${space.id}`);
  await page.locator('.list').waitFor();
  await expect(page.locator('.side-link', { hasText: '看板' })).toHaveCount(1);
  await expect(page.locator('.side-link', { hasText: '工作台' })).toHaveCount(0);
  await openPage(page, `/s/${space.id}/dashboard`);
  await expect(page.locator('.empty')).toContainText('这里还没有工作台');
  await expect(page.locator('.empty.is-error, .banner, [role="alert"]')).toHaveCount(0);
  await expect(page.locator('.empty').getByRole('link', { name: '看说明文档' })).toHaveAttribute('href', /\/agent-guide\.md#dashboard$/);
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);

  await toBackground(page);
  await putSnapshot(space, snapshot());
  await toForeground(page);
  await expect(page.locator('.db-says')).toContainText('2 件在做');
  await openPage(page, `/s/${space.id}?status=all`);
  await expect(page.locator('.side-link', { hasText: '工作台' })).toHaveAttribute('href', root(space));
  expect(touch || (await page.locator('.side-link', { hasText: '工作台' }).isVisible())).toBe(true);
});

test('每个文字字段都写到上限（中文长句、不带空格的英文）：哪一块都没有横向溢出', async ({ page, touch, space }) => {
  /** 协议给的上限（src/shared/dashboard/validate.ts）；标题和正文够长就行，不用真写满。 */
  const max: Record<string, number> = {
    title: 120, name: 120, summary: 200, next: 200, detail: 200, recommendation: 200, impact: 200, authority: 200, object: 120, waiting_for: 200, label: 120, value: 200,
    stage: 200, owner: 200, actor: 200, kind: 40, state: 40,
    question: 200, reason: 200, previous_recommendation: 200, change_reason: 200, last_result: 200, can_prepare: 200,
  };
  const fill = (v: unknown, unit: string, path = ''): void => {
    if (typeof v !== 'object' || v === null) return;
    for (const [k, x] of Object.entries(v)) {
      // 任务和来源的 state 只能是固定的几种
      if (k === 'state' && /^\.(tasks|health)/.test(path)) continue;
      if (k in max && (typeof x === 'string' || typeof x === 'number')) (v as Record<string, unknown>)[k] = `${x}${unit.repeat(max[k]!)}`.slice(0, max[k]);
      else fill(x, unit, `${path}.${k}`);
    }
  };
  // 大写的宽字母：窄的小写词刚好放得下的地方，它会撑出去
  for (const unit of ['很长的说法', 'WMSUPERCALIFRAGILISTIC']) {
    const data = snapshot();
    fill(data, unit);
    data.health.issues = [unit.repeat(20)];
    await seed(space, data);
    for (const query of [...VIEWS.map((v) => `?view=${v.view}`), '?project=photo-archive', '?project=-', '?task=blog-toc']) {
      await openDashboard(page, touch, space, query);
      await page.evaluate(() => document.querySelectorAll('.db-content details').forEach((d) => d.setAttribute('open', '')));
      await openAll(page);
      const wide = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.db-page *')]
          .filter((el) => el.getClientRects().length > 0 && !el.closest('.db-tabs') && el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
          .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
      );
      expect.soft([...new Set(wide)], `${query} 伸出屏幕右边的元素（${unit}）`).toEqual([]);
      expect.soft(await overflowX(page), `${query} 横向溢出（px）`).toBeLessThanOrEqual(0);
    }
  }
});

test('快照文字里的 <img onerror>、<script> 原样显示成文字，没有执行', async ({ page, touch, space }) => {
  const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
  const data = snapshot();
  const texts = new Set(['title', 'name', 'stage', 'summary', 'next', 'owner', 'detail', 'recommendation', 'impact', 'authority', 'object', 'actor', 'label', 'waiting_for']);
  const poison = (v: unknown): void => {
    if (typeof v !== 'object' || v === null) return;
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && texts.has(k)) (v as Record<string, unknown>)[k] = `${x.slice(0, 12)}${evil}`;
      else poison(x);
    }
  };
  poison(data);
  data.health.issues = [evil];
  const requests: string[] = [];
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  await seed(space, data);
  for (const query of [...VIEWS.map((v) => `?view=${v.view}`), '?project=photo-archive', '?project=-', '?task=blog-toc']) {
    await openDashboard(page, touch, space, query);
    for (const s of await page.locator('.db-content details:not([open]) > summary').all()) if (await s.isVisible()) await s.click();
    await expect(page.locator('.db-content').getByText(evil).filter({ visible: true }).first(), query).toBeVisible();
    expect(await page.evaluate(() => ({ ran: '__pwned' in window, made: document.querySelectorAll('.db-page :is(img, script)').length })), query).toEqual({ ran: false, made: 0 });
  }
  expect(requests.filter((p) => p.endsWith('/x'))).toEqual([]);
});

test('键盘：Tab 走得到分块导航、筛选、展开和去处理，焦点看得见、没被盖住；回车能展开', async ({ page, touch, browserName, space }) => {
  test.skip(touch, '触屏尺寸不接键盘，另一条检查量可点的高度');
  await seed(space);
  /**
   * 一路按同一个键，记下焦点停在哪、看不看得见、有没有被顶栏和导航盖住（浏览器把它滚出来要一点时间，等最多 1 秒）。
   * 露出一部分的元素 Firefox 不再往外滚，所以下沿伸出屏幕的只在别的浏览器里算没露出来。
   */
  const walk = async (key: string, presses: number) => {
    const stops: string[] = [];
    const bad: string[] = [];
    for (let i = 0; i < presses; i++) {
      const y = await scrollYOf(page);
      await page.keyboard.press(key);
      const s = await page.evaluate(async (partial) => {
        await window.__ab.frame();
        const el = document.activeElement as HTMLElement;
        if (!el.closest('.db-page')) return null;
        const inNav = !!el.closest('.db-nav');
        const problem = () => {
          if (inNav) return window.__ab.hits(el).at ?? null;
          const r = window.__ab.rect(el);
          const over = window.__ab.overlaps(r);
          if (over.length > 0) return over.join('、');
          return r.top < -0.5 || (partial ? r.top >= innerHeight : r.bottom > innerHeight + 0.5) ? '视口' : null;
        };
        for (let n = 0; n < 20 && problem(); n++) await new Promise((r) => setTimeout(r, 50));
        const covered = problem();
        const look = () => {
          const c = getComputedStyle(el);
          return [c.outlineStyle, c.outlineWidth, c.outlineColor, c.boxShadow, c.borderColor].join('|');
        };
        el.style.transition = 'none';
        const on = look();
        const name = (el.getAttribute('aria-label') ?? el.innerText).trim().split('\n')[0]!.slice(0, 24);
        el.blur();
        const off = look();
        el.style.transition = '';
        el.focus({ preventScroll: true });
        return { name, inNav, seen: on !== off, covered };
      }, browserName === 'firefox');
      if (!s) continue;
      stops.push(s.name);
      if (!s.seen) bad.push(`${s.name}：焦点看不见`);
      if (s.covered) bad.push(`${s.name}：被 ${s.covered} 挡住`);
      // 导航一直露着，焦点走到它上面页面不该动
      if (s.inNav && Math.abs((await scrollYOf(page)) - y) > 1) bad.push(`${s.name}：走到导航时页面从 ${y} 滚到了 ${await scrollYOf(page)}`);
    }
    return { stops, bad };
  };
  await openDashboard(page, touch, space, '?view=tasks');
  const tasks = await walk(tabKey(browserName), 34);
  expect(tasks.bad).toEqual([]);
  expect(tasks.stops).toEqual(expect.arrayContaining(['概览', '任务', '系统状态', '搜任务：标题、现状、下一步、在等什么', '按项目筛选', '按谁在做筛选']));
  expect(tasks.stops.some((s) => s.startsWith('返工中'))).toBe(true);
  // 从最下面往回走：往上滚出来的不能停在顶栏和导航底下
  await page.locator('.ds-view a, .ds-view summary').last().focus();
  const back = await walk(shiftTabKey(browserName), 30);
  expect(back.stops.length).toBeGreaterThan(10);
  expect(back.bad, '往回走').toEqual([]);
  expect(back.stops, '走回到导航').toContain('系统状态');
  const row = page.locator('#task-blog-toc');
  await row.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(row.locator('details')).toHaveAttribute('open', '');
  await expect(row.locator('.ds-row-more')).toBeVisible();

  await openDashboard(page, touch, space, '?view=decisions');
  const asks = await walk(tabKey(browserName), 24);
  expect(asks.bad).toEqual([]);
  expect(asks.stops).toContain('去处理');

  // 概览里收着的一件：Tab 走得到，回车展开，焦点留在按钮上
  await openDashboard(page, touch, space);
  const overview = await walk(tabKey(browserName), 30);
  expect(overview.bad).toEqual([]);
  expect(overview.stops).toContain('建议和影响：旧硬盘上的照片要不要删');
  const need = page.locator('.db-need', { hasText: '旧硬盘上的照片要不要删' });
  const toggle = need.locator('.db-need-toggle');
  await expect(need.locator('.db-need-rec')).toBeHidden();
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toBeFocused();
  await expect(need.locator('.db-need-rec')).toBeVisible();
});

test('触屏：工作台里能点的地方至少 44px 高', async ({ page, touch, space }) => {
  test.skip(!touch, '只量触屏尺寸');
  await seed(space);
  // 概览量两遍：收着的时候、都点开以后
  for (const query of ['', ...VIEWS.map((v) => `?view=${v.view}`), '?project=photo-archive', '?task=photo-verify']) {
    await openDashboard(page, touch, space, query);
    if (query !== '') await openAll(page);
    // 收起的都展开，里面的链接也量；从中心点往上、往下找，点到的还是它自己的范围有多高（把 ::after 撑开的点击区域算进来）
    const small = await page.evaluate(async () => {
      const out: string[] = [];
      for (const d of document.querySelectorAll<HTMLDetailsElement>('.db-content details')) d.open = true;
      await window.__ab.frame();
      const els = [...document.querySelectorAll<HTMLElement>('.db-page :is(a[href], button:not(:disabled), select, input, summary)')].filter((el) => el.checkVisibility());
      for (const el of els) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        await window.__ab.frame();
        // 标题链接铺满整行的，量这一行的中间（行里的时间叠在链接上面，只为了悬停看完整时间）
        const r = (el.closest('.db-work-title,.db-change-title,.db-quiet li')?.closest('li') ?? el).getClientRects()[0]!;
        const x = r.left + r.width / 2;
        const mid = r.top + r.height / 2;
        const mine = (y: number) => {
          const hit = document.elementFromPoint(x, y);
          return !!hit && (el.contains(hit) || (el instanceof HTMLInputElement && el.closest('label')!.contains(hit)));
        };
        let [top, bottom] = [mid, mid];
        while (mid - top < 40 && mine(top - 0.25)) top -= 0.25;
        while (bottom - mid < 40 && mine(bottom + 0.25)) bottom += 0.25;
        // 「点到的是谁」按整像素算（Firefox），上下各可能差不到半像素
        if (bottom - top < 43) out.push(`${el.className || el.tagName}「${el.innerText.trim().slice(0, 12)}」${Math.round(bottom - top)}px`);
      }
      return out;
    });
    expect(small, query).toEqual([]);
  }
});

test('有了工作台以后，看板、列表和批阅页照常；页头的「历史看板」去空间看板，看板上能再进工作台', async ({ page, touch, size, space }) => {
  const { launch } = await seed(space);
  await openDashboard(page, touch, space);
  await press(touch, page.locator('.db-head').getByRole('link', { name: '历史看板' }));
  await page.waitForURL(`**/s/${space.id}/board`);
  await expect(page.locator('.board .bd-col')).toHaveCount(4);
  await expect(page.locator('.lv-card', { hasText: '博客改版' })).toContainText('新首页什么时候换上');
  expect(await overflowX(page), '看板横向溢出（px）').toBeLessThanOrEqual(0);
  if (size === 'desktop' || size === 'wide') {
    // 窄屏的侧栏收在抽屉里，这里只点一直开着的
    await page.locator('.side-link', { hasText: '工作台' }).click();
    await page.waitForURL(`**${root(space)}`);
    await expect(page.locator('.db-says')).toBeVisible();
  }
  await openPage(page, `/s/${space.id}?status=pending`);
  await expect(page.locator('.list .row', { hasText: '新首页什么时候换上' })).toBeVisible();
  await openReview(page, touch, launch.id);
  await expect(page.locator('.review-page .item-bar .ib-title')).toHaveText('博客改版');
});
