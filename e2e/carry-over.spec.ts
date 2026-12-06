/**
 * 新版本发布后，旧版本上的东西跟过来：
 * - 旧版本上没随批阅提交的批注和总评，进入新版本的草稿，提交新版本时一起交给 Agent（离线存了草稿、正在批两种情形）；
 * - 沿用上一版的答案时，Agent 改了推荐要看得出来，「全部按推荐」只改该改的题，确认框标出没采纳推荐的题。
 */
import { BASE_URL, web, type PageRef, type SpaceRef } from './support/api';
import { expect, openReview, press, test, type Page } from './support/test';

/** 三道单选题。第 2 版：q1 的推荐从「甲」改成「乙」，q3 去掉了「C 方案」，第二段删掉。 */
function md(slug: string, v: 1 | 2): string {
  const second = v === 1 ? '这一段在第 2 版会删掉。\n\n' : '';
  return `---
title: 跟到新版本 ${slug}
summary: 第 ${v} 版。
slug: ${slug}
---

## 背景
这一段会保留，用来挂批注，说明现在的备份状况。

${second}## 需要你决定
\`\`\`decision
id: q1
question: 存储放哪里？
type: single
options: [甲, 乙, 丙]
recommended: ${v === 1 ? '甲' : '乙'}
\`\`\`

\`\`\`decision
id: q2
question: 旧数据怎么处理？
type: single
options: [保留, 删除]
recommended: 保留
\`\`\`

\`\`\`decision
id: q3
question: 选哪个实现方案？
type: single
options: ${v === 1 ? '[A 方案, B 方案, C 方案]' : '[A 方案, B 方案]'}
recommended: A 方案
\`\`\`
`;
}

const choice = (id: string) => ({ selected: [id], other: null, text: null, note: null });

interface AgentResult {
  status: string;
  review: { comment: string; annotations: { body: string; from_version: number }[]; decisions: { id: string; followed_recommendation: boolean | null }[] };
  markdown: string;
}

async function collect(space: SpaceRef, slug: string): Promise<AgentResult> {
  const res = await fetch(`${BASE_URL}/api/v1/pages/${slug}/review`, { headers: { authorization: `Bearer ${space.key}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as AgentResult;
}

/** 侧栏（触屏是批注面板）里的文字。 */
async function sideText(page: Page, touch: boolean): Promise<string> {
  const btn = page.locator('.dock .anno-btn');
  if (await btn.isVisible()) {
    await press(touch, btn);
    await page.locator('.r-side .sheet-close').waitFor({ state: 'visible' });
    await page.waitForTimeout(300);
  }
  const text = (await page.locator('.r-side').innerText()).replace(/\s+/g, ' ');
  const close = page.locator('.r-side .sheet-close');
  if (await close.isVisible()) await press(touch, close);
  return text;
}

const overviewText = async (page: Page) => (await page.locator('.overview').innerText()).replace(/\s+/g, ' ');

/** 点结论按钮，在确认弹窗里读内容；confirm 为真时确认提交，否则「再看看」。 */
async function verdict(page: Page, touch: boolean, label: string, confirm: boolean): Promise<string> {
  await press(touch, page.getByRole('button', { name: label, exact: true }));
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  const text = (await dialog.innerText()).replace(/\s+/g, ' ');
  await dialog.getByRole('button', { name: confirm ? '确认提交' : '再看看' }).click();
  return text;
}

async function seedV1Draft(page: PageRef, comment: string) {
  await web('PUT', `/pages/${page.id}/review/draft`, { version: 1, answers: { q1: choice('o1'), q2: choice('o2') }, comment });
}

test('离线时旧版本存了草稿：新版本里批注和总评都跟过来，提交后 Agent 取到', async ({ page, touch, space }) => {
  const slug = 'carry-offline';
  const v1 = await space.publish(md(slug, 1));
  await seedV1Draft(v1, '离线时写的总评。');
  await web('POST', `/pages/${v1.id}/annotations`, {
    version: 1,
    anchor: { type: 'text', block: 'b2', section: '背景', quote: { exact: '说明现在的备份状况', prefix: '', suffix: '' } },
    kind: 'question',
    body: '今晚有发布窗口吗？',
  });
  await web('POST', `/pages/${v1.id}/annotations`, { version: 1, anchor: { type: 'block', block: 'b3', section: '背景' }, kind: 'comment', body: '这一段删了以后挂在章节上。' });
  await space.update(slug, md(slug, 2));

  await openReview(page, touch, v1.id);
  const side = await sideText(page, touch);
  expect(side).toContain('今晚有发布窗口吗？');
  expect(side).toContain('这一段删了以后挂在章节上。');
  expect(side).toContain('来自第 1 版 · 还没发给 Agent');
  expect(side).toContain('挂在「背景」');
  expect(side, '没发出去的批注不能出现在「已发给 Agent」里').not.toContain('已发给 Agent');
  await expect(page.locator('.r-banners')).toContainText('还没发给 Agent，已带到这一版');
  await expect(page.locator('#review-comment')).toHaveValue('离线时写的总评。');

  await press(touch, page.locator('#dec-q3 .opt', { hasText: 'B 方案' }));
  const recap = await verdict(page, touch, '同意并提交', true);
  expect(recap).toContain('2 条（其中 2 条来自更早的版本）');
  await expect(page.locator('.banner', { hasText: '提交了批阅' }).first()).toBeVisible();

  const r = await collect(space, slug);
  expect(r.review.annotations.map((a) => a.from_version)).toEqual([1, 1]);
  expect(r.review.annotations.map((a) => a.body).sort()).toEqual(['今晚有发布窗口吗？', '这一段删了以后挂在章节上。'].sort());
  expect(r.review.comment).toBe('离线时写的总评。');
  expect(r.markdown).toContain('写在第 1 版');
});

test('正在批时 Agent 发了新版本：去新版本后批注、总评、版本标记都对，提交后 Agent 取到', async ({ page, touch, space }) => {
  const slug = 'carry-live';
  const v1 = await space.publish(md(slug, 1));
  // 先写好一条批注（之前在这一版上写的），再打开页面接着批
  await web('POST', `/pages/${v1.id}/annotations`, { version: 1, anchor: { type: 'block', block: 'b2', section: '背景' }, kind: 'change_request', body: '备份要异地一份。' });
  await openReview(page, touch, v1.id);
  const saved = () => page.waitForResponse((r) => r.url().includes('/review/draft') && r.request().method() === 'PUT' && r.ok());
  let wait = saved();
  await press(touch, page.locator('#dec-q1 .opt', { hasText: '甲' }));
  await wait;
  const box = page.locator('#review-comment');
  if (!(await box.isVisible())) await press(touch, page.locator('button[aria-controls="review-comment"]'));
  wait = saved();
  await box.fill('批到一半写的总评。');
  await wait;

  await space.update(slug, md(slug, 2));
  await verdict(page, touch, '要求修改', true);
  const banner = page.locator('.banner', { hasText: 'Agent 刚发布了第 2 版' });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('批注也会带到新版本');
  const options = await page.locator('select.ver option').allInnerTexts();
  expect(options.filter((o) => o.includes('最新')), '「（最新）」只挂在第 2 版上').toEqual([expect.stringMatching(/^v2/)]);

  await press(touch, banner.getByRole('button', { name: '去第 2 版' }));
  await expect(page.locator('select.ver')).toHaveValue('2');
  await page.locator('.dock .submit-bar').waitFor();
  const side = await sideText(page, touch);
  expect(side).toContain('备份要异地一份。');
  expect(side).toContain('来自第 1 版 · 还没发给 Agent');
  await expect(page.locator('#review-comment')).toHaveValue('批到一半写的总评。');

  const recap = await verdict(page, touch, '要求修改', true);
  expect(recap).toContain('1 条（其中 1 条来自更早的版本）');
  await expect(page.locator('.banner', { hasText: '提交了批阅' }).first()).toBeVisible();

  const r = await collect(space, slug);
  expect(r.review.annotations).toHaveLength(1);
  expect(r.review.annotations[0]).toMatchObject({ body: '备份要异地一份。', from_version: 1 });
  expect(r.review.comment).toBe('批到一半写的总评。');
});

test('沿用的答案推荐变了：概要卡标出来，「全部按推荐」只改该改的题，确认框标出没采纳推荐的题', async ({ page, touch, space }) => {
  const slug = 'carry-rec';
  const v1 = await space.publish(md(slug, 1));
  // 第 1 版：q1 选了推荐的「甲」，q2 有意没选推荐（选「删除」），q3 选了第 2 版里删掉的「C 方案」
  await web('PUT', `/pages/${v1.id}/review/draft`, { version: 1, answers: { q1: choice('o1'), q2: choice('o2'), q3: choice('o3') }, comment: '' });
  await space.update(slug, md(slug, 2));

  await openReview(page, touch, v1.id);
  const before = await overviewText(page);
  expect(before).toContain('沿用第 1 版');
  expect(before).toContain('推荐已改为 乙');
  expect(before).toContain('第 1 版选的「C 方案」这一版已经没有了，需要重新选');
  await expect(page.locator('.overview .todo', { hasText: '旧数据怎么处理' }), '推荐没变的 q2 不标').not.toContainText('推荐已改为');
  // 这一版亲手答 q3（不选推荐）：必答都答完了，但 q1 推荐已改，「同意并提交」不显示「都好了」
  await press(touch, page.locator('#dec-q3 .opt', { hasText: 'B 方案' }));
  const submit = page.getByRole('button', { name: '同意并提交' });
  await expect(page.locator('.overview')).toContainText('必答 3/3');
  await expect(submit, '有推荐已改的题时不显示「都好了」').not.toHaveClass(/\bready\b/);
  const allRec = page.locator('.overview').getByRole('button', { name: '全部按推荐', exact: true });
  await expect(allRec).toBeEnabled();

  await press(touch, allRec);
  await expect(page.locator('.overview')).not.toContainText('推荐已改为');
  const after = await overviewText(page);
  expect(after).toContain('你选：乙');
  expect(after, '有意不按推荐的 q2 不动').toContain('你选：删除');
  expect(after, '这一版亲手选的 q3 不动').toContain('你选：B 方案');
  await expect(submit).toHaveClass(/\bready\b/);

  const recap = await verdict(page, touch, '同意并提交', false);
  expect(recap).toContain('未采纳推荐（推荐：保留）');
  expect(recap).toContain('未采纳推荐（推荐：A 方案）');
  expect(recap.match(/未采纳推荐/g), 'q1 已按推荐，不标').toHaveLength(2);
});
