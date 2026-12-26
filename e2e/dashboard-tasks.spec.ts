/**
 * 工作台的任务、在等和效果验证：一件事分几份交付时不重复计数、各写各的，筛选、搜索和 ?task= 都带着它的标题；
 * 在等的按等谁分开；交付以后有没有效果分得清；交付以后又接着做的重新显示在做；归在别的项目的点得过去；长文字、键盘和触屏。
 */
import { createSpace, itemOf, putSnapshot, snapshot, type Snapshot, type SpaceRef } from './support/api';
import { expect, expectVisible, openPage, press, scrollYOf, tabKey, test, type Locator, type Page } from './support/test';

const root = (space: SpaceRef) => `/s/${space.id}/dashboard/work-progress`;
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();

/** 一本相册分四份交；另有各种在等的和各种验证结论。没有别的内容，件数好数。 */
function albumSnapshot(): Snapshot {
  const data = snapshot();
  data.projects = [
    { id: 'photo', name: '家庭照片归档', stage: '制作', summary: '相册分四份在做。', next: '先定封面。' },
    { id: 'blog', name: '博客改版', stage: '试用', summary: '新首页在试用。', next: '看一周访问统计。' },
  ];
  data.tasks = [
    { id: 'album', project_id: 'photo', title: '做一本家庭相册', state: 'running', summary: '挑、排、选封面、扫旧照片，分四份交。', updated_at: hours(-1) },
    { id: 'pick', parent_id: 'album', deliverable_id: 'album/pick', project_id: 'photo', title: '挑照片', state: 'delivered', stage: '待验证', summary: '交了第一批。', last_result: '挑出 120 张，按年份排好了。', evidence: [{ label: '照片清单', url: 'https://example.com/pick' }], updated_at: hours(-20) },
    { id: 'layout', parent_id: 'album', deliverable_id: 'album/layout', project_id: 'photo', title: '排版', state: 'running', stage: '第二稿', summary: '改到第 6 页。', next: '排完给家人看一遍', owner: '整理助手', also: ['blog'], updated_at: hours(-2) },
    { id: 'cover', parent_id: 'album', deliverable_id: 'album/cover', project_id: 'photo', title: '选封面', state: 'needs_you', summary: '三张备选都放好了。', due_at: hours(120), decision_due_at: hours(20), updated_at: hours(-3) },
    { id: 'scan', parent_id: 'album', deliverable_id: 'album/scan', project_id: 'photo', title: '扫旧照片', state: 'done', last_result: '扫了 86 张。', updated_at: hours(-90) },
    { id: 'disk', project_id: 'photo', title: '买新硬盘', state: 'waiting', waiting_kind: 'external', waiting_for: { who: '卖家', what: '发货', since: hours(-72) }, can_prepare: '先把旧硬盘的目录列出来', next_check_at: hours(-1), due_at: hours(100), updated_at: hours(-30) },
    { id: 'account', project_id: 'photo', title: '开通云盘会员', state: 'waiting', waiting_kind: 'owner', waiting_for: '你给一个账号', updated_at: hours(-30) },
    { id: 'paper', project_id: 'photo', title: '订印刷用的纸', state: 'waiting', waiting_kind: 'owner', updated_at: hours(-30) },
    { id: 'bill', project_id: 'blog', title: '核对上月流量费', state: 'waiting', waiting_kind: 'date', waiting_for: '月底出账单', next_check_at: hours(200), updated_at: hours(-30) },
    { id: 'merge', project_id: 'blog', title: '合并两份目录', state: 'waiting', waiting_kind: 'internal', updated_at: hours(-30) },
    { id: 'font', project_id: 'blog', title: '换字体', state: 'waiting', updated_at: hours(-30) },
    { id: 'home', project_id: 'blog', title: '新首页', state: 'done', updated_at: hours(-50) },
  ];
  data.decisions = [{ id: 'dc-paper', project_id: 'photo', task_id: 'paper', title: '相册用纸', question: '相册用哪种纸印', summary: '两种都看过样张。', recommendation: '用哑光的。', state: 'open' }];
  data.verifications = [
    { id: 'vf-pick', project_id: 'photo', task_id: 'pick', title: '挑出来的照片家人满意', state: 'not_due', summary: '算有效：家人看完换掉的不超过 10 张。', due_at: hours(48), next: '到时间问一遍', at: hours(-20) },
    { id: 'vf-scan', project_id: 'photo', task_id: 'scan', title: '扫描件看得清', state: 'effective', summary: '抽查 20 张，都看得清。', evidence: [{ label: '抽查记录', url: 'https://example.com/scan' }], at: hours(-60) },
    { id: 'vf-home', project_id: 'blog', task_id: 'home', title: '首页打开更快', state: 'not_effective', summary: '算有效：首屏低于 1.5 秒；实际 2.1 秒。', at: hours(-10) },
    { id: 'vf-due', project_id: 'blog', title: '搜索用的人变多', state: 'due', summary: '算有效：一周里超过 30 次。', due_at: hours(-2), at: hours(-100) },
    { id: 'vf-unknown', project_id: 'blog', title: '目录更好找', state: 'unknown', summary: '样本太少，还看不出来。', at: hours(-9) },
    { id: 'vf-none', project_id: 'blog', title: '配色更舒服', state: 'no_standard', at: hours(-8) },
  ];
  Object.assign(data, { events: [], commitments: [], agenda: [], actions: [] });
  data.health = { state: 'ok', issues: [], metrics: [], sources: [] };
  return data;
}

async function open(page: Page, touch: boolean, space: SpaceRef, query: string): Promise<void> {
  await openPage(page, `${root(space)}${query}`);
  await page.locator('.db-content').waitFor();
  await expectVisible(page);
  if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));
  await expect(page.locator('html'), '输入方式').toHaveAttribute('data-input', touch ? 'touch' : 'mouse');
}

const overflowX = (page: Page) => page.evaluate(() => Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth));
const block = (page: Page, name: string) => page.locator(`.db-block[aria-label="${name}"]`);
const count = (page: Page, name: string) => block(page, name).locator('.db-block-head .n');
/** 看得见的任务行，照页面上的先后。 */
const shown = (page: Page) => page.locator('.ds-view [data-task]:visible').evaluateAll((els) => els.map((e) => e.getAttribute('data-task')));
/** 没被顶栏、分块导航盖住。 */
const uncovered = (locator: Locator) => expect.poll(() => locator.evaluate((el) => window.__ab.overlaps(window.__ab.rect(el))), { message: '没被顶栏、导航盖住' }).toEqual([]);

test('一件事分几份交付：几份列在标题下面，标题不计数，概览、任务页、项目详情数出来的一样；每一份写自己的成果和证据', async ({ page, touch, space }) => {
  await putSnapshot(space, albumSnapshot());
  await open(page, touch, space, '?view=overview');
  await expect(page.locator('.db-says')).toContainText('1 件在做');
  const work = page.locator('.db-work', { hasText: '排版' }).first();
  await expect(work).toContainText('属于「做一本家庭相册」');

  await open(page, touch, space, '?view=tasks');
  const family = page.locator('[data-family="album"]');
  await expect(family.locator('.ds-family-head')).toContainText('4 份：1 在做、1 等你、1 已交付、1 已完成');
  await expect(count(page, '任务')).toHaveText('9');
  await expect(page.locator('.ds-choice', { hasText: '在做' })).toHaveText('在做1');
  await expect(page.locator('[data-task="album"]')).toHaveCount(0);
  expect((await shown(page)).filter((id) => ['pick', 'layout', 'cover', 'scan'].includes(id!))).toEqual(['pick', 'layout', 'cover']);
  await press(touch, family.locator('.ds-fold > summary'));
  await expect(family.locator('[data-task="scan"]')).toBeVisible();

  const pick = page.locator('#task-pick');
  await expect(pick.locator('.ds-state')).toContainText('待验证');
  await press(touch, pick.locator('summary'));
  await expect(pick.locator('.ds-row-more')).toContainText('挑出 120 张，按年份排好了。');
  await expect(pick.getByRole('link', { name: '照片清单' })).toHaveAttribute('href', 'https://example.com/pick');
  const layout = page.locator('#task-layout');
  await press(touch, layout.locator('summary'));
  await expect(layout.locator('.ds-fact', { hasText: '上次成果' })).toHaveText('上次成果没写');
  await expect(layout.locator('.ds-fact', { hasText: '证据' })).toHaveText('证据没写');
  await expect(page.locator('#task-cover .ds-dues .db-due')).toHaveCount(2);

  await open(page, touch, space, '?project=photo');
  await expect(count(page, '任务')).toHaveText('7');
  await expect(block(page, '任务').locator('.ds-group-head').first()).toContainText('1 件事，共 4 份');
  await expect(block(page, '任务').locator('.ds-ref', { hasText: '选封面' })).toContainText('在上面「等你定的事」里');
});

test('筛选、搜索后几份仍带着标题；搜标题找得到几份；?task= 指着标题或做完的一份都滚过去、展开', async ({ page, touch, space }) => {
  const data = albumSnapshot();
  // 前面多放一些，不滚就看不到
  for (let i = 0; i < 16; i++) data.tasks.unshift({ id: `box-${i}`, project_id: 'photo', title: `搬第 ${i + 1} 箱`, state: 'needs_you', updated_at: hours(-i) });
  await putSnapshot(space, data);
  await open(page, touch, space, '?view=tasks');
  await page.getByRole('searchbox').fill('家庭相册');
  await expect.poll(() => shown(page)).toEqual(['pick', 'layout', 'cover', 'scan']);
  await page.getByRole('searchbox').fill('');
  await expect(page.locator('#task-box-0')).toBeVisible();
  await press(touch, page.locator('.ds-choice', { hasText: '已交付' }));
  await expect.poll(() => shown(page)).toEqual(['pick']);
  await expect(page.locator('[data-family="album"] .ds-family-head')).toContainText('做一本家庭相册');
  await expect(page.locator('[data-family="album"] .ds-family-head')).toContainText('这里列出 1 份');

  await open(page, touch, space, '?task=album');
  const head = page.locator('#task-album');
  // 触屏尺寸打开以后先点了一下空白处，焦点已经不在这里
  if (!touch) await expect(head).toBeFocused();
  await expect(head).toBeInViewport({ ratio: 1 });
  await uncovered(head);
  await expect(page.locator('#task-scan')).toBeVisible();
  expect(await scrollYOf(page)).toBeGreaterThan(0);

  await open(page, touch, space, '?task=scan');
  const scan = page.locator('#task-scan');
  await expect(scan.locator('details')).toHaveAttribute('open', '');
  await expect(scan.locator('.ds-row-more')).toContainText('扫了 86 张。');
  await expect(scan.locator('.ds-title')).toBeInViewport({ ratio: 1 });
  await uncovered(scan.locator('summary'));
});

test('在等的按等谁分开：等你的不算进「等你定」，有待决定的链得过去；下次核对和截止分开说', async ({ page, touch, space }) => {
  await putSnapshot(space, albumSnapshot());
  await open(page, touch, space, '?view=schedule');
  const waiting = block(page, '在等');
  await expect(count(page, '在等')).toHaveText('6');
  await expect(waiting.locator('.ds-group-head h3')).toHaveText(['等你', '等别人', '等日子', '内部在做', '没写等谁']);
  await expect(page.locator('.db-content')).not.toContainText('等外部');
  const disk = waiting.locator('[data-task="disk"]');
  await expect(disk).toContainText('等卖家：发货');
  await expect(disk).toContainText('已等 3 天');
  await expect(disk).toContainText('该核对了，原定');
  await expect(disk).toContainText('可以先做先把旧硬盘的目录列出来');
  await expect(disk.locator('.ds-dues')).toHaveText(/天后截止$/);
  // 选封面和相册用纸两件；在等你给账号的不算
  await expect(page.locator('.db-tabs').getByRole('link', { name: '待决定' })).toContainText('2');
  await expect(waiting.locator('[data-task="account"]')).toContainText('没有单独的待决定，不算在「等你定」的件数里');
  await press(touch, waiting.locator('[data-task="paper"]').getByRole('link', { name: '相册用哪种纸印' }));
  await page.waitForURL('**?view=decisions&project=photo');
  await expect(page.locator('[data-ask="dc-paper"]')).toBeVisible();
});

test('效果验证：已交付、没到时候、该验证了、没有效果、还说不准、没写标准、有效看得出区别；没有记录的任务不写结论', async ({ page, touch, space }) => {
  await putSnapshot(space, albumSnapshot());
  await open(page, touch, space, '?view=schedule');
  const list = block(page, '效果验证');
  await expect(count(page, '效果验证')).toHaveText('5');
  await expect(list.locator('.ds-verify:visible .ds-slot-when')).toHaveText(['该验证了', '没有效果', '还说不准', '没写怎么算有效', '没到时候']);
  await press(touch, list.locator('.ds-fold > summary'));
  await expect(list.locator('[data-verification="vf-scan"]')).toContainText('抽查记录');
  // 不只是字不同：记号也各不相同
  const looks = await list.locator('.ds-verify .mark').evaluateAll((els) => els.map((el) => `${el.className}|${getComputedStyle(el).backgroundColor}`));
  expect(new Set(looks).size).toBe(6);

  await press(touch, list.getByRole('link', { name: '做一本家庭相册：挑照片' }));
  await page.waitForURL('**?view=tasks&task=pick');
  await expect(page.locator('#task-pick .ds-verdict')).toHaveText('效果没到时候');
  await expect(page.locator('#task-pick .ds-state')).toContainText('已交付');
  await expect(page.locator('#task-layout .ds-verdict')).toHaveCount(0);

  await open(page, touch, space, '?project=blog');
  await expect(block(page, '效果验证').locator('.ds-verify:visible')).toHaveCount(4);
});

test('交付以后又接着做：重新显示在做，成果还是上次交的；「最近的变化」说得出来，带着那件事的标题', async ({ page, touch, space }) => {
  const data = albumSnapshot();
  await putSnapshot(space, data);
  await open(page, touch, space, '?view=tasks');
  await expect(page.locator('#task-pick .ds-state')).toContainText('已交付');
  await press(touch, page.locator('.db-page').getByRole('button', { name: '都看过了' }));
  await expect(page.locator('.db-head-meta')).toContainText('上次看过之后没有新变化');

  Object.assign(itemOf(data.tasks, 'pick'), { state: 'running', stage: '补挑 2019 年的', summary: '家人说少了 2019 年的。', updated_at: hours(0) });
  Object.assign(itemOf(data.tasks, 'layout'), { state: 'canceled', summary: '不排了，直接用模板。', updated_at: hours(-0.1) });
  await putSnapshot(space, data);
  await open(page, touch, space, '?view=tasks');
  const pick = page.locator('#task-pick');
  await expect(pick.locator('.ds-state')).toContainText('在做');
  await expect(pick.locator('.ds-verdict')).toHaveCount(0);
  await expect(page.locator('[data-family="album"] .ds-family-head')).toContainText('4 份：1 在做、1 等你、1 已完成、1 已取消');
  await press(touch, pick.locator('summary'));
  await expect(pick.locator('.ds-row-more')).toContainText('挑出 120 张，按年份排好了。');

  await open(page, touch, space, '?view=overview');
  const change = page.locator('.db-change', { hasText: '挑照片' });
  await expect(change.locator('.db-change-word')).toHaveText('又在做');
  await expect(change).toContainText('属于「做一本家庭相册」');
  await expect(change).toContainText('挑出 120 张，按年份排好了。');
  await expect(page.locator('.db-change', { hasText: '排版' }).locator('.db-change-word')).toHaveText('已取消');
});

test('归在别的项目、和这个项目有关的：单独一块，不计入件数，点得过去', async ({ page, touch, space }) => {
  await putSnapshot(space, albumSnapshot());
  await open(page, touch, space, '?project=blog');
  const related = block(page, '在别的项目里、和这个项目有关');
  await expect(related).toContainText('不计入这个项目的件数');
  await expect(related.locator('.ds-ref')).toHaveCount(1);
  await expect(related.locator('.ds-ref')).toContainText('家庭照片归档');
  await expect(count(page, '任务')).toHaveText('4');
  await press(touch, related.getByRole('link', { name: '排版' }));
  await page.waitForURL('**?view=tasks&task=layout');
  await expect(page.locator('#task-layout details')).toHaveAttribute('open', '');
});

test('标题、阶段、成果、在等什么都很长：任务、日程、项目详情、概览都没有横向溢出，标题不被截断', async ({ page, touch, space }) => {
  const word = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft-0123456789';
  const long = `把散在各处的照片、扫描件和旧手机里的视频全部收到一起，按年份和地点重新排一遍 ${word}`;
  const data = albumSnapshot();
  for (const t of data.tasks) {
    Object.assign(t, { title: `${t.title}${long}`, summary: long, next: long, stage: long, last_result: long, can_prepare: long, owner: word });
    if (t.waiting_for) t.waiting_for = { who: word, what: long, since: hours(-50) };
  }
  for (const v of data.verifications) Object.assign(v, { title: long, summary: long, next: long });
  data.verifications.push({ id: 'vf-raw', project_id: 'photo', title: long, state: word.slice(0, 40) });
  await putSnapshot(space, data);
  for (const query of ['?view=tasks', '?view=schedule', '?project=photo', '?project=blog', '?view=overview']) {
    await open(page, touch, space, query);
    for (const state of ['收着', '都展开']) {
      if (state === '都展开') await page.evaluate(() => document.querySelectorAll('.db-content details').forEach((d) => d.setAttribute('open', '')));
      expect(await overflowX(page), `${query}（${state}）横向溢出（px）`).toBeLessThanOrEqual(0);
      const wide = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.db-content *')]
          .filter((el) => el.checkVisibility() && el.getClientRects().length > 0 && el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
          .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
      );
      expect([...new Set(wide)], `${query}（${state}）伸出屏幕右边的元素`).toEqual([]);
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.db-content :is(.ds-title, .ds-ref-main, .ds-task-note, .ds-verify .status, .ds-dues, .ds-parts-sum)')]
          .filter((el) => el.checkVisibility() && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
          .map((el) => `${el.className} ${el.scrollWidth}/${el.clientWidth}`),
      );
      expect(cut, `${query}（${state}）里被截断的`).toEqual([]);
    }
  }
});

test('键盘：Tab 走得到每一份和收起的几份，焦点看得见，回车展开', async ({ page, touch, browserName, space }) => {
  test.skip(touch, '触屏尺寸不接键盘，另一条检查量可点的高度');
  await putSnapshot(space, albumSnapshot());
  await open(page, touch, space, '?view=tasks');
  await page.locator('.ds-choice').last().focus();
  const stops: string[] = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press(tabKey(browserName));
    stops.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const seen = getComputedStyle(el).outlineStyle !== 'none' && getComputedStyle(el).outlineWidth !== '0px';
        return `${el.closest('[data-task]')?.getAttribute('data-task') ?? el.innerText.trim().split('\n')[0]}${seen ? '' : '：焦点看不见'}`;
      }),
    );
  }
  expect(stops).toEqual(['家庭照片归档', 'pick', 'layout', 'cover', expect.stringContaining('已完成、已取消'), expect.any(String)]);
  await page.locator('#task-layout summary').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#task-layout .ds-row-more')).toBeVisible();
  await page.locator('[data-family="album"] > .ds-fold > summary').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#task-scan')).toBeVisible();
});

test('触屏：几份、收起段、待决定和相关任务的链接至少 44px 高', async ({ page, touch, space }) => {
  test.skip(!touch, '只量触屏尺寸');
  await putSnapshot(space, albumSnapshot());
  for (const query of ['?view=tasks', '?view=schedule', '?project=photo', '?project=blog']) {
    await open(page, touch, space, query);
    const small = await page.evaluate(async () => {
      for (const d of document.querySelectorAll<HTMLDetailsElement>('.db-content details')) d.open = true;
      await window.__ab.frame();
      return [...document.querySelectorAll<HTMLElement>('.ds-view :is(a[href], summary)')]
        .filter((el) => el.checkVisibility() && el.getBoundingClientRect().height < 43)
        .map((el) => `${el.className || el.tagName}「${el.innerText.trim().slice(0, 12)}」${Math.round(el.getBoundingClientRect().height)}px`);
    });
    expect(small, query).toEqual([]);
  }
});

test('旧快照（没有这些字段）：照样能用，没有空的小结、空的分类和效果验证', async ({ page, touch }) => {
  const space = await createSpace('旧快照');
  const data = snapshot();
  const added = ['parent_id', 'deliverable_id', 'stage', 'last_result', 'waiting_kind', 'can_prepare', 'also', 'due_precision', 'due_basis', 'decision_due_at', 'decision_due_precision', 'decision_due_basis'];
  for (const t of data.tasks) for (const k of added) delete t[k];
  delete (data as Partial<Snapshot>).verifications;
  await putSnapshot(space, data);
  await open(page, touch, space, '?view=tasks');
  await expect(page.locator('[data-family], .ds-parts-sum, .ds-stage, .ds-verdict')).toHaveCount(0);
  await open(page, touch, space, '?view=schedule');
  await expect(block(page, '在等').locator('.ds-group')).toHaveCount(0);
  await expect(block(page, '在等').locator('[data-task="garden-probe"]')).toBeVisible();
  await expect(block(page, '效果验证')).toHaveCount(0);
});
