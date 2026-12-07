/**
 * 已归档的待处理页面（PR #12 第 3 处）：只读、页面上有「恢复」，恢复后接着批，草稿（答案、总评）都还在。方案和汇报各一遍。
 */
import { createSpace, fixture, web, type PageRef } from './support/api';
import { expect, openReview, press, test, type Page } from './support/test';

const uniq = (testInfo: { project: { name: string }; testId: string }) => `${testInfo.project.name} ${testInfo.testId.slice(0, 6)}`;

function planMd(slug: string): string {
  return `---\ntitle: 归档检查 ${slug}\nsummary: 归档后只读，恢复后接着批。\nslug: ${slug}\n---\n\n## 背景\n一段正文。\n\n## 需要你决定\n\`\`\`decision\nid: pick\nquestion: 选哪个？\ntype: single\noptions: [甲, 乙]\nrecommended: 甲\n\`\`\`\n`;
}

/** 在提交栏写总评，等草稿存到服务端。 */
async function writeComment(page: Page, touch: boolean, text: string) {
  const saved = page.waitForResponse((r) => r.url().includes('/review/draft') && r.request().method() === 'PUT' && r.ok(), { timeout: 10_000 });
  const input = page.locator('.dock input.comment');
  if (!(await input.isVisible())) await press(touch, page.locator('.dock .comment-toggle'));
  await input.fill(text);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await saved;
}

/** 归档（像在列表里点了归档），重新打开：只读，有「恢复」；点了恢复后可以接着批。 */
async function archiveAndRestore(page: Page, touch: boolean, p: PageRef, mainAction: string) {
  await web('POST', `/pages/${p.id}/archive`);
  await openReview(page, touch, p.id);
  await expect(page.locator('.r-banners')).toContainText('这个页面已归档');
  await expect(page.getByRole('button', { name: mainAction, exact: true })).toHaveCount(0);
  await expect(page.locator('.dock .submit-bar')).toContainText('页面已归档');
  await press(touch, page.locator('.dock .submit-bar').getByRole('button', { name: '恢复', exact: true }));
  await expect(page.getByRole('button', { name: new RegExp(`^${mainAction}`) }).first()).toBeVisible();
  await expect(page.locator('.r-banners')).not.toContainText('这个页面已归档');
}

test('已归档的待批阅方案：只读、有「恢复」，恢复后答案和总评都还在', async ({ page, touch }, testInfo) => {
  const space = await createSpace(`归档方案 ${uniq(testInfo)}`);
  const p = await space.publish(planMd('archived-plan'));
  await openReview(page, touch, p.id);
  await press(touch, page.locator('.dec .opt', { hasText: '乙' }).first());
  await writeComment(page, touch, '先归档，回头再看');

  await archiveAndRestore(page, touch, p, '同意并提交');
  await expect(page.locator('.dec .opt', { hasText: '乙' }).first().locator('input')).toBeChecked();
  const input = page.locator('.dock input.comment');
  if (!(await input.isVisible())) await press(touch, page.locator('.dock .comment-toggle'));
  await expect(input).toHaveValue('先归档，回头再看');
});

test('已归档的待阅汇报：只读、有「恢复」，恢复后总评还在，按钮还是「已阅，提交总评」', async ({ page, touch }, testInfo) => {
  const space = await createSpace(`归档汇报 ${uniq(testInfo)}`);
  const p = await space.publish(fixture('report.md', { slug: 'archived-report' }));
  await openReview(page, touch, p.id);
  await writeComment(page, touch, '看过了');

  await archiveAndRestore(page, touch, p, '已阅');
  await expect(page.locator('.dock .submit-bar .btn.primary')).toHaveAccessibleName('已阅，提交总评');
});
