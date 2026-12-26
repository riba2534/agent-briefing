/**
 * 有工作台的空间，日常进度只有一个入口：打开空间落在工作台，后退回到来的地方；从工作台点待处理、全部页面、历史看板都到得了、停得住，刷新也还在；
 * 工作台打不开时停在那一页给出口，不来回跳；没有工作台、或者还没发过快照的空间照旧；历史看板、空间卡片不再和工作台各报各的数；
 * 别人的空间、不存在的空间、未登录分不出区别；几个空间各有工作台时各落各的。
 */
import { BASE_URL, createSpace, fixture, putSnapshot, registerUser, saveTemplate, snapshot, type PageRef, type SpaceRef } from './support/api';
import { expect, expectVisible, openPage, openReview, press, test, type Locator, type Page } from './support/test';

// 用自己的账号：要看空间卡片、切换空间，管理员账号下有并行的其他测试建的空间
test.use({ ownAccount: true });

const root = (space: SpaceRef) => `/s/${space.id}/dashboard/work-progress`;
/** 网页取工作台数据的接口（不含 /events、/templates 这些）。 */
const DATA_API = /\/api\/web\/spaces\/[^/]+\/dashboards\/work-progress(\?|$)/;
/** 现在的地址，不含域名。 */
const at = (page: Page) => page.evaluate(() => location.pathname + location.search);
/** 横向溢出的像素。和 clientWidth 比：Chromium 模拟手机时 innerWidth 会跟着内容变宽。 */
const overflowX = (page: Page) => page.evaluate(() => Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth));
const headLink = (page: Page, name: string) => page.locator('.db-head-links').getByRole('link', { name });
const sideLink = (page: Page, name: string) => page.locator('.side-link').filter({ has: page.locator('.label', { hasText: new RegExp(`^${name}$`) }) });

const plan = (slug: string, title: string) =>
  ['---', `title: ${title}`, `summary: ${title}，选一个做法。`, `slug: ${slug}`, '---', '', '## 背景', '', '两种做法都试过，差别不大。'].join('\n');
const item = (slug: string, title: string, state: string) =>
  ['---', `title: ${title}`, 'type: item', `slug: ${slug}`, `summary: ${title}的现状。`, `state: ${state}`, '---', '', '## 现状', '', '正文。'].join('\n');

/** 一件「等你」的事项、一份待批的方案；withSnapshot 时再发一份快照。 */
async function seed(space: SpaceRef, withSnapshot = true): Promise<{ storage: PageRef }> {
  await space.publish(item('blog-redesign', '博客改版', 'needs_you'));
  const storage = await space.publish(plan('photo-storage', '旧硬盘上的照片要不要删'));
  if (withSnapshot) await putSnapshot(space, snapshot());
  return { storage };
}

/** 等地址变成 path 并且不再变：来回跳的话隔一会儿就不在这里了。 */
async function stays(page: Page, path: string, shown: Locator): Promise<void> {
  await expect.poll(() => at(page)).toBe(path);
  await expect(shown).toBeVisible();
  await page.waitForTimeout(400);
  expect(await at(page), '停得住').toBe(path);
  await expect(shown).toBeVisible();
}

const says = (page: Page) => page.locator('.db-says');
const listTitle = (page: Page, title: string) => page.locator('.pane-title h1', { hasText: new RegExp(`^${title}$`) });

/** 触屏尺寸先点一下左边的空白，进入触屏输入方式。 */
async function ready(page: Page, touch: boolean): Promise<void> {
  await expectVisible(page);
  if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));
  await expect(page.locator('html'), '输入方式').toHaveAttribute('data-input', touch ? 'touch' : 'mouse');
}

/** 侧栏收在抽屉里的尺寸先打开抽屉。 */
async function openSidebar(page: Page, touch: boolean): Promise<void> {
  await expect(page.locator('.pane-title h1')).toBeVisible();
  const button = page.getByRole('button', { name: '打开目录' });
  if (await button.isVisible()) await press(touch, button);
  await expect(page.locator('.sidebar')).toBeVisible();
}

/** 能点的范围有多高、多宽：从中心往四边找，点到的还是它自己（把 ::after 撑开的算进来）。 */
const hitSize = (locator: Locator) =>
  locator.evaluate(async (el) => {
    await window.__ab.reveal(el);
    const r = el.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    const mine = (px: number, py: number) => el.contains(document.elementFromPoint(px, py));
    const reach = (dx: number, dy: number) => {
      let n = 0;
      while (n < 60 && mine(x + dx * (n + 0.25), y + dy * (n + 0.25))) n += 0.25;
      return n;
    };
    return { h: reach(0, -1) + reach(0, 1), w: reach(-1, 0) + reach(1, 0) };
  });

test('从空间列表点进来落在工作台，后退回到空间列表，再进还是工作台；空间卡片不再写事项里等你几件', async ({ page, touch, space }) => {
  await seed(space);
  await openPage(page, '/');
  await ready(page, touch);
  const card = page.locator('.space-card', { hasText: space.name });
  await expect(card.locator('.sc-items')).toHaveText('事项 1 件');
  await expect(card.locator('.sc-plate')).toContainText('待批阅');
  for (let i = 0; i < 2; i++) {
    await press(touch, card);
    await stays(page, root(space), says(page));
    await page.goBack();
    await stays(page, '/', card);
  }
});

test('从工作台点待处理、全部页面、历史看板：都到得了、停得住；刷新还在原处；面包屑、空间切换回到工作台', async ({ page, touch, space }) => {
  await seed(space);
  const places: [link: string, path: string, shown: () => Locator][] = [
    ['待处理', `/s/${space.id}?status=pending`, () => listTitle(page, '待批阅')],
    ['全部页面', `/s/${space.id}?status=all`, () => listTitle(page, '全部页面')],
    ['历史看板', `/s/${space.id}/board`, () => page.locator('.board .bd-cols')],
  ];
  await openPage(page, `/s/${space.id}`);
  await stays(page, root(space), says(page));
  await ready(page, touch);
  await expect(headLink(page, '待处理')).toHaveText('待处理1 份');
  for (const [name, path, shown] of places) {
    await press(touch, headLink(page, name));
    await stays(page, path, shown());
    await page.reload();
    await stays(page, path, shown());
    await page.goBack();
    await stays(page, root(space), says(page));
  }

  // 列表里：标签页、类型筛选点回「全部」仍是列表；面包屑、空间切换回到工作台，再后退是列表
  await openPage(page, `/s/${space.id}?status=pending`);
  await ready(page, touch);
  await press(touch, page.locator('.status-seg').getByRole('tab', { name: '全部' }));
  await stays(page, `/s/${space.id}?status=all`, listTitle(page, '全部页面'));
  await press(touch, page.locator('.type-seg').getByRole('link', { name: '事项' }));
  await stays(page, `/s/${space.id}?type=item`, listTitle(page, '全部页面'));
  await press(touch, page.locator('.type-seg').getByRole('link', { name: '全部' }));
  await stays(page, `/s/${space.id}?status=all`, listTitle(page, '全部页面'));
  await press(touch, page.locator('.crumbs').getByRole('link', { name: space.name }));
  await stays(page, root(space), says(page));
  await page.goBack();
  await stays(page, `/s/${space.id}?status=all`, listTitle(page, '全部页面'));
  await press(touch, page.locator('.space-switch'));
  await press(touch, page.locator('.space-menu').getByRole('menuitem', { name: space.name }));
  await stays(page, root(space), says(page));
});

test('侧栏：工作台排第一，看板叫「历史看板」、不带数字，待处理的数字还在；点「全部页面」停在列表', async ({ page, touch, space }) => {
  await seed(space);
  await openPage(page, `/s/${space.id}/board`);
  await ready(page, touch);
  await openSidebar(page, touch);
  await expect(page.locator('.side-group').first().locator('.label')).toHaveText(['工作台', '历史看板', '全部页面', '待批阅', '等 Agent 取走']);
  await expect(sideLink(page, '历史看板').locator('.count')).toHaveCount(0);
  await expect(sideLink(page, '历史看板')).toHaveAttribute('aria-current', 'page');
  await expect(sideLink(page, '待批阅').locator('.count.hot')).toHaveText('1');
  await press(touch, sideLink(page, '全部页面'));
  await stays(page, `/s/${space.id}?status=all`, listTitle(page, '全部页面'));
  await openSidebar(page, touch);
  await expect(sideLink(page, '全部页面')).toHaveAttribute('aria-current', 'page');
  await press(touch, sideLink(page, '工作台'));
  await stays(page, root(space), says(page));
});

test('历史看板：标题下面一句说明和去工作台的链接，内容和筛选照旧；没有横向溢出', async ({ page, touch, space }) => {
  await seed(space);
  await openPage(page, `/s/${space.id}/board`);
  await ready(page, touch);
  await expect(page.locator('.pane-title h1')).toHaveText('历史看板');
  const past = page.locator('.bd-past');
  await expect(past).toHaveText('日常进展看工作台，这里留作批阅和历史查询');
  await expect(page.locator('.bd-pending')).toContainText('1 份等你处理');
  await expect(page.locator('.bd-col.col-needs_you .lv-card')).toHaveCount(1);
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  if (touch) expect((await hitSize(past.getByRole('link'))).h, '链接能点的高度').toBeGreaterThanOrEqual(43);
  await press(touch, past.getByRole('link'));
  await stays(page, root(space), says(page));
});

test('工作台页头：三个入口排在一行，不挤成按钮墙；触屏至少 44px；键盘走得到，焦点看得见', async ({ page, touch, browserName, size, space }) => {
  await seed(space);
  await openPage(page, root(space));
  await ready(page, touch);
  await expect(says(page)).toBeVisible();
  const box = async (l: Locator) => (await l.boundingBox())!;
  const links = page.locator('.db-head-links a');
  await expect(links).toHaveText(['待处理1 份', '全部页面', '历史看板']);
  const tops = await links.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size, '三个入口在同一行').toBe(1);
  const h1 = await box(page.locator('.db-head h1'));
  expect(tops[0], '和标题同一行').toBeLessThan(h1.y + h1.height);
  const buttons = await page.locator('.db-head-btns > *').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(buttons, '按钮只剩自定义视图和都看过了').toHaveLength(2);
  expect(new Set(buttons).size, '按钮在同一行').toBe(1);
  expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
  if (touch) {
    for (const link of await links.all()) {
      const { w, h } = await hitSize(link);
      expect(Math.min(w, h), `${await link.innerText()} 能点的范围`).toBeGreaterThanOrEqual(43);
    }
  }
  if (size === 'desktop' || size === 'wide') {
    await page.locator('.space-switch').focus();
    for (const name of ['待处理', '全部页面', '历史看板']) {
      // 头像菜单在顶栏右边，先经过它
      for (let i = 0; i < 3 && !(await headLink(page, name).evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
      await expect(headLink(page, name)).toBeFocused();
      expect(await headLink(page, name).evaluate((e) => getComputedStyle(e).outlineStyle), '看得见焦点').not.toBe('none');
    }
    await page.keyboard.press('Enter');
    await stays(page, `/s/${space.id}/board`, page.locator('.board .bd-cols'));
  }
});

test.describe('工作台打不开', () => {
  // 要拦页面发的请求：Service Worker 转发的请求 page.route 拦不到（WebKit）
  test.use({ serviceWorkers: 'block' });

  for (const [name, status, body, says] of [
    ['出错', 500, { error: { code: 'internal', message: '服务器出错了' } }, '没能加载出来'],
    ['没有了', 404, { error: { code: 'dashboard_not_found', message: '这个空间里没有工作台' } }, '这里还没有工作台'],
  ] as const) {
    test(`${name}：停在工作台那一页说明原因，不跳回空间；「全部页面」「历史看板」都到得了`, async ({ page, touch, space }) => {
      await seed(space);
      await page.route(DATA_API, (route) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ ...body, errors: [body.error] }) }));
      await openPage(page, `/s/${space.id}`);
      const problem = page.locator('.empty', { hasText: says });
      await stays(page, root(space), problem);
      await ready(page, touch);
      expect(await overflowX(page), '横向溢出（px）').toBeLessThanOrEqual(0);
      const exit = (label: string) => page.locator('.page-pad').getByRole('link', { name: label });
      await press(touch, exit('全部页面'));
      await stays(page, `/s/${space.id}?status=all`, listTitle(page, '全部页面'));
      await page.goBack();
      await stays(page, root(space), problem);
      await press(touch, exit('历史看板'));
      await stays(page, `/s/${space.id}/board`, page.locator('.board .bd-cols'));
    });
  }
});

test('还没有快照的空间照旧：只存了模板时落在看板，侧栏叫「看板」、标着几件在等你；列表看到一半来了第一份快照不被带走，再进空间才落到工作台', async ({ page, touch, space }) => {
  await seed(space, false);
  await saveTemplate(space, { html: '<p>照片归档</p>' });
  await openPage(page, `/s/${space.id}`);
  await stays(page, `/s/${space.id}/board`, page.locator('.board .bd-cols'));
  await ready(page, touch);
  await expect(page.locator('.pane-title h1')).toHaveText('看板');
  await expect(page.locator('.bd-past')).toHaveCount(0);
  await openSidebar(page, touch);
  await expect(sideLink(page, '看板').locator('.count.hot')).toHaveText('1');
  await press(touch, sideLink(page, '全部页面'));
  await stays(page, `/s/${space.id}`, listTitle(page, '全部页面'));

  await putSnapshot(space, snapshot());
  await expect(async () => {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('.side-link .label', { hasText: '历史看板' })).toHaveCount(1, { timeout: 1500 });
  }).toPass({ timeout: 10_000 });
  await stays(page, `/s/${space.id}`, listTitle(page, '全部页面'));
  await press(touch, page.locator('.crumbs').getByRole('link', { name: space.name }));
  await stays(page, root(space), says(page));
});

test('批完最后一份后点「回到页面列表」：停在列表，不跳回工作台', async ({ page, touch, space }) => {
  const { storage } = await seed(space);
  await openReview(page, touch, storage.id);
  await press(touch, page.getByRole('button', { name: '同意并提交' }));
  await press(touch, page.getByRole('dialog').getByRole('button', { name: '确认提交' }));
  const back = page.locator('.next-up').getByRole('link', { name: '回到页面列表' });
  await expect(back).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await press(touch, back);
  await stays(page, `/s/${space.id}?status=all`, listTitle(page, '全部页面'));
});

test('别人的空间和不存在的空间打开哪个地址都一样，响应里也分不出来；没登录一律去登录页', async ({ page, browser }) => {
  const theirs = await createSpace('别人的空间', await registerUser());
  await seed(theirs);
  const NONE = 'sp_nosuchspace00000';
  const tails = ['', '/dashboard', '/dashboard/work-progress', '/dashboard/home'];

  /** 打开以后停在哪、看到什么、这个空间的接口各答了什么（空间 id 换成同一个写法再比）。 */
  const visit = async (id: string, tail: string) => {
    const answers: Promise<string>[] = [];
    const listen = (r: import('@playwright/test').Response) => {
      if (r.url().includes(`/api/web/spaces/${id}`)) answers.push(r.text().then((t) => `${new URL(r.url()).pathname} ${r.status()} ${t}`));
    };
    page.on('response', listen);
    await openPage(page, `/s/${id}${tail}`);
    await expect(page.locator('.empty')).toContainText('找不到这个空间');
    await page.waitForLoadState('networkidle');
    page.off('response', listen);
    const seen = [await at(page), await page.title(), await page.locator('#root').innerText(), ...[...new Set(await Promise.all(answers))].sort()];
    return seen.map((s) => s.replaceAll(id, '<id>'));
  };
  for (const tail of tails) {
    const seen = await visit(theirs.id, tail);
    expect(seen.length, '接口答过').toBeGreaterThan(3);
    expect(seen.join('\n')).not.toMatch(/照片|博客|work-progress"/);
    expect(seen, tail).toEqual(await visit(NONE, tail));
  }

  const guest = await browser.newContext({ baseURL: BASE_URL });
  for (const tail of tails) {
    for (const id of [theirs.id, NONE]) {
      // 每个地址开一个新标签：登录页是前端换过去的，在同一个标签里接着打开下一个，Firefox 偶尔一直等不到导航完成
      const tab = await guest.newPage();
      await openPage(tab, `/s/${id}${tail}`);
      await tab.waitForURL((u) => u.pathname === '/login');
      await expect(tab.locator('input[type="password"]')).toBeVisible();
      // 不带 slug 的工作台地址也不先换：登录以后再说
      expect(new URL(tab.url()).searchParams.get('next')).toBe(`/s/${id}${tail}`);
      await tab.close();
    }
  }
  await guest.close();
});

test('两个空间各有工作台、页面标识也一样：切换空间各落各的，页面链接只指向自己空间里的那一份', async ({ page, touch, account, space }) => {
  const other = await createSpace('另一处归档', account);
  const [here, there] = [await seed(space), await seed(other)];
  await openPage(page, `/s/${space.id}`);
  await stays(page, root(space), says(page));
  await ready(page, touch);
  for (const [name, target, mine, not] of [
    [other.name, other, there, here],
    [space.name, space, here, there],
  ] as const) {
    await press(touch, page.locator('.space-switch'));
    await press(touch, page.locator('.space-menu').getByRole('menuitem', { name }));
    await stays(page, root(target), says(page));
    await expect(page.locator('.space-switch .name')).toHaveText(name);
    const hrefs = await page.locator('main a[href]').evaluateAll((els) => els.map((e) => e.getAttribute('href')!));
    expect(hrefs).toContain(`/p/${mine.storage.id}`);
    expect(hrefs).not.toContain(`/p/${not.storage.id}`);
    expect(hrefs.filter((h) => h.startsWith('/s/') && !h.startsWith(`/s/${target.id}`)), '没有指向别的空间的地址').toEqual([]);
  }
  await openPage(page, `/s/${other.id}`);
  await stays(page, root(other), says(page));
  // 没有工作台的那种空间不受别的空间影响
  const plain = await createSpace('随手记', account);
  await plain.publish(fixture('long.md', { slug: 'plain' }));
  await openPage(page, `/s/${plain.id}`);
  await stays(page, `/s/${plain.id}`, listTitle(page, '全部页面'));
});
