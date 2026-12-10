/**
 * 一页多题时按题提交（先交已答的几题）：
 * - 提交栏「更多」和概要卡题目清单下面都点得到「先交已答的 N 题」；确认框列出这几题和选的是什么；交了之后进入下一份，提示写已交几题、还剩几题；
 * - 返回查看：横幅写已交几题、还剩几题，交出去的题锁住标「已交给 Agent」；Agent 取走之前能撤回；
 * - 剩下的题整页同意：确认框说清已交的不受影响，Agent 只拿到剩下的；
 * - 有了入口和已交的题以后提交栏不变高、进度文字不被挤没，菜单整个在视口里、每项都点得到；
 * - 提交后自动进入下一份时跳过交了一部分的页面；页头的上一份能主动走到它；批完了那一屏给直接去看它的入口。
 */
import { BASE_URL, createSpace, type Session, type SpaceRef } from './support/api';
import { expect, expectVisible, openReview, press, pressAt, test, type Locator, type Page } from './support/test';

// 提交后进入下一份、批完了：和「这个人有哪些页面」有关，用自己注册的账号
test.use({ ownAccount: true });

const uniq = (testInfo: { project: { name: string }; testId: string }) => `${testInfo.project.name} ${testInfo.testId.slice(0, 6)}`;

const CHECKLIST_TITLE = '待处理的 MR 清单';

/**
 * 9 道单选题的清单（每个 MR 一题：合入、关掉、先放着）。minor 时第 9 题后面再加两道细项（单选 squash、填空 tag），
 * 细项收成一行、不算进「已交 6/9」「还剩 3 题」。
 */
function checklistMd(slug: string, minor = false): string {
  const lines = ['---', `title: ${CHECKLIST_TITLE}`, 'summary: 9 个 MR 等你拍板，每个一题。', `slug: ${slug}`, '---', '', '## 背景', '这些 MR 都过了 CI。', '', '## 需要你决定'];
  for (let i = 1; i <= 9; i++) {
    lines.push('```decision', `id: mr${i}`, `question: MR !${100 + i} 怎么处理？`, 'options: [合入, 关掉, 先放着]', 'recommended: 合入', '```', '');
  }
  if (minor) {
    lines.push('```decision', 'id: squash', 'question: 合入时压成一个提交吗？', 'options: [压成一个, 保留原样]', 'recommended: 压成一个', 'minor: true', '```', '');
    lines.push('```decision', 'id: tag', 'question: 合入后打什么标签？', 'type: text', 'minor: true', '```', '');
  }
  lines.push('## 风险', '合入后观察一天。', '');
  return lines.join('\n');
}

/** 一份短方案（一道必答题）。 */
function shortMd(slug: string, title: string): string {
  return ['---', `title: ${title}`, `summary: ${title} 的摘要。`, `slug: ${slug}`, '---', '', '## 背景', '一段正文。', '', '## 需要你决定', '```decision', 'id: pick', 'question: 选哪个？', 'options: [甲, 乙]', 'recommended: 甲', '```', ''].join('\n');
}

interface Seeded {
  space: SpaceRef;
  checklist: { id: string; slug: string };
  others: { id: string; slug: string; title: string }[];
}

/** 先发清单，再发几份短方案：清单排在待处理最前面。minor：清单里带两道细项。 */
async function seed(account: Session, name: string, others: string[], minor = false): Promise<Seeded> {
  const space = await createSpace(name, account);
  const c = await space.publish(checklistMd('mr-list', minor));
  const out: Seeded['others'] = [];
  for (const [i, title] of others.entries()) {
    await new Promise((r) => setTimeout(r, 15));
    const slug = `s-${i}`;
    const p = await space.publish(shortMd(slug, title));
    out.push({ id: p.id, slug, title });
  }
  return { space, checklist: { id: c.id, slug: 'mr-list' }, others: out };
}

interface AgentResult {
  status: string;
  review: {
    verdict: string;
    batch?: number;
    decisions: { id: string; answer_labels: string[] | null; minor?: true; by_recommendation?: boolean }[];
    undecided?: { id: string }[];
    decided_earlier?: { id: string }[];
  } | null;
  next: string;
}

async function agentReview(space: SpaceRef, slug: string, peek = false): Promise<AgentResult> {
  const res = await fetch(`${BASE_URL}/api/v1/pages/${slug}/review${peek ? '?peek=true' : ''}`, { headers: { authorization: `Bearer ${space.key}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as AgentResult;
}

/** 等进入某一份。交了之后要先找下一份、取回详情再换页，CI 的 macOS WebKit 上要几秒，留足 15 秒。 */
async function waitPath(page: Page, id: string) {
  await page.waitForURL((u) => u.pathname === `/p/${id}`, { timeout: 15_000 });
  await page.locator('h1').waitFor();
}

/**
 * 交了之后空间里没有别的待批阅，留在本页：等确认框关掉、「批完了」出来、回到顶部停下。
 * 横幅在交上去那一刻就出来了，那时确认框还开着（「已交，正在找下一份…」），找完才关；只等横幅就按坐标点提交栏，会点在确认框的遮罩上。
 */
async function stayed(page: Page) {
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.r-banners .next-up')).toBeVisible();
  await page.evaluate(() => window.__ab.settle());
}

const notice = (page: Page) => page.locator('.advanced').textContent().then((t) => (t ?? '').replace(/\s+/g, ' ').trim());
const card = (page: Page, n: number) => page.locator(`#dec-mr${n}`);

/** 第 n 题选某一项（默认合入）。 */
async function pick(page: Page, touch: boolean, n: number, label = '合入') {
  const opt = card(page, n).locator('label.opt').filter({ hasText: label });
  await press(touch, opt);
  await expect(opt).toHaveClass(/\bsel\b/);
}

/** 打开提交栏的「更多」，点里面的「先交已答的 N 题」。 */
async function handOverFromMenu(page: Page, touch: boolean, n: number) {
  const more = page.locator('.dock .more-btn');
  await pressAt(page, touch, more);
  const menu = page.locator('.dock .quick-menu');
  await expect(menu).toBeVisible();
  await pressAt(page, touch, menu.getByRole('menuitem', { name: new RegExp(`^先交已答的 ${n} 题`) }));
}

/** 确认框：标题、列出的题（文字）；点「交给 Agent」。 */
async function confirmHandOver(page: Page, touch: boolean, n: number): Promise<string[]> {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`先交这 ${n} 题给 Agent？`);
  const rows = (await dialog.locator('.rc-row').allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
  await press(touch, dialog.getByRole('button', { name: '交给 Agent' }));
  return rows;
}

/** 元素中心点没被别的东西（顶栏、提交栏）盖住。 */
async function unobscured(el: Locator): Promise<boolean> {
  return el.evaluate((e) => window.__ab.unobscured(e));
}

test('答了 6 题：提交栏「更多」里先交这 6 题，确认框列出题和选项；进入下一份，提示写已交 6 题、还剩 3 题；Agent 取到 partial', async ({ page, touch, account }, testInfo) => {
  const { space, checklist, others } = await seed(account, `按题提交 ${uniq(testInfo)}`, ['第二份']);
  await openReview(page, touch, checklist.id);
  for (const n of [1, 2, 3, 4, 5]) await pick(page, touch, n);
  await pick(page, touch, 6, '关掉');
  await handOverFromMenu(page, touch, 6);
  const rows = await confirmHandOver(page, touch, 6);
  expect(rows).toHaveLength(6);
  expect(rows[0]).toContain('MR !101 怎么处理？');
  expect(rows[0]).toContain('合入');
  expect(rows[5]).toContain('关掉');

  await waitPath(page, others[0]!.id);
  expect(await notice(page)).toContain(`已交「${CHECKLIST_TITLE}」里的 6 题，还剩 3 题`);
  const r = await agentReview(space, checklist.slug, true);
  expect(r.status).toBe('reviewed');
  expect(r.review?.verdict).toBe('partial');
  expect(r.review?.decisions.map((d) => d.id)).toEqual(['mr1', 'mr2', 'mr3', 'mr4', 'mr5', 'mr6']);
  expect(r.review?.undecided?.map((d) => d.id)).toEqual(['mr7', 'mr8', 'mr9']);
  expect(r.next).toMatch(/^这只是其中 6 题的决定，还有 3 题用户没定，整页还没有结论/);

  await test.step('返回查看：横幅写已交 6/9、还剩 3 题，6 题锁住标「已交给 Agent」，其余能答；撤回后 6 题回到能改', async () => {
    await press(touch, page.getByRole('link', { name: /^返回查看上一份/ }));
    await waitPath(page, checklist.id);
    const banner = page.locator('.r-banners .handover-banner');
    await expect(banner).toContainText('已交 6/9 题给 Agent，还剩 3 题');
    await expect(page.locator('.doc .dec.handed')).toHaveCount(6);
    await expect(card(page, 1).locator('.handed-chip')).toHaveText('已交给 Agent');
    await expect(card(page, 1).locator('input.opt-input').first()).toBeDisabled();
    await expect(card(page, 7).locator('input.opt-input').first()).toBeEnabled();
    await expect(page.locator('.overview .todo.handed')).toHaveCount(6);
    await press(touch, banner.getByRole('button', { name: '撤回' }));
    await expect(page.locator('.doc .dec.handed')).toHaveCount(0);
    await expect(card(page, 6).locator('label.opt.sel')).toContainText('关掉');
    expect((await agentReview(space, checklist.slug, true)).status).toBe('pending');
  });

  await test.step('再从概要卡题目清单下面的入口交一次：同样确认、进入下一份；Agent 取走后横幅说已取走、没有撤回', async () => {
    const entry = page.locator('.overview .ov-handover .handover-btn');
    await expect(entry).toHaveText(/先交已答的 6 题/);
    await entry.scrollIntoViewIfNeeded();
    expect(await unobscured(entry), '概要卡里的入口没被盖住').toBe(true);
    await press(touch, entry);
    await confirmHandOver(page, touch, 6);
    await waitPath(page, others[0]!.id);
    expect((await agentReview(space, checklist.slug)).review?.batch).toBe(1);
    await press(touch, page.getByRole('link', { name: /^返回查看上一份/ }));
    await waitPath(page, checklist.id);
    const banner = page.locator('.r-banners .handover-banner');
    await expect(banner).toContainText('Agent 已经取走了交出去的题');
    await expect(banner.getByRole('button', { name: '撤回' })).toHaveCount(0);
  });
});

for (const minor of [false, true]) {
  test(`交了 6 题之后剩下的整页同意：确认框说已交的不受影响、只列剩下的题；Agent 只拿到剩下的 3 题${minor ? '（带细项：细项不算还剩、只剩细项时不再给「先交」，整页同意时按推荐办）' : ''}`, async ({ page, touch, account }, testInfo) => {
    const { space, checklist } = await seed(account, `剩下的同意 ${uniq(testInfo)}`, [], minor);
    await openReview(page, touch, checklist.id);
    for (const n of [1, 2, 3, 4, 5, 6]) await pick(page, touch, n);
    await handOverFromMenu(page, touch, 6);
    await confirmHandOver(page, touch, 6);
    // 空间里没有别的待批阅：留在本页，剩下的题接着能答
    await stayed(page);
    await expect(page.locator('.r-banners .handover-banner')).toContainText('已交 6/9 题给 Agent，还剩 3 题');
    // Agent 先取走这 6 题
    expect((await agentReview(space, checklist.slug)).review?.batch).toBe(1);
    for (const n of [7, 8, 9]) await pick(page, touch, n, '先放着');
    // 全部答完：「先交已答的」不再出现（全部交用整页结论）
    await pressAt(page, touch, page.locator('.dock .more-btn'));
    await expect(page.locator('.dock .quick-menu').getByRole('menuitem')).toHaveText([/^不归我管，别跟了/, /^先放着/]);
    await page.keyboard.press('Escape');
    if (await page.locator('.dock .quick-menu').count()) await pressAt(page, touch, page.locator('.dock .more-btn'));

    await press(touch, page.locator('.dock .btn.primary', { hasText: '同意并提交' }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('已交给 Agent 的 6 题不受影响，这个结论只管还没交的 3 题');
    await expect(dialog.locator('.rc-row').filter({ hasText: 'MR !' })).toHaveCount(3);
    if (minor) await expect(dialog.locator('.rc-row.rc-minor')).toContainText('1 项没展开，按推荐办；1 项填空没展开，不填');
    await press(touch, dialog.getByRole('button', { name: '确认提交' }));
    await expect(page.locator('.r-banners .banner.ok:not(.next-up)')).toContainText('提交了批阅，结论');
    const r = await agentReview(space, checklist.slug);
    expect(r.review?.verdict).toBe('approve');
    expect(r.review?.decisions.map((d) => [d.id, d.answer_labels?.[0]])).toEqual([
      ['mr7', '先放着'],
      ['mr8', '先放着'],
      ['mr9', '先放着'],
      ...(minor ? [['squash', undefined], ['tag', undefined]] : []),
    ]);
    if (minor) {
      expect(r.review?.decisions.filter((d) => d.minor).map((d) => [d.id, d.by_recommendation])).toEqual([
        ['squash', true],
        ['tag', false],
      ]);
    }
    expect(r.review?.decided_earlier).toHaveLength(6);
  });
}

test('有了「先交已答的」和已交的题以后：提交栏行数和高度不变，进度文字没被挤没；菜单整个在视口里，每项都点得到', async ({ page, touch, size, account }, testInfo) => {
  const { checklist } = await seed(account, `按题提交布局 ${uniq(testInfo)}`, ['第二份']);
  await openReview(page, touch, checklist.id);
  await expectVisible(page);
  const measure = () =>
    page.evaluate(() => {
      const bar = document.querySelector('.dock .submit-bar')!;
      const text = document.querySelector('.dock .progress-text');
      const btns = [...bar.querySelectorAll('button')].filter((b) => b.getClientRects().length > 0);
      const mids = btns.map((x) => { const r = x.getBoundingClientRect(); return (r.top + r.bottom) / 2; }).sort((x, y) => x - y);
      return {
        height: Math.round(bar.getBoundingClientRect().height),
        rows: mids.filter((y, i) => i === 0 || y - mids[i - 1]! > 12).length,
        clipped: text ? text.scrollWidth - text.clientWidth : 0,
      };
    });
  const before = await measure();
  for (const n of [1, 2]) await pick(page, touch, n);
  // 有入口时
  const withEntry = await measure();
  expect(withEntry.rows).toBe(before.rows);
  expect(Math.abs(withEntry.height - before.height), `提交栏高度 ${before.height} → ${withEntry.height}`).toBeLessThanOrEqual(1);
  await pressAt(page, touch, page.locator('.dock .more-btn'));
  const menu = page.locator('.dock .quick-menu');
  await expect(menu.getByRole('menuitem')).toHaveText([/^先交已答的 2 题/, /^不归我管，别跟了/, /^先放着/]);
  await page.locator('.dock .quick-menu').evaluate((m) => Promise.all(m.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))));
  const fit = await menu.evaluate((m) => {
    const r = m.getBoundingClientRect();
    const items = [...m.querySelectorAll('[role=menuitem]')].map((it) => {
      const ir = it.getBoundingClientRect();
      const hit = document.elementFromPoint(ir.left + ir.width / 2, ir.top + ir.height / 2);
      return !!hit && it.contains(hit);
    });
    return { inside: r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5, items };
  });
  expect(fit, `菜单 ${size}`).toEqual({ inside: true, items: [true, true, true] });
  await pressAt(page, touch, menu.getByRole('menuitem', { name: /^先交已答的 2 题/ }));
  await confirmHandOver(page, touch, 2);
  await page.waitForURL((u) => u.pathname !== `/p/${checklist.id}`, { timeout: 15_000 });
  await openReview(page, touch, checklist.id);
  // 有已交的题时：进度写「已交 2/9」（窄屏上这一段本来就不显示），提交栏同样不变高
  const after = await measure();
  expect(after.rows).toBe(before.rows);
  expect(Math.abs(after.height - before.height), `提交栏高度 ${before.height} → ${after.height}`).toBeLessThanOrEqual(1);
  expect(after.clipped, '进度文字被截掉的宽度').toBeLessThanOrEqual(1);
  const banner = page.locator('.r-banners .handover-banner');
  await expect(banner).toBeVisible();
  const undo = banner.getByRole('button', { name: '撤回' });
  await undo.scrollIntoViewIfNeeded();
  expect(await unobscured(undo), '横幅里的撤回没被盖住').toBe(true);
});

test('自动进入下一份时跳过交了一部分的页面；页头「上一份」能主动走到它；批完了那一屏给直接去看它的入口', async ({ page, touch, account }, testInfo) => {
  const { checklist, others } = await seed(account, `跳过 ${uniq(testInfo)}`, ['第二份']);
  const second = others[0]!;
  await openReview(page, touch, checklist.id);
  for (const n of [1, 2, 3]) await pick(page, touch, n);
  await handOverFromMenu(page, touch, 3);
  await confirmHandOver(page, touch, 3);
  await waitPath(page, second.id);

  // 页头：清单仍在待批阅里（第 1 份），这一份是第 2 份；「上一份」指向清单
  await expect(page.locator('.q-pos').first()).toContainText('2/2');
  const prev = page.locator('.queue-nav .q-btn.prev');
  await expect(prev).toHaveAttribute('aria-label', new RegExp(CHECKLIST_TITLE));

  // 批完第二份：不再跳回清单，批完了那一屏写清单交了一部分，给入口
  await press(touch, page.locator('#dec-pick label.opt').filter({ hasText: '甲' }));
  await press(touch, page.locator('.dock .btn.primary', { hasText: '同意并提交' }));
  await press(touch, page.getByRole('dialog').getByRole('button', { name: '确认提交' }));
  const done = page.locator('.r-banners .next-up');
  await expect(done).toContainText('还有 1 份交了一部分');
  await expect(done).toContainText('还剩 6 题');
  expect(new URL(page.url()).pathname).toBe(`/p/${second.id}`);
  await press(touch, done.getByRole('link', { name: new RegExp(`打开交了一部分的「${CHECKLIST_TITLE}」`) }));
  await waitPath(page, checklist.id);
  await expect(page.locator('.r-banners .handover-banner')).toContainText('已交 3/9 题给 Agent，还剩 6 题');
});

test('页面开着时在别处交了一批：回到前台后那几题锁住、横幅出来；这里没交的题上刚选的答案还在', async ({ page, touch, account }, testInfo) => {
  const { checklist } = await seed(account, `别处交 ${uniq(testInfo)}`, []);
  await openReview(page, touch, checklist.id);
  // 这里先在第 7 题上选了「关掉」（等草稿存上）
  const saved = page.waitForResponse((r) => r.url().includes('/review/draft') && r.request().method() === 'PUT' && r.ok(), { timeout: 10_000 });
  await pick(page, touch, 7, '关掉');
  await saved;
  // 另一台设备交了第 1、2 题
  const res = await fetch(`${BASE_URL}/api/web/pages/${checklist.id}/review/handover`, {
    method: 'POST',
    headers: { cookie: account.cookie, 'x-csrf-token': account.csrf, 'content-type': 'application/json' },
    body: JSON.stringify({
      version: 1,
      ids: ['mr1', 'mr2'],
      answers: { mr1: { selected: ['o1'], other: null, text: null, note: null }, mr2: { selected: ['o2'], other: null, text: null, note: null }, mr7: { selected: ['o2'], other: null, text: null, note: null } },
      comment: '',
    }),
  });
  expect(res.status).toBe(200);
  // 切到后台再回来：重新取详情
  const got = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/api/web/pages/${checklist.id}` && r.ok(), { timeout: 10_000 });
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.evaluate(() => {
    const doc = document as unknown as Record<string, unknown>;
    delete doc.visibilityState;
    delete doc.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await got;
  await expect(page.locator('.r-banners .handover-banner')).toContainText('已交 2/9 题给 Agent，还剩 7 题');
  await expect(card(page, 2).locator('label.opt.sel')).toContainText('关掉');
  await expect(card(page, 2).locator('input.opt-input').first()).toBeDisabled();
  await expect(card(page, 7).locator('label.opt.sel')).toContainText('关掉');
  await expect(card(page, 7).locator('input.opt-input').first()).toBeEnabled();
});

test('答第一题、答到能交、全部答完：正在答的题在屏幕上不动，页面也不滚（入口一直占着位置，不在答题时冒出来）', async ({ page, touch, account }, testInfo) => {
  const { checklist } = await seed(account, `入口不推正文 ${uniq(testInfo)}`, []);
  await openReview(page, touch, checklist.id);
  const results: string[] = [];
  for (const n of [5, 6, 1, 2, 3, 4, 7, 8, 9]) {
    const c = card(page, n);
    await c.evaluate(async (e) => {
      e.scrollIntoView({ block: 'center', behavior: 'instant' });
      await window.__ab.settle();
    });
    const before = await c.evaluate((e) => ({ y: Math.round(scrollY), top: Math.round(e.getBoundingClientRect().top) }));
    await pressAt(page, touch, c.locator('label.opt').filter({ hasText: '合入' }));
    await expect(c.locator('label.opt.sel')).toHaveCount(1);
    await page.waitForTimeout(250);
    const after = await c.evaluate((e) => ({ y: Math.round(scrollY), top: Math.round(e.getBoundingClientRect().top) }));
    if (Math.abs(after.y - before.y) > 1 || Math.abs(after.top - before.top) > 1) results.push(`第 ${n} 题：scrollY ${before.y}→${after.y}，题目顶部 ${before.top}→${after.top}`);
  }
  expect(results).toEqual([]);
});

test('交了之后接着写总评、马上点横幅里的「撤回」：写的总评不丢；只写了备注的必答题交出去后，剩下的答完能整页同意', async ({ page, touch, account }, testInfo) => {
  const { space, checklist } = await seed(account, `撤回不丢 ${uniq(testInfo)}`, []);
  await openReview(page, touch, checklist.id);
  // 第 1 题只写备注，第 2 题选合入
  await press(touch, card(page, 1).locator('.dec-foot button', { hasText: '备注' }));
  await card(page, 1).locator('textarea.note').fill('先问一下作者');
  await pick(page, touch, 2);
  await handOverFromMenu(page, touch, 2);
  await confirmHandOver(page, touch, 2);
  await stayed(page);
  const banner = page.locator('.r-banners .handover-banner');
  await expect(banner).toContainText('已交 2/9 题给 Agent');
  // 写总评后不等自动保存，马上撤回
  const input = page.locator('.dock input.comment');
  if (!(await input.isVisible())) await pressAt(page, touch, page.locator('.dock .comment-toggle'));
  await input.fill('第 3 题之后再说');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await press(touch, banner.getByRole('button', { name: '撤回' }));
  await expect(page.locator('.doc .dec.handed')).toHaveCount(0);
  if (!(await input.isVisible())) await pressAt(page, touch, page.locator('.dock .comment-toggle'));
  await expect(input).toHaveValue('第 3 题之后再说');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  // 再交一次，剩下的答完，整页同意：只写了备注的第 1 题算答了
  await handOverFromMenu(page, touch, 2);
  await confirmHandOver(page, touch, 2);
  await stayed(page);
  for (const n of [3, 4, 5, 6, 7, 8, 9]) await pick(page, touch, n);
  await expect(page.locator('.overview .ov-label', { hasText: '需要你决定' })).toContainText('必答 9/9');
  await press(touch, page.locator('.dock .btn.primary', { hasText: '同意并提交' }));
  await press(touch, page.getByRole('dialog').getByRole('button', { name: '确认提交' }));
  await expect(page.locator('.r-banners .banner.ok:not(.next-up)')).toContainText('提交了批阅，结论');
  const r = await agentReview(space, checklist.slug);
  expect(r.review?.verdict).toBe('approve');
  expect(r.review?.decisions.map((d) => d.id)).toEqual(['mr1', 'mr2', 'mr3', 'mr4', 'mr5', 'mr6', 'mr7', 'mr8', 'mr9']);
});

test.describe('交了之后找下一份没成功、队列回来得慢', () => {
  // 要拦页面发的队列请求：Service Worker 转发的请求 page.route 拦不到
  test.use({ serviceWorkers: 'block' });

  test('队列回来之前先点开总评写字：队列回来后焦点还在总评框里，总评框不收起，写的字还在', async ({ page, touch, account }, testInfo) => {
    const { checklist } = await seed(account, `队列慢 ${uniq(testInfo)}`, []);
    await openReview(page, touch, checklist.id);
    await pick(page, touch, 1);
    await pick(page, touch, 2);
    await handOverFromMenu(page, touch, 2);
    // 确认框开着时才开始拦：交完找下一份时取队列失败（留在本页，重新取队列）；重新取的那次一直挂着，等测试放行
    const queueUrl = /\/api\/web\/spaces\/[^/]+\/pages\?status=pending/;
    let calls = 0;
    let release = () => {};
    const released = new Promise<void>((r) => (release = r));
    await page.route(queueUrl, async (route) => {
      calls++;
      if (calls === 1) return route.abort('connectionrefused');
      await released;
      await route.continue();
    });
    await confirmHandOver(page, touch, 2);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.r-banners .handover-banner')).toContainText('已交 2/9 题给 Agent');
    await expect(page.locator('.r-banners .next-up')).toHaveCount(0);

    // 窄屏点「总评」换出总评框，宽屏总评框一直在
    const input = page.locator('.dock input.comment');
    const toggle = page.locator('.dock .comment-toggle');
    await pressAt(page, touch, (await toggle.isVisible()) ? toggle : input);
    await expect(input).toBeFocused();
    await page.keyboard.type('第 3 题之后再说');

    const queue = page.waitForResponse((r) => queueUrl.test(r.url()));
    release();
    await queue;
    await expect(page.locator('.r-banners .next-up')).toBeVisible();
    // 队列回来那一下（渲染「批完了」之后的副作用里）原来会把焦点挪到「回到页面列表」，总评框跟着收起
    await page.evaluate(() => window.__ab.frame());
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('第 3 题之后再说');
    expect(calls, '取队列的请求：第一次失败，之后的等放行').toBeGreaterThanOrEqual(2);
  });
});
