/**
 * 工作台里等你定的事：一张卡上看得到要定什么、建议、理由、两个截止，展开有对照、依据和关联任务；没有建议时说清楚；旧快照照常；
 * 「待决定」一列排到底、能筛选、能接着列；概览没列出来的里有逾期的也看得到；长文字不丢；键盘；页面上没有同意、批准的按钮。
 * 数据都是编的，时间以现在为准。
 */
import { itemOf, putSnapshot, snapshot, type Snapshot, type SpaceRef } from './support/api';
import { expect, expectVisible, openPage, press, tabKey, test, type Locator, type Page } from './support/test';

const root = (space: SpaceRef) => `/s/${space.id}/dashboard/work-progress`;
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const DAY = 24 * 60;

async function open(page: Page, touch: boolean, space: SpaceRef, query = '?view=decisions'): Promise<void> {
  await openPage(page, `${root(space)}${query}`);
  await page.locator('.db-content').waitFor();
  await expectVisible(page);
  if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));
  await expect(page.locator('html'), '输入方式').toHaveAttribute('data-input', touch ? 'touch' : 'mouse');
}

/** 没有横向溢出，也没有同意、批准一类的按钮和链接。每种样子都查一遍。 */
async function sound(page: Page, name: string): Promise<void> {
  const res = await page.evaluate(() => ({
    over: Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth),
    wide: [...document.querySelectorAll<HTMLElement>('.db-content *')]
      .filter((el) => el.checkVisibility() && el.getClientRects().length > 0 && el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
  }));
  expect(res, `${name}：横向溢出`).toEqual({ over: 0, wide: [] });
  await expect(page.locator('.db-page').locator('button, a, [role="button"], input[type="submit"]').filter({ hasText: /同意|批准|否决|驳回|通过/ }), `${name}：批准类的按钮`).toHaveCount(0);
}

const card = (page: Page, id: string) => page.locator(`[data-ask="${id}"]`);
const toggle = (row: Locator) => row.locator('.db-need-toggle');
/** 展开以后的一栏。 */
const fact = (row: Locator, label: string) => row.locator('.ds-fact').filter({ has: row.page().locator('dt', { hasText: label }) }).locator('dd');

/** 新字段都写了的一份：第一件指着父任务，下面还有一份也在等你；另外几件各缺一样。 */
function rich(): Snapshot {
  const data = snapshot();
  Object.assign(itemOf(data.tasks, 'photo-verify'), { state: 'needs_you', blocked_by: [], title: '核对照片总数' });
  Object.assign(itemOf(data.decisions, 'dc-storage'), {
    task_id: 'photo-recent',
    page: null,
    decision_due_at: at(3 * DAY),
    due_at: at(6 * DAY),
    authority: '你说过删东西之前都要问你',
    evidence: [{ label: '抽查记录', url: 'https://example.com/photos/check' }],
    links: [{ label: '硬盘清单', url: 'https://example.com/photos/disks' }],
  });
  data.decisions.push(
    { id: 'dc-why', project_id: 'blog-redesign', title: '评论要不要搬过来', reason: '还没数过旧评论有多少条', priority_rank: 2, state: 'open' },
    { id: 'dc-none', project_id: 'blog-redesign', title: '首页放几篇文章', priority_rank: 3, state: 'open' },
    { id: 'dc-silent', project_id: 'garden-sensor', title: '传感器多久报一次', recommendation: '改成一小时一次。', previous_recommendation: '十分钟一次。', priority_rank: 4, state: 'open' },
  );
  return data;
}

test('一件写全了的：第一行有重点和两个截止，早的在前；标题是原问题；建议后面跟着理由；展开才有关联任务、同时在等的、依据、授权和完整的截止', async ({ page, touch, space }) => {
  await putSnapshot(space, rich());
  await open(page, touch, space);
  const row = card(page, 'dc-storage');
  await expect(row.locator('.db-need-from').getByRole('link', { name: '家庭照片归档' })).toBeVisible();
  await expect(row.locator('.chip')).toHaveText('本期重点');
  await expect(row.locator('.db-due')).toHaveText(['预计 3 天内要定', '6 天后截止']);
  await expect(row.locator('h3')).toHaveText('旧硬盘上的照片要不要删');
  await expect(row.locator('.db-need-about')).toHaveText(['关于：清理旧硬盘', '连同「核对照片总数」一起等你']);
  await expect(row.locator('.db-need-rec')).toContainText('先留一个月，确认新硬盘没问题再删。');
  await expect(row).toContainText('理由抽查时有 3 个文件读得很慢');
  await expect(row).toContainText('影响现在删能立刻腾出 400 GB');
  await expect(row).toContainText('现状新硬盘已有一份，旧硬盘快满了。');
  await expect(row).toContainText('在和 Agent 的对话里告诉它');
  for (const hidden of ['归档 2020 年以后的照片', '抽查记录', '硬盘清单', '你说过删东西之前都要问你', '下次核对']) await expect(row, hidden).not.toContainText(hidden);
  await sound(page, '收着');

  await press(touch, toggle(row));
  await expect(toggle(row)).toHaveAttribute('aria-expanded', 'true');
  await expect(fact(row, '关联任务').getByRole('link')).toHaveText('归档 2020 年以后的照片');
  await expect(fact(row, '同时在等你').getByRole('link')).toHaveText(['核对照片总数']);
  await expect(fact(row, '定了以后')).toContainText('到期那天再提醒一次');
  await expect(fact(row, '授权')).toHaveText('你说过删东西之前都要问你');
  await expect(fact(row, '资料').getByRole('link')).toHaveText('硬盘清单');
  await expect(fact(row, '最晚决定')).toHaveText(/^\d{4}-\d\d-\d\d，估的$/);
  await expect(fact(row, '业务截止')).toHaveText(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  await expect(fact(row, '下次核对')).toContainText('不是截止');
  await sound(page, '展开');
  // 同时在等的那一份由它代表，不另外占一行
  await expect(page.locator('[data-task="photo-verify"]')).toHaveCount(0);
  await press(touch, fact(row, '同时在等你').getByRole('link'));
  await page.waitForURL('**?view=tasks&task=photo-verify');
});

test('建议变了：先标出来，展开对照原来和现在的建议、为什么改、代价和证据；没写为什么改的说一声；概览里也一样', async ({ page, touch, space }) => {
  await putSnapshot(space, rich());
  await open(page, touch, space);
  const row = card(page, 'dc-storage');
  await expect(row.locator('.db-new')).toHaveText('建议变了');
  await expect(row).not.toContainText('核对完总数就删。');
  await press(touch, toggle(row));
  const compared = async (r: Locator) => {
    await expect(fact(r, '原来建议')).toHaveText('核对完总数就删。');
    await expect(fact(r, '现在建议')).toHaveText('先留一个月，确认新硬盘没问题再删。');
    await expect(fact(r, '为什么改')).toContainText('昨天的抽查发现了读得慢的文件');
    await expect(fact(r, '代价')).toContainText('现在删能立刻腾出 400 GB');
    await expect(fact(r, '证据').getByRole('link')).toHaveText('抽查记录');
    // 对照里写过的，下面不再写一遍
    await expect(fact(r, '依据')).toHaveCount(0);
  };
  await compared(row);
  const silent = card(page, 'dc-silent');
  await press(touch, toggle(silent));
  await expect(fact(silent, '为什么改')).toHaveText('没写为什么改');
  await expect(silent.locator('dt', { hasText: '代价' })).toHaveCount(0);
  await sound(page, '对照');

  await open(page, touch, space, '');
  const first = page.locator('.db-need').first();
  await expect(first.locator('.db-need-change')).toHaveCount(0);
  await press(touch, toggle(first));
  await compared(first);
  await sound(page, '概览里展开');
});

test('没有建议：写了为什么的写出来，什么都没写的说发布方没写；筛选「没有建议」只剩这几件', async ({ page, touch, space }) => {
  await putSnapshot(space, rich());
  await open(page, touch, space);
  await expect(card(page, 'dc-why').locator('.db-need-none')).toHaveText('还没有建议：还没数过旧评论有多少条');
  await expect(card(page, 'dc-none').locator('.db-need-none')).toHaveText('发布方没写建议');
  await expect(card(page, 'dc-none').locator('.db-need-rec')).toHaveCount(0);
  // 没有更多可看的，不给展开
  await expect(toggle(card(page, 'dc-none'))).toHaveCount(0);
  await press(touch, page.locator('.ds-choice', { hasText: '没有建议' }));
  await expect(page).toHaveURL(/view=decisions&kind=no-advice$/);
  await expect(page.locator('.ds-ask h3')).toHaveText(['评论要不要搬过来', '首页放几篇文章']);
  await sound(page, '没有建议');
});

test('旧快照（没有任何新字段）：标题、建议、影响、截止、依据都在，没有空标签，也没有新字段的说法', async ({ page, touch, space }) => {
  const data = snapshot();
  for (const list of Object.values(data)) {
    if (!Array.isArray(list)) continue;
    for (const x of list) {
      for (const k of Object.keys(x)) {
        if (/^(question|reason|previous_recommendation|change_reason|priority_rank|is_focus|also|parent_id|deliverable_id|stage|last_result|waiting_kind|can_prepare)$|_(precision|basis)$|^decision_due_at$/.test(k) && !(k === 'stage' && data.projects.includes(x)))
          delete x[k];
      }
    }
  }
  Object.assign(itemOf(data.decisions, 'dc-storage'), { title: '旧硬盘上的照片要不要删', next_check_at: undefined, due_at: at(6 * DAY), evidence: [{ label: '抽查记录', url: 'https://example.com/photos/check' }] });
  await putSnapshot(space, data);
  await open(page, touch, space);
  const row = card(page, 'dc-storage');
  await expect(row.locator('h3')).toHaveText('旧硬盘上的照片要不要删');
  await expect(row.locator('.db-due')).toHaveText(['6 天后截止']);
  await expect(row.locator('.db-need-rec')).toContainText('先留一个月');
  await expect(row).toContainText('影响现在删能立刻腾出 400 GB');
  await press(touch, toggle(row));
  await expect(fact(row, '依据').getByRole('link')).toHaveText('抽查记录');
  const task = page.locator('[data-task="loose-domain"]');
  await expect(task).toContainText('月底到期，要用你的账号付款。');
  await press(touch, toggle(task));
  for (const word of ['关于：', '理由', '本期重点', '建议变了', '同时在等你', '最晚决定', '下次核对', 'undefined', 'null']) await expect(page.locator('.db-content'), word).not.toContainText(word);
  expect(await page.locator('.db-content .ds-fact').evaluateAll((els) => els.filter((e) => !e.querySelector('dd')?.textContent?.trim()).map((e) => e.textContent)), '空的栏').toEqual([]);
  await expect(page.locator('.ds-choice')).toHaveText(['全部2', '有截止2']);
  await sound(page, '旧快照');
});

/** 很多件：先后由 priority_rank 定，写进快照的先后是反的；第 3 件是重点，第 26 件已经逾期，第 27 件明天到期。 */
function lots(n: number): Snapshot {
  const data = snapshot();
  data.tasks = [];
  data.decisions = Array.from({ length: n }, (_, i) => ({
    id: `d${i + 1}`,
    project_id: ['photo-archive', 'blog-redesign', 'garden-sensor'][i % 3],
    title: `第 ${i + 1} 件要定的`,
    state: 'open',
    recommendation: i % 10 === 9 ? null : `第 ${i + 1} 件的建议`,
    priority_rank: i + 1,
    is_focus: i === 2,
    ...(i === 25 ? { decision_due_at: at(-2 * DAY) } : i === 26 ? { due_at: at(DAY) } : i % 6 === 0 ? { due_at: at((i + 5) * DAY) } : {}),
  })).reverse();
  return data;
}

test('31 件：按发布方的先后排成一列，每件写着项目；先列 20 件，读得出一共几件，点「再看」接着列完，焦点落在新的第一件上；筛选写进地址，刷新还在', async ({ page, touch, space }) => {
  await putSnapshot(space, lots(31));
  await open(page, touch, space);
  const titles = page.locator('.ds-ask h3');
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `第 ${from + i} 件要定的`);
  await expect(page.locator('.db-block-head .n').first()).toHaveText('31');
  await expect(titles).toHaveText(range(1, 20));
  await expect(page.locator('.ds-ask .db-need-from > a')).toHaveCount(20);
  await expect(page.locator('.ds-foot')).toContainText('一共 31 件，列了 20 件');
  await sound(page, '先列的 20 件');
  await press(touch, page.getByRole('button', { name: '再看 11 件' }));
  await expect(titles).toHaveText(range(1, 31));
  await expect(page.locator('.ds-foot')).toHaveCount(0);
  await expect(page.locator('.ds-ask').nth(20).locator('.db-need-from > a')).toBeFocused();
  await titles.last().scrollIntoViewIfNeeded();
  await expect(titles.last()).toBeInViewport();

  // 数字就是筛出来的件数
  for (const [name, kind, want] of [['有截止', 'due', [1, 7, 13, 19, 25, 26, 27, 31]], ['没有建议', 'no-advice', [10, 20, 30]], ['本期重点', 'focus', [3]]] as const) {
    const choice = page.locator('.ds-choice', { hasText: name });
    await expect(choice.locator('.n')).toHaveText(String(want.length));
    await press(touch, choice);
    await expect(page).toHaveURL(new RegExp(`kind=${kind}$`));
    await expect(titles).toHaveText(want.map((n) => `第 ${n} 件要定的`));
  }
  await press(touch, page.locator('.ds-choice', { hasText: '有截止' }));
  await expect(page).toHaveURL(/kind=due$/);
  await page.getByLabel('按项目筛选').selectOption('家庭照片归档');
  await expect(page).toHaveURL(/view=decisions&project=photo-archive&kind=due$/);
  const both = ['第 1 件要定的', '第 7 件要定的', '第 13 件要定的', '第 19 件要定的', '第 25 件要定的', '第 31 件要定的'];
  await expect(titles).toHaveText(both);
  await page.reload();
  await expect(titles).toHaveText(both);
  await page.getByLabel('按项目筛选').selectOption('阳台传感器');
  await expect(titles).toHaveText(['第 27 件要定的']);
  await press(touch, page.locator('.ds-choice', { hasText: '全部' }));
  await expect(page.locator('.ds-choice', { hasText: '没有建议' }).locator('.n')).toHaveText('1');
  await sound(page, '筛选以后');

  // 条件还在、东西没有了：说清楚，能清除
  await open(page, touch, space, '?view=decisions&project=-&kind=focus');
  await expect(page.locator('.ds-nomatch')).toContainText('没有符合条件的等你定的事：只看本期重点的、项目是');
  await press(touch, page.getByRole('button', { name: '清除筛选' }));
  await expect(page).toHaveURL(/\?view=decisions$/);
  await expect(titles).toHaveCount(20);
});

test('页面还没重画就又换了一个条件：两个条件都在，前一个没有被冲掉；任务页也一样', async ({ page, touch, space }) => {
  await putSnapshot(space, { ...lots(31), tasks: snapshot().tasks });
  await open(page, touch, space);
  // 同一刻里点一个、选一个：第二次改的时候页面一定还是旧的
  const both = (choice: string, pick: string, value: string) =>
    page.evaluate(
      ([choice, pick, value]) => {
        [...document.querySelectorAll<HTMLButtonElement>('.ds-choice')].find((b) => b.textContent!.startsWith(choice!))!.click();
        const select = document.querySelector<HTMLSelectElement>(`select[aria-label="${pick}"]`)!;
        select.value = value!;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      },
      [choice, pick, value],
    );
  await both('有截止', '按项目筛选', 'photo-archive');
  await expect(page).toHaveURL(/\?view=decisions&project=photo-archive&kind=due$/);
  await expect(page.locator('.ds-ask h3')).toHaveCount(6);

  await open(page, touch, space, '?view=tasks');
  await both('在做', '按项目筛选', 'photo-archive');
  await expect(page).toHaveURL(/\?view=tasks&project=photo-archive&state=running$/);
});

test('概览：没列出来的写明还有几件、其中几件有截止；排在后面但已逾期、快到期的点名件数，在首屏看得到', async ({ page, touch, space }) => {
  const phone = page.viewportSize()!.width < 744;
  await putSnapshot(space, lots(31));
  await open(page, touch, space, '');
  const rest = page.locator('.db-needs .db-more').filter({ visible: true });
  await expect(rest).toHaveText(phone ? '还有 30 件等你定，其中 7 件有截止（1 件已逾期、1 件快到期），看全部' : '还有 28 件等你定，其中 7 件有截止（1 件已逾期、1 件快到期），看全部');
  await expect(rest).toBeInViewport({ ratio: 1 });
  await expect(rest.locator('.over')).toHaveText('1 件已逾期');
  await expect(rest.locator('.soon')).toHaveText('1 件快到期');
  await sound(page, '概览');
  await press(touch, rest.getByRole('link'));
  await page.waitForURL('**?view=decisions');
  await expect(page.locator('.ds-ask').first()).toBeVisible();
});

test('上千字的问题、建议、理由：收着时限行数，展开以后一个字不少；没有横向溢出', async ({ page, touch, space }) => {
  const long = (head: string) => `${head}${'把散在各处的照片和扫描件按年份重新排一遍，'.repeat(50)}\n第二段 ${'Donaudampfschifffahrtselektrizitaeten'.repeat(4)} ${head}说完了`;
  const data = snapshot();
  Object.assign(itemOf(data.decisions, 'dc-storage'), { question: long('问题'), recommendation: long('建议'), previous_recommendation: undefined, reason: long('理由'), impact: long('影响'), summary: long('现状') });
  await putSnapshot(space, data);
  for (const query of ['?view=decisions', '']) {
    await open(page, touch, space, query);
    const row = query ? card(page, 'dc-storage') : page.locator('.db-need').first();
    if (query) {
      // 一屏放得下这一件
      expect((await row.boundingBox())!.height, '收着的高度').toBeLessThan(page.viewportSize()!.height);
      expect(await row.locator('h3').evaluate((el) => el.scrollHeight > el.clientHeight + 1), '收着时标题限了行数').toBe(true);
    }
    await sound(page, `收着 ${query}`);
    await press(touch, toggle(row));
    await expect(toggle(row)).toHaveAttribute('aria-expanded', 'true');
    const cut = await row.evaluate((el) => [...el.querySelectorAll<HTMLElement>('h3, p')].filter((p) => p.checkVisibility() && p.scrollHeight > p.clientHeight + 1).map((p) => p.className || p.tagName));
    expect(cut, '展开以后还被裁掉的').toEqual([]);
    for (const head of ['问题', '建议', '理由', '影响', '现状']) await expect(row.getByText(`${head}说完了`)).toBeVisible();
    await sound(page, `展开 ${query}`);
  }
});

test('现状很长、右边的建议和理由更长：收着时现状最多三行，概览里两行，省略号下面不露出下一行', async ({ page, touch, space }) => {
  const { width } = page.viewportSize()!;
  const long = (n: number) => '旧硬盘里的照片按年份又数了一遍。'.repeat(n);
  const data = snapshot();
  // 不写原问题：左边只有标题和现状，右边一定更高
  Object.assign(itemOf(data.decisions, 'dc-storage'), { question: undefined, summary: long(19), recommendation: long(20), previous_recommendation: undefined, reason: long(30), impact: long(30) });
  await putSnapshot(space, data);
  for (const [query, lines] of [['?view=decisions', 3], ['', 2]] as const) {
    // 手机上的概览收着时没有现状
    if (!query && width < 744) continue;
    await open(page, touch, space, query);
    const row = card(page, 'dc-storage');
    await expect(row.locator('.db-need-now')).toBeVisible();
    const seen = await row.evaluate((el) => {
      const now = el.querySelector<HTMLElement>('.db-need-now')!;
      const line = (p: HTMLElement) => Number.parseFloat(getComputedStyle(p).lineHeight);
      return {
        lines: now.clientHeight / line(now),
        cut: now.scrollHeight > now.clientHeight + 1,
        // 右边一栏比现状低出多少行
        below: (el.querySelector('.db-need-advice')!.getBoundingClientRect().bottom - now.getBoundingClientRect().bottom) / line(now),
        // 这张卡上限了行数的每一段，盒子都不比那几行高
        spilled: [...el.querySelectorAll<HTMLElement>('h3, p')]
          .filter((p) => p.checkVisibility() && p.clientHeight > Number(getComputedStyle(p).webkitLineClamp) * line(p) + 2)
          .map((p) => p.className || p.tagName),
      };
    });
    expect(seen.cut, `${query} 现状放不下`).toBe(true);
    expect(seen.lines, `${query} 收着的现状有几行高`).toBeLessThan(lines + 0.1);
    expect(seen.spilled, `${query} 露出下一行的`).toEqual([]);
    if (width >= 1024) expect(seen.below, `${query} 右边一栏更高`).toBeGreaterThan(1);
  }
});

test('键盘：Tab 走到展开，回车展开、焦点还在原处；接着走得到里面的链接；再走到「去处理」，回车进原来的批阅页', async ({ page, touch, browserName, space }) => {
  test.skip(touch, '触屏尺寸不接键盘');
  const storage = await space.publish(['---', 'title: 旧硬盘上的照片要不要删', 'summary: 选一个做法。', 'slug: photo-storage', '---', '', '## 背景', '', '两种做法都试过。'].join('\n'));
  const data = rich();
  itemOf(data.decisions, 'dc-storage').page = 'photo-storage';
  await putSnapshot(space, data);
  await open(page, touch, space);
  const row = card(page, 'dc-storage');
  /** 按 Tab 走到这个元素，最多按 presses 下。 */
  const walkTo = async (target: Locator, presses: number) => {
    for (let i = 0; i < presses; i++) {
      await page.keyboard.press(tabKey(browserName));
      if (await target.evaluate((el) => el === document.activeElement)) return;
    }
    throw new Error(`按 ${presses} 下 Tab 没走到 ${target}`);
  };
  await page.getByLabel('按项目筛选').focus();
  const go = row.getByRole('link', { name: '去处理' });
  await walkTo(go, 4);
  await walkTo(toggle(row), 2);
  await page.keyboard.press('Enter');
  await expect(toggle(row)).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle(row)).toBeFocused();
  await walkTo(fact(row, '关联任务').getByRole('link'), 3);
  expect(await toggle(row).evaluate((el) => (el as HTMLElement).matches(':focus-visible'))).toBe(false);
  await go.focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/p/${storage.id}`);
});

test('展开的那一件：Agent 又发了快照还开着，内容跟着变', async ({ page, touch, space }) => {
  const data = rich();
  await putSnapshot(space, data);
  await open(page, touch, space);
  const row = card(page, 'dc-storage');
  await press(touch, toggle(row));
  itemOf(data.decisions, 'dc-storage').change_reason = '今天又查出两个读得慢的文件';
  itemOf(data.decisions, 'dc-why').priority_rank = 1;
  itemOf(data.decisions, 'dc-storage').priority_rank = 2;
  await putSnapshot(space, data);
  // 回到前台就去取；2 秒内的几次会合并成一次，没触发就再来
  await expect(async () => {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('.ds-ask h3').first()).toHaveText('评论要不要搬过来', { timeout: 1500 });
  }).toPass({ timeout: 10_000 });
  await expect(toggle(row)).toHaveAttribute('aria-expanded', 'true');
  await expect(fact(row, '为什么改')).toHaveText('今天又查出两个读得慢的文件');
});
