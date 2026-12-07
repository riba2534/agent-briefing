/**
 * 回到前台、恢复联网时自动刷新：列表和各处的数字跟着变；批阅页上 Agent 发了新版本，回到前台马上出冲突横幅，写的东西都还在；
 * 同一版刷新时页面不动（滚动位置、展开的折叠块、焦点），这里写的草稿不被别处的覆盖。
 *
 * 无界面浏览器里切不了应用：在页面里把 document.visibilityState 先改成 hidden、派发一次 visibilitychange，
 * 再去掉改动（回到浏览器自己的 visible）、再派发一次。
 */
import { createSpace, fixture, submitReview, web } from './support/api';
import { animationsDone, expect, expectVisible, openReview, press, pressAt, scrollYOf, test, toMid, type Page } from './support/test';

/** 切到后台：页面看到的 visibilityState 变成 hidden，派发一次 visibilitychange。 */
async function toBackground(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** 回到前台：去掉上面的改动，visibilityState 回到浏览器自己的值（visible），再派发一次。 */
async function toForeground(page: Page): Promise<void> {
  await page.evaluate(() => {
    const doc = document as unknown as Record<string, unknown>;
    delete doc.visibilityState;
    delete doc.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
}

/** 等某个网页接口的 GET 回来（按路径前缀认）。要在触发之前调用。 */
function getDone(page: Page, pathPrefix: string) {
  return page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.startsWith(pathPrefix) && r.ok(), { timeout: 10_000 });
}

/** 在提交栏写总评，等草稿存到服务端。 */
async function writeComment(page: Page, touch: boolean, text: string): Promise<void> {
  const saved = page.waitForResponse((r) => r.url().includes('/review/draft') && r.request().method() === 'PUT' && r.ok(), { timeout: 10_000 });
  const input = page.locator('.dock input.comment');
  if (!(await input.isVisible())) await press(touch, page.locator('.dock .comment-toggle'));
  await input.fill(text);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await saved;
}

/** 总评框里的内容（平板、手机上先点「总评」展开）。 */
async function commentValue(page: Page, touch: boolean): Promise<string> {
  const input = page.locator('.dock input.comment');
  if (!(await input.isVisible())) await press(touch, page.locator('.dock .comment-toggle'));
  return input.inputValue();
}

/** 选中「背景」第一段里的几个字，打开写批注的浮层（电脑）或底部面板（触屏）。 */
async function openAnnotationEditor(page: Page, touch: boolean): Promise<void> {
  const pos = await page.evaluate(async () => {
    const p = [...document.querySelectorAll('.doc-body [data-block] p')].find((x) => !x.closest('.dec') && (x.textContent ?? '').length > 30)!;
    window.scrollTo({ top: scrollY + p.getBoundingClientRect().top - innerHeight * 0.4, behavior: 'instant' });
    await window.__ab.frame();
    const tn = [...p.childNodes].find((n) => n.nodeType === 3 && (n.textContent ?? '').length > 20)!;
    const range = document.createRange();
    range.setStart(tn, 2);
    range.setEnd(tn, 12);
    if (document.documentElement.dataset.input === 'touch') {
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    }
    const rr = range.getBoundingClientRect();
    return { x1: rr.left + 2, x2: rr.right - 2, y: rr.top + rr.height / 2 };
  });
  if (touch) {
    await page.locator('.touch-act').waitFor();
    await page.waitForTimeout(300);
    await pressAt(page, touch, page.locator('.touch-act'));
  } else {
    await page.mouse.move(pos.x1, pos.y);
    await page.mouse.down();
    await page.mouse.move(pos.x2, pos.y, { steps: 5 });
    await page.mouse.up();
    await page.locator('.sel-btn').waitFor();
    await pressAt(page, touch, page.locator('.sel-btn'));
  }
  await page.locator('.pop textarea').waitFor();
  await animationsDone(page, '.pop');
}

const option = (page: Page, decision: string, label: string) => page.locator(`#dec-${decision} .opt`, { hasText: label }).first();

test.describe('列表', () => {
  // 空间列表只看这个人的空间：用自己注册的账号，不受并行的其他测试建的空间影响
  test.use({ ownAccount: true });

  test('列表开着时 Agent 发了新页面：回到前台后列表、状态标签、侧栏和目录树的数字、空间卡片都跟着变', async ({ page, space }) => {
    const md = (n: number) => fixture('long.md', { slug: `refresh-list-${n}`, title: `刷新检查 ${n}` });
    await space.publish(md(1));
    await page.goto(`/s/${space.id}?status=pending`);
    await expectVisible(page);
    const rows = page.locator('.list .row:not(.head):not(.folder)');
    const tab = page.locator('.status-seg a[aria-selected="true"] .n');
    const side = page.locator('.sidebar .side-link', { hasText: '待批阅' }).locator('.count');
    const folder = page.locator('.tree .node', { hasText: '检查' }).locator('.count');
    await expect(rows).toHaveCount(1);
    await expect(tab).toHaveText('1');
    await expect(side).toHaveText('1');
    await expect(folder).toHaveText('1');

    await space.publish(md(2));
    await toBackground(page);
    const listed = getDone(page, `/api/web/spaces/${space.id}/pages`);
    await toForeground(page);
    await listed;
    await expect(rows).toHaveCount(2);
    // 待批阅最早来的在前：新来的排在最后
    await expect(rows.last()).toContainText('刷新检查 2');
    await expect(tab).toHaveText('2');
    await expect(side).toHaveText('2');
    await expect(folder).toHaveText('2');

    // 空间列表：卡片上的待批阅数
    await page.goto('/');
    await expectVisible(page);
    const num = page.locator('.space-card .sc-num');
    await expect(num).toHaveText('2');
    await space.publish(md(3));
    await toBackground(page);
    const spaces = getDone(page, '/api/web/spaces');
    await toForeground(page);
    await spaces;
    await expect(num).toHaveText('3');
  });

  test('「下一份待处理」停在「都处理完了」时，回到前台后有了新页面就直接打开', async ({ page, space }) => {
    await page.goto('/next');
    await expectVisible(page);
    await expect(page.getByText('都处理完了')).toBeVisible();
    const p = await space.publish(fixture('long.md', { slug: 'refresh-next' }));
    await toBackground(page);
    await toForeground(page);
    await page.waitForURL((u) => u.pathname === `/p/${p.id}`);
    await page.locator('.dock .submit-bar').waitFor();
  });
});

test('批阅页：填了答案、写了总评、批注写了一半时 Agent 发了新版本，回到前台马上出冲突横幅，写的都还在，去新版本时答案和总评带过去', async ({ page, touch, space }) => {
  const slug = 'refresh-conflict';
  const p = await space.publish(fixture('long.md', { slug }));
  await openReview(page, touch, p.id);
  await press(touch, option(page, 'retention', '90 天'));
  await writeComment(page, touch, '先这样，晚点再看');
  await openAnnotationEditor(page, touch);
  await page.locator('.pop textarea').fill('这一段写了一半');

  await space.update(slug, fixture('long.md', { slug, title: '浏览器检查：长页面（第二版）' }));
  await toBackground(page);
  await toForeground(page);
  const banner = page.locator('.r-banners .banner.revise');
  await expect(banner).toContainText('Agent 刚发布了第 2 版');
  // 写的都还在：答案、批注编辑框里的字；总评在草稿里，去第 2 版时带过去（下面查）
  await expect(page.locator('.pop textarea')).toHaveValue('这一段写了一半');
  await expect(option(page, 'retention', '90 天').locator('input')).toBeChecked();
  // 这一版存不进批注了：提示一句，字还在框里
  await press(touch, page.locator('.pop').getByRole('button', { name: '保存批注' }));
  await expect(page.locator('.toast')).toContainText('批注存不进这一版了');
  await expect(page.locator('.pop textarea')).toHaveValue('这一段写了一半');

  await press(touch, banner.getByRole('button', { name: '去第 2 版' }));
  await expect(page.locator('h1')).toHaveText('浏览器检查：长页面（第二版）');
  await expect(page.locator('.r-banners .banner.revise')).toHaveCount(0);
  await expect(option(page, 'retention', '90 天').locator('input')).toBeChecked();
  expect(await commentValue(page, touch)).toBe('先这样，晚点再看');
});

test('同一版刷新时页面不动：滚动位置、展开的折叠块、焦点都不变，页头的队列跟着更新', async ({ page, touch, account }) => {
  const withFold = (slug: string) =>
    fixture('long.md', { slug }).replace('## 风险', '> [!DETAILS] 过程日志\n> 第一行日志\n> 第二行日志\n\n## 风险');
  // 空间名短一些：面包屑很长时，页头的队列从「1/1」变成「1/2」（多了「下一份」的链接）可能折行，那是数据变了带来的变化，不是这里要查的
  const space = await createSpace('刷新', account);
  const p = await space.publish(withFold('refresh-still'));
  await openReview(page, touch, p.id);
  const fold = page.locator('details.fold').first();
  await press(touch, fold.locator('summary'));
  await expect(fold).toHaveAttribute('open', '');
  await toMid(page);
  // 焦点放在折叠块的标题上；给它和正文各做个记号，重新挂载的话记号就没了
  const before = await page.evaluate(() => {
    const summary = document.querySelector<HTMLElement>('details.fold summary')!;
    summary.focus({ preventScroll: true });
    summary.dataset.e2eMark = 'focus';
    document.querySelector<HTMLElement>('.doc')!.dataset.e2eMark = 'doc';
    return { y: scrollY, docTop: document.querySelector('.doc')!.getBoundingClientRect().top, html: document.querySelector('.doc-body')!.innerHTML };
  });
  const queue = page.locator('.queue-nav .q-pos');
  await expect(queue).toContainText('1/1');

  // 同一个空间里又来了一份待批阅：页头的位置会变，这一页本身没变
  await space.publish(fixture('long.md', { slug: 'refresh-still-2', title: '另一份' }));
  await toBackground(page);
  const detail = getDone(page, `/api/web/pages/${p.id}`);
  await toForeground(page);
  await detail;
  // 待批阅最早来的在前：这一份还是第 1 份，共 2 份
  await expect(queue).toContainText('1/2');
  const after = await page.evaluate(async () => {
    await window.__ab.frame();
    await window.__ab.frame();
    return {
      y: scrollY,
      docTop: document.querySelector('.doc')!.getBoundingClientRect().top,
      html: document.querySelector('.doc-body')!.innerHTML,
      open: document.querySelector('details.fold')!.hasAttribute('open'),
      focus: (document.activeElement as HTMLElement | null)?.dataset.e2eMark ?? null,
      doc: document.querySelector<HTMLElement>('.doc')?.dataset.e2eMark ?? null,
    };
  });
  expect(Math.abs(after.y - before.y), `滚动位置：${before.y} → ${after.y}`).toBeLessThanOrEqual(2);
  expect(Math.abs(after.docTop - before.docTop), `正文在屏幕上的位置：${before.docTop} → ${after.docTop}`).toBeLessThanOrEqual(2);
  expect(after.open, '折叠块还展开着').toBe(true);
  expect(after.focus, '焦点还在折叠块的标题上').toBe('focus');
  expect(after.doc, '正文没有重新挂载').toBe('doc');
  expect(after.html === before.html, '正文没有任何变化').toBe(true);
  expect(await scrollYOf(page)).toBe(after.y);
});

test('同一版在别处存了不一样的草稿：回到前台后这里填的答案和总评不被覆盖', async ({ page, touch, space, account }) => {
  const p = await space.publish(fixture('long.md', { slug: 'refresh-draft' }));
  await openReview(page, touch, p.id);
  await press(touch, option(page, 'retention', '90 天'));
  await writeComment(page, touch, '这台设备写的');
  // 另一台设备存了一份不一样的草稿
  await web('PUT', `/pages/${p.id}/review/draft`, { version: 1, answers: {}, comment: '另一台设备写的' }, account);
  await toBackground(page);
  const detail = getDone(page, `/api/web/pages/${p.id}`);
  await toForeground(page);
  await detail;
  await page.evaluate(() => window.__ab.frame());
  await expect(option(page, 'retention', '90 天').locator('input')).toBeChecked();
  expect(await commentValue(page, touch)).toBe('这台设备写的');
});

test('在别处提交了：回到前台后提示并换成提交后的样子，不显示整页加载', async ({ page, touch, space, account }) => {
  const p = await space.publish(fixture('long.md', { slug: 'refresh-elsewhere' }));
  await openReview(page, touch, p.id);
  await submitReview(p, 'revise', '在电脑上提交的', account);
  await toBackground(page);
  // 重建时不该出现整页的「加载中」：页头一直在
  await page.evaluate(() => {
    const w = window as unknown as { __lostHeader: boolean };
    w.__lostHeader = false;
    new MutationObserver(() => {
      if (!document.querySelector('.r-header')) w.__lostHeader = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await toForeground(page);
  await expect(page.locator('.toast')).toContainText('这份批阅已经在别处提交，页面已刷新');
  await expect(page.locator('.r-banners')).toContainText('在电脑上提交的');
  await expect(page.locator('.dock .submit-bar')).toContainText('结论：要求修改');
  expect(await page.evaluate(() => (window as unknown as { __lostHeader: boolean }).__lostHeader), '页头消失过（整页加载）').toBe(false);
});

test('在别处提交了、这里批注写了一半：先不刷新，只提示，写的字还在', async ({ page, touch, space, account }) => {
  const p = await space.publish(fixture('long.md', { slug: 'refresh-hold' }));
  await openReview(page, touch, p.id);
  await openAnnotationEditor(page, touch);
  await page.locator('.pop textarea').fill('还没写完的意见');
  await submitReview(p, 'revise', '在电脑上提交的', account);
  await toBackground(page);
  const detail = getDone(page, `/api/web/pages/${p.id}`);
  await toForeground(page);
  await detail;
  await expect(page.locator('.toast')).toContainText('这里还有没保存的内容，页面先不刷新');
  await expect(page.locator('.pop textarea')).toHaveValue('还没写完的意见');
  await expect(page.locator('.r-banners')).not.toContainText('在电脑上提交的');
});

test('在别处归档了、这里批注写了一半：回到前台后变成只读并提示，编辑框不收起，照样能存', async ({ page, touch, space, account }) => {
  const p = await space.publish(fixture('long.md', { slug: 'refresh-archived' }));
  await openReview(page, touch, p.id);
  await openAnnotationEditor(page, touch);
  await page.locator('.pop textarea').fill('归档前写的批注');
  await web('POST', `/pages/${p.id}/archive`, undefined, account);
  await toBackground(page);
  await toForeground(page);
  await expect(page.locator('.toast')).toContainText('这个页面已经在别处归档');
  await expect(page.locator('.r-banners')).toContainText('这个页面已归档');
  await expect(page.locator('.pop textarea')).toHaveValue('归档前写的批注');
  await press(touch, page.locator('.pop').getByRole('button', { name: '保存批注' }));
  await expect(page.locator('.toast')).toContainText('批注已保存');
  await expect(page.locator('.pop')).toHaveCount(0);
  await expect(page.locator('.r-side .anno-item')).toContainText('归档前写的批注');
});

test('草稿还没存上时在别处提交：页面先不刷新、变成只读，选的答案还在；点「换成提交后的样子」才换', async ({ page, touch, space, account }) => {
  const p = await space.publish(fixture('long.md', { slug: 'refresh-held-draft' }));
  await openReview(page, touch, p.id);
  // 别处先提交了，这一页还不知道；这里再选一个答案，草稿发出去会被服务端以「已提交」拒绝
  await submitReview(p, 'revise', '在电脑上提交的', account);
  const rejected = page.waitForResponse((r) => r.url().includes('/review/draft') && r.status() === 409, { timeout: 15_000 });
  await press(touch, option(page, 'retention', '90 天'));
  await rejected;
  const banners = page.locator('.r-banners');
  await expect(banners).toContainText('这份批阅已经在别处提交');
  await expect(page.locator('.toast')).toContainText('这里还有没保存的内容，页面先不刷新');
  // 没有重新加载：选的答案还在，提交栏给出「换成提交后的样子」
  await expect(option(page, 'retention', '90 天').locator('input')).toBeChecked();
  await expect(banners).not.toContainText('在电脑上提交的');
  await expect(page.locator('.dock')).toContainText('换成提交后的样子');
  await press(touch, banners.getByRole('button', { name: '换成提交后的样子' }));
  await expect(page.locator('.r-banners')).toContainText('在电脑上提交的');
});

test('自己提交过的页面回到前台发现新版本：横幅说这一版已经提交过，去新版本时不带交过的总评', async ({ page, touch, space, account }) => {
  const p = await space.publish(fixture('long.md', { slug: 'refresh-submitted-newer' }));
  await submitReview(p, 'revise', '第一版的总评', account);
  await openReview(page, touch, p.id);
  await expect(page.locator('.r-banners')).toContainText('第一版的总评');
  await space.update('refresh-submitted-newer', fixture('long.md', { slug: 'refresh-submitted-newer', title: '第二版' }));
  await toBackground(page);
  const detail = getDone(page, `/api/web/pages/${p.id}`);
  await toForeground(page);
  await detail;
  const banner = page.locator('.r-banners .banner', { hasText: 'Agent 刚发布了第 2 版' });
  await expect(banner).toContainText('这一版你已经提交过');
  await expect(banner).not.toContainText('会带到新版本');
  await press(touch, banner.getByRole('button', { name: '去第 2 版' }));
  await expect(page.locator('h1')).toContainText('第二版');
  expect(await commentValue(page, touch)).toBe('');
});
