/**
 * 题目换了、id 没变：Agent 的题号习惯从 q1 往下排、推荐项一律叫 rec，发新版本时换了题目也不换 id。
 * 上一版的答案不能悄悄预填成「已答、选了推荐」；只改了推荐理由、补充说明的题照常沿用。
 */
import { expect, openReview, press, test, type Page } from './support/test';

/** 两道单选题，选项都写成 rec / alt。第 2 版：q1 换成另一件事（题干、选项文字都变了），q2 只改了推荐理由和补充说明。 */
function md(slug: string, v: 1 | 2): string {
  const q1 =
    v === 1
      ? `question: 备份存到哪里？
options:
  - { id: rec, label: 对象存储 }
  - { id: alt, label: 本机磁盘 }`
      : `question: 日志保留多久？
options:
  - { id: rec, label: 30 天 }
  - { id: alt, label: 7 天 }`;
  const q2Detail = v === 1 ? '' : ', detail: 每月多花 2 元';
  return `---
title: 换了题目 ${slug}
summary: 第 ${v} 版。
slug: ${slug}
---

## 背景
这一段说明现在的备份状况。

## 需要你决定
\`\`\`decision
id: q1
${q1}
type: single
recommended: rec
\`\`\`

\`\`\`decision
id: q2
question: 旧数据怎么处理？
type: single
options:
  - { id: rec, label: 保留${q2Detail} }
  - { id: alt, label: 删除 }
recommended: rec
reason: ${v === 1 ? '以防万一。' : '保留的成本很低，出事时还能找回来。'}
\`\`\`
`;
}

const overviewText = async (page: Page) => (await page.locator('.overview').innerText()).replace(/\s+/g, ' ');

test('题目换了、id 没变：不预填上一版的答案并说明；只改了推荐理由的题照常沿用', async ({ page, touch, space }) => {
  const slug = 'carry-changed';
  const v1 = await space.publish(md(slug, 1));

  // 第 1 版：两题都选推荐（rec），同意并提交
  await openReview(page, touch, v1.id);
  await press(touch, page.locator('#dec-q1 .opt', { hasText: '对象存储' }));
  await press(touch, page.locator('#dec-q2 .opt', { hasText: '保留' }));
  await press(touch, page.getByRole('button', { name: '同意并提交', exact: true }));
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await dialog.getByRole('button', { name: '确认提交' }).click();
  await expect(page.locator('.banner', { hasText: '提交了批阅' }).first()).toBeVisible();

  // Agent 发第 2 版：q1 换了题干和选项，id 还是 q1、rec
  await space.update(slug, md(slug, 2));
  await openReview(page, touch, v1.id);
  await expect(page.locator('select.ver')).toHaveValue('2');

  const q1 = page.locator('#dec-q1');
  await expect(q1.locator('.changed-tip')).toHaveText('这道题和第 1 版不同，上一版选的是「对象存储」');
  await expect(q1.locator('input:checked'), 'q1 不预填').toHaveCount(0);
  await expect(q1).not.toContainText('沿用第');
  const q1Row = page.locator('.overview .todo', { hasText: '日志保留多久' });
  await expect(q1Row).toContainText('题目和第 1 版不同，上一版选的是「对象存储」');
  await expect(q1Row, '概要卡里按没答显示').not.toContainText('你选');

  // q2 只改了推荐理由和补充说明：照常沿用
  const q2 = page.locator('#dec-q2');
  await expect(q2.locator('.opt', { hasText: '保留' }).locator('input')).toBeChecked();
  await expect(q2).toContainText('沿用第 1 版');
  await expect(q2).toContainText('保留的成本很低');
  await expect(q2.locator('.changed-tip')).toHaveCount(0);
  const ov = await overviewText(page);
  expect(ov).toContain('必答 1/2');
  expect(ov).toContain('你选：保留');
  expect(ov).not.toContain('推荐已改为');

  // 这一版亲手答了 q1：说明消失；刷新后答案还在（存进了服务端草稿，没有沿用标记，不会再被去掉）
  const saved = page.waitForResponse((r) => r.url().includes('/review/draft') && r.request().method() === 'PUT' && r.ok());
  await press(touch, q1.locator('.opt', { hasText: '30 天' }));
  await saved;
  await expect(q1.locator('.changed-tip')).toHaveCount(0);
  await expect(page.locator('.overview')).toContainText('必答 2/2');
  await openReview(page, touch, v1.id);
  await expect(q1.locator('.opt', { hasText: '30 天' }).locator('input')).toBeChecked();
  await expect(q1.locator('.changed-tip')).toHaveCount(0);
  await expect(q2).toContainText('沿用第 1 版');
});
