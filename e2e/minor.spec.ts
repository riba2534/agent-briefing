/**
 * 细项（选择题写了 minor: true）：
 * - 正文里收成一行「细项：题干，按推荐：…」，不挡前后的内容、能滑到悬浮元素之外、「改」点得到；没有横向溢出；
 * - 概要卡只列主要的题，「另有 N 项细节」展开后每一项点了都在正文里展开，落在顶栏和提交栏之间；
 * - 点「改」展开后落点同样在顶栏和提交栏之间；改成和推荐不一样的标出来、不能再收起；没改的能收起，焦点回到「改」；
 * - 进度、「下一题」、J / K 只算主要的题；「全部按推荐」不给细项存答案；确认框写明几项细节按推荐办，整个在视口里；
 *   Agent 取到的细项标 by_recommendation，摘要写「细项，没展开：按推荐办」；
 * - 推荐和机主上次见到的不一样（中间隔着只改错字的版本）、他上一版选的选项没了：不收起、概要卡主清单里标原因、
 *   确认框逐项写将按哪一项办，Agent 取到 minor_notice；
 * - 刷新后清空作答过的细项：卡片不收起，焦点还在输入框里。
 */
import { BASE_URL, fixture, web, type Session, type SpaceRef } from './support/api';
import { animationsDone, expect, openReview, press, pressAt, test, waitLanded, type Page } from './support/test';

// 提交后留在本页出「批完了」：和「这个人有哪些页面」有关，用自己注册的账号
test.use({ ownAccount: true });

/** 夹具里的题：主要的题 storage、notify、when，细项 compress、retention（单选）、extra（填空），按出现顺序。 */
const MAIN = ['storage', 'notify', 'when'];
const MINOR = ['compress', 'retention', 'extra'];

async function minorPage(space: SpaceRef, n = 1) {
  return space.publish(fixture('minor.md', { slug: `e2e-minor-${n}` }));
}

const cardState = (page: Page, id: string) => page.evaluate((i) => window.__ab.card(i), id);
const describeCard = (s: Awaited<ReturnType<typeof cardState>>) =>
  `卡片 ${s.top}–${s.bottom}（高 ${s.cardH}），顶栏下沿 ${s.bandTop}，提交栏上沿 ${s.limit}${s.over.length ? `，压着 ${s.over.join('、')}` : ''}`;
const overflow = (page: Page) => page.evaluate(() => Math.round(document.documentElement.scrollWidth - innerWidth));
const toTop = (page: Page) => page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));

/** 正文里的块（含题目卡片和收起的细项）上下相邻的两块不重叠：收起的细项不挡别的内容。 */
async function overlappingBlocks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const body = document.querySelector('.doc-body')!;
    const blocks = [...body.querySelectorAll(':scope > *')].filter((e) => e.getClientRects().length > 0);
    const out: string[] = [];
    for (let i = 1; i < blocks.length; i++) {
      const a = blocks[i - 1]!.getBoundingClientRect();
      const b = blocks[i]!.getBoundingClientRect();
      if (a.bottom > b.top + 0.5) out.push(`${(blocks[i - 1] as HTMLElement).innerText.trim().slice(0, 10)} 和 ${(blocks[i] as HTMLElement).innerText.trim().slice(0, 10)} 重叠 ${Math.round(a.bottom - b.top)}px`);
    }
    return out;
  });
}

test('收起的细项不挡别的内容、能完整露出、「改」点得到；概要卡只列主要的题，「另有 3 项细节」里每一项点了都在正文里展开，落在顶栏和提交栏之间；没有横向溢出', async ({ page, touch, space }) => {
  const p = await minorPage(space);
  await openReview(page, touch, p.id);
  expect(await overflow(page), '批阅页横向溢出（px）').toBeLessThanOrEqual(0);
  await expect(page.locator('.doc .dec-mini')).toHaveCount(3);
  await expect(page.locator('.doc .dec')).toHaveCount(3);
  await expect(page.locator('#dec-compress')).toContainText('细项：备份文件用哪种压缩？，按推荐：zstd');
  expect(await overlappingBlocks(page), '相邻的块重叠').toEqual([]);

  // 每一行都能滑到悬浮元素之外完整露出，行里的「改」中心点点得到
  const rows = await page.evaluate(async () => {
    const fails: string[] = [];
    for (const row of document.querySelectorAll('.doc .dec-mini')) {
      const r = await window.__ab.reveal(row);
      if (!r.ok) fails.push(`${row.id} 被${r.over?.join('、') || '视口'}挡住（高 ${r.h}）`);
      const btn = row.querySelector('.mini-open')!;
      const h = window.__ab.hits(btn);
      if (!h.ok) fails.push(`${row.id} 的「改」被 ${h.at} 盖住`);
    }
    return fails;
  });
  expect(rows).toEqual([]);

  if (touch) {
    // 触屏上点收起的那一行的文字：不当成点选段落写批注（屏幕下方不出现「给这一段写批注」）
    await page.locator('#dec-retention').evaluate(async (e) => {
      e.scrollIntoView({ block: 'center', behavior: 'instant' });
      await window.__ab.settle();
    });
    await pressAt(page, touch, page.locator('#dec-retention .mini-q'));
    await page.waitForTimeout(200);
    await expect(page.locator('.dock .touch-act')).toHaveCount(0);
  }

  // 概要卡：只列主要的题，下面一行「另有 3 项细节」
  await toTop(page);
  await expect(page.locator('.overview .todo')).toHaveCount(3);
  const toggle = page.locator('.overview .ov-minor-toggle');
  await expect(toggle).toHaveText('另有 3 项细节，不改就按推荐办');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await press(touch, toggle);
  const list = page.locator('.overview .minor-list .todo');
  await expect(list).toHaveCount(3);
  await expect(list.first()).toContainText('按推荐 zstd');

  const fails: string[] = [];
  for (const [i, id] of MINOR.entries()) {
    await toTop(page);
    await page.waitForTimeout(100);
    await press(touch, list.nth(i));
    await expect(page.locator(`#dec-${id}`), `${id} 展开成卡片`).toHaveClass(/\bdec minor\b/);
    const s = await waitLanded(page, () => cardState(page, id));
    if (!s.ok) fails.push(`概要卡里的细项 ${id}：${describeCard(s)}`);
  }
  expect(fails).toEqual([]);
  expect(await overlappingBlocks(page), '展开以后相邻的块重叠').toEqual([]);
  expect(await overflow(page), '展开以后横向溢出（px）').toBeLessThanOrEqual(0);
});

test('点「改」展开：落在顶栏和提交栏之间；改成和推荐不一样的标出来、不能再收起；没改的点「收起」回到一行，焦点在「改」上', async ({ page, touch, space }) => {
  const p = await minorPage(space);
  await openReview(page, touch, p.id);
  const row = page.locator('#dec-compress');
  await row.evaluate(async (e) => {
    e.scrollIntoView({ block: 'center', behavior: 'instant' });
    await window.__ab.settle();
  });
  await pressAt(page, touch, row.locator('.mini-open'));
  await expect(row).toHaveClass(/\bdec minor\b/);
  const s = await waitLanded(page, () => cardState(page, 'compress'));
  expect(s.ok, describeCard(s)).toBe(true);
  await expect(row.locator('.minor-close')).toBeVisible();

  // 选和推荐不一样的：标出来，「收起」不再出现（改过的保持展开）
  await press(touch, row.locator('label.opt').filter({ hasText: 'gzip' }));
  await expect(row.locator('.chip.rec-diff')).toHaveText('和推荐不一样');
  await expect(row.locator('.minor-close')).toHaveCount(0);

  // 另一道细项：展开后不改，收起回一行
  const other = page.locator('#dec-retention');
  await other.evaluate(async (e) => {
    e.scrollIntoView({ block: 'center', behavior: 'instant' });
    await window.__ab.settle();
  });
  await pressAt(page, touch, other.locator('.mini-open'));
  await expect(other).toHaveClass(/\bdec minor\b/);
  await waitLanded(page, () => cardState(page, 'retention'));
  await press(touch, other.locator('.minor-close'));
  await expect(other).toHaveClass('dec-mini');
  await expect(other.locator('.mini-open')).toBeFocused();

  // 概要卡里：改过的那项写「你选：gzip」并标出和推荐不一样，没改的写按推荐
  await toTop(page);
  await press(touch, page.locator('.overview .ov-minor-toggle'));
  const list = page.locator('.overview .minor-list .todo');
  await expect(list.nth(0)).toContainText('你选：gzip');
  await expect(list.nth(0)).toContainText('和推荐不一样');
  await expect(list.nth(1)).toContainText('按推荐 30 天');
  expect(await overflow(page), '横向溢出（px）').toBeLessThanOrEqual(0);
});

test('进度、「下一题」、J / K 只算主要的题；「全部按推荐」不给细项存答案；确认框写明几项细节按推荐办；Agent 取到按推荐办', async ({ page, touch, space }) => {
  const p = await minorPage(space);
  await openReview(page, touch, p.id);
  await expect(page.locator('.overview .ov-label', { hasText: '需要你决定' })).toContainText('必答 0/2');
  await expect(page.locator('.dock .progress-text')).toContainText('必答 0/2');

  if (!touch) {
    // J 去下一道没答的（必答优先），K 回上一题；收起的细项都跳过
    await page.locator('h1').click({ position: { x: 2, y: 2 } });
    const fails: string[] = [];
    for (const [key, id] of [['j', 'storage'], ['j', 'when'], ['k', 'notify']] as const) {
      await page.keyboard.press(key);
      const st = await waitLanded(page, () => cardState(page, id));
      if (!st.ok) fails.push(`${key.toUpperCase()} 到 ${id}：${describeCard(st)}`);
    }
    expect(fails).toEqual([]);
  }

  // 提交栏「下一题」去第一道必答题
  await toTop(page);
  await page.evaluate(() => window.__ab.frame());
  await pressAt(page, touch, page.locator('.dock .next-btn'));
  const first = await waitLanded(page, () => cardState(page, 'storage'));
  expect(first.ok, describeCard(first)).toBe(true);

  // 全部按推荐：主要的题都答上，细项还是收起的一行（没有多存答案）；主要的题都答了，「下一题」不再出现
  await toTop(page);
  await press(touch, page.locator('.overview').getByRole('button', { name: /全部按推荐/ }));
  await expect(page.locator('.dock .progress-text')).toContainText('必答 2/2');
  await expect(page.locator('.doc .dec-mini')).toHaveCount(3);
  await expect(page.locator('.dock .next-btn')).toHaveCount(0);

  await press(touch, page.locator('.dock .btn.primary', { hasText: '同意并提交' }));
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await animationsDone(page, '[role=dialog]');
  await expect(dialog.locator('.rc-row.rc-minor')).toContainText('2 项没展开，按推荐办；1 项填空没展开，不填');
  // 细项不逐题列（只列主要的 3 题）
  await expect(dialog.locator('.rc-row .rc-n')).toHaveText(['1', '2', '3']);
  const box = await dialog.evaluate((d) => {
    const r = d.getBoundingClientRect();
    return r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
  });
  expect(box, '确认框整个在视口里').toBe(true);
  await press(touch, dialog.getByRole('button', { name: '确认提交' }));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.r-banners .next-up')).toBeVisible();

  const res = await fetch(`${BASE_URL}/api/v1/pages/${p.slug}/review`, { headers: { authorization: `Bearer ${space.key}` } });
  expect(res.status).toBe(200);
  const r = (await res.json()) as { review: { verdict: string; decisions: Record<string, unknown>[] }; markdown: string; next: string };
  expect(r.review.verdict).toBe('approve');
  const byId = Object.fromEntries(r.review.decisions.map((d) => [d.id as string, d]));
  for (const id of MAIN) {
    expect(byId[id], id).not.toHaveProperty('minor');
    expect(byId[id]!.skipped, id).toBe(false);
  }
  expect(byId.compress).toMatchObject({ minor: true, by_recommendation: true, skipped: true, answer: null });
  expect(byId.retention).toMatchObject({ minor: true, by_recommendation: true, skipped: true });
  expect(byId.extra).toMatchObject({ minor: true, by_recommendation: false, skipped: true });
  expect(r.markdown).toContain('compress 备份文件用哪种压缩？→ 细项，没展开：按推荐办（zstd）');
  expect(r.next).toContain('细项里 by_recommendation 为 true 的（用户没展开）照推荐执行，不用再问');
});

/** 一份小方案：一道必答的主要的题 storage、一道单选细项 format（选项和推荐可换）、一道填空细项 label。tag 让内容不同、成为新版本。 */
function smallPlan(slug: string, opts: { formatOptions?: string; formatRec?: string; tag?: string; labelQuestion?: string } = {}): string {
  return [
    '---',
    'title: 细项要看一眼',
    'summary: 要你定存在哪。',
    `slug: ${slug}`,
    '---',
    '',
    `要你定存在哪。${opts.tag ?? ''}`,
    '',
    '```decision',
    'id: storage',
    'question: 存到哪里？',
    'type: single',
    'options: [对象存储, 家里的 NAS]',
    'recommended: 对象存储',
    '```',
    '',
    '```decision',
    'id: format',
    'question: 压缩格式？',
    'type: single',
    `options: ${opts.formatOptions ?? '[zstd, gzip]'}`,
    `recommended: ${opts.formatRec ?? 'zstd'}`,
    'minor: true',
    '```',
    '',
    '```decision',
    'id: label',
    `question: ${opts.labelQuestion ?? '文件名前缀？'}`,
    'type: text',
    'minor: true',
    '```',
    '',
  ].join('\n');
}

const ANS = (selected: string[], text: string | null = null) => ({ selected, other: null, text, note: null });

/** 打开第 v 版之前，用网页接口把第 1 版按 answers 提交成「要求修改」（Agent 随后发了新版本）。 */
async function reviseV1(account: Session, pageId: string, answers: Record<string, unknown>) {
  await web('POST', `/pages/${pageId}/review/submit`, { version: 1, verdict: 'revise', answers, comment: '再想想' }, account);
}

async function collect(space: SpaceRef, slug: string) {
  const res = await fetch(`${BASE_URL}/api/v1/pages/${slug}/review`, { headers: { authorization: `Bearer ${space.key}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as { review: { decisions: Record<string, unknown>[] }; markdown: string };
}

/** 同意并提交，确认框里 format 那一行（文字），确认后等「批完了」。 */
async function approveAndReadFormatRow(page: Page, touch: boolean): Promise<string> {
  await press(touch, page.locator('.dock .btn.primary', { hasText: '同意并提交' }));
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await animationsDone(page, '[role=dialog]');
  const row = (await dialog.locator('.rc-row').filter({ hasText: '压缩格式？' }).textContent()) ?? '';
  const fits = await dialog.evaluate((d) => {
    const r = d.getBoundingClientRect();
    return r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
  });
  expect(fits, '确认框整个在视口里').toBe(true);
  await press(touch, dialog.getByRole('button', { name: '确认提交' }));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.r-banners .next-up')).toBeVisible();
  return row.replace(/\s+/g, ' ');
}

test('场景 A：第 1 版没展开的细项，第 2 版改了推荐、第 3 版只改错字：第 3 版上不收起、标明推荐从什么改成什么，确认框写将按哪一项办，Agent 取到 minor_notice', async ({ page, touch, space, account }) => {
  const slug = 'look-a';
  const p = await space.publish(smallPlan(slug));
  await reviseV1(account, p.id, { storage: ANS(['o1']) });
  await space.update(slug, smallPlan(slug, { formatRec: 'gzip', tag: '（第 2 版）' }));
  const v3 = await space.update(slug, smallPlan(slug, { formatRec: 'gzip', tag: '（第 3 版，改了错字）' }));
  expect(v3.version).toBe(3);
  await openReview(page, touch, p.id);

  const card = page.locator('#dec-format');
  await expect(card).toHaveClass(/\bdec minor\b/);
  await expect(card.locator('.minor-notice')).toHaveText('推荐和第 1 版不同：当时是「zstd」，现在是「gzip」');
  const row = page.locator('.overview .todo-list').first().locator('.todo', { hasText: '压缩格式？' });
  await expect(row).toContainText('推荐和第 1 版不同');
  // 主要的题答了以后，「下一题」去这道细项（不跳过），落在顶栏和提交栏之间
  await press(touch, page.locator('#dec-storage label.opt').filter({ hasText: '对象存储' }));
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.evaluate(() => window.__ab.frame());
  await pressAt(page, touch, page.locator('.dock .next-btn'));
  const s = await waitLanded(page, () => cardState(page, 'format'));
  expect(s.ok, describeCard(s)).toBe(true);

  const recap = await approveAndReadFormatRow(page, touch);
  expect(recap).toContain('没改，按推荐办：gzip');
  expect(recap).toContain('推荐和第 1 版不同：当时是「zstd」，现在是「gzip」');
  // 提交以后的只读页：和发给 Agent 的一致，写按推荐办，不再提示看一眼
  await expect(page.locator('#dec-format')).toHaveClass('dec-mini');
  await expect(page.locator('#dec-format')).toContainText('按推荐：gzip');
  await expect(page.locator('.minor-notice')).toHaveCount(0);
  const r = await collect(space, slug);
  const format = r.review.decisions.find((d) => d.id === 'format');
  expect(format).toMatchObject({ by_recommendation: true, minor_notice: { reason: 'recommendation_changed', version: 1, before: ['zstd'] } });
  expect(r.markdown).toContain('页面上提示过用户');
});

test('场景 C 之后点「先放着」：只读页上这道细项只写没展开，不再写「不改就按现在的推荐办」，没有待处理记号；Agent 取到 on_hold 和 minor_notice', async ({ page, touch, space, account }) => {
  const slug = 'look-c-hold';
  const p = await space.publish(smallPlan(slug));
  await reviseV1(account, p.id, { storage: ANS(['o1']), format: ANS(['o1']) });
  await space.update(slug, smallPlan(slug, { formatOptions: '[gzip, xz]', formatRec: 'gzip', tag: '（第 2 版）' }));
  await openReview(page, touch, p.id);
  await expect(page.locator('#dec-format')).toHaveClass(/\bdec minor\b/);
  await press(touch, page.locator('.overview .ov-quick').getByRole('button', { name: '先放着' }));
  await expect(page.locator('.r-banners .next-up')).toBeVisible();
  const row = page.locator('#dec-format');
  await expect(row).toHaveClass('dec-mini');
  await expect(row).toContainText('没展开（推荐：gzip）');
  // 空间名带着这条检查的标题（项目名短的尺寸上标题没被截掉这半句），顶栏和面包屑里的空间名不算
  await expect(page.getByText('不改就按现在的推荐办').filter({ hasNotText: '场景 C' })).toHaveCount(0);
  await expect(page.locator('.overview .todo-list').first().locator('.todo', { hasText: '压缩格式？' })).toHaveCount(0);
  const r = await collect(space, slug);
  expect(r.review.decisions.find((d) => d.id === 'format')).toMatchObject({ minor_notice: { reason: 'previous_answer', version: 1 } });
});

test('要看一眼的细项改了又清空：不出现点了没用的「收起」，卡片照旧展开', async ({ page, touch, space, account }) => {
  const slug = 'look-close';
  const p = await space.publish(smallPlan(slug));
  await reviseV1(account, p.id, { storage: ANS(['o1']), label: ANS([], '主机名') });
  await space.update(slug, smallPlan(slug, { labelQuestion: '备份文件名用什么前缀？', tag: '（第 2 版）' }));
  await openReview(page, touch, p.id);
  const card = page.locator('#dec-label');
  await expect(card).toHaveClass(/\bdec minor\b/);
  const input = card.locator('textarea').first();
  await input.evaluate(async (e) => {
    e.scrollIntoView({ block: 'center', behavior: 'instant' });
    await window.__ab.settle();
  });
  await pressAt(page, touch, input);
  await page.keyboard.type('日期');
  await input.fill('');
  await expect(card).toHaveClass(/\bdec minor\b/);
  await expect(card.locator('.minor-close')).toHaveCount(0);
});

test('场景 C：第 1 版亲手选的选项第 2 版没了：不收起、概要卡主清单写已经没有了，确认框不算进「没展开，按推荐办」而是逐项列出，Agent 取到 minor_notice', async ({ page, touch, space, account }) => {
  const slug = 'look-c';
  const p = await space.publish(smallPlan(slug));
  await reviseV1(account, p.id, { storage: ANS(['o1']), format: ANS(['o1']) });
  await space.update(slug, smallPlan(slug, { formatOptions: '[gzip, xz]', formatRec: 'gzip', tag: '（第 2 版）' }));
  await openReview(page, touch, p.id);

  await expect(page.locator('#dec-format')).toHaveClass(/\bdec minor\b/);
  const row = page.locator('.overview .todo-list').first().locator('.todo', { hasText: '压缩格式？' });
  // 简写的选项按位置编号：第 2 版的 o1 是 gzip，和第 1 版选的 zstd 对不上，答案没沿用
  await expect(row).toContainText('上一版选的是「zstd」');
  await press(touch, page.locator('#dec-storage label.opt').filter({ hasText: '对象存储' }));

  const recap = await approveAndReadFormatRow(page, touch);
  expect(recap).toContain('没改，按推荐办：gzip');
  expect(recap).toContain('上一版选的是「zstd」');
  const r = await collect(space, slug);
  expect(r.review.decisions.find((d) => d.id === 'format')).toMatchObject({ by_recommendation: true, minor_notice: { reason: 'previous_answer', version: 1, before: ['zstd'] } });
});

test('刷新后清空作答过的填空细项：卡片不收起，焦点还在输入框里，接着能打字', async ({ page, touch, space, account }) => {
  const p = await space.publish(smallPlan('look-edit'));
  await web('PUT', `/pages/${p.id}/review/draft`, { version: 1, answers: { label: ANS([], '主机名') }, comment: '' }, account);
  await openReview(page, touch, p.id);
  const card = page.locator('#dec-label');
  await expect(card).toHaveClass(/\bdec minor\b/);
  const input = card.locator('textarea').first();
  await expect(input).toHaveValue('主机名');
  await input.evaluate(async (e) => {
    e.scrollIntoView({ block: 'center', behavior: 'instant' });
    await window.__ab.settle();
  });
  await pressAt(page, touch, input);
  await expect(input).toBeFocused();
  await input.fill('');
  await expect(card).toHaveClass(/\bdec minor\b/);
  await expect(input).toBeFocused();
  await page.keyboard.type('日期');
  await expect(input).toHaveValue('日期');
});
