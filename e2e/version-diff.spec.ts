/**
 * 新版本标出和上一版相比改了什么：概要卡最上面的「这一版改了什么」（Agent 写的 changes + 自动总括），
 * 改过、新加的章节在正文标题旁和右侧目录里有记号（手机、平板竖屏没有右侧目录，看标题旁的），题目卡片上标新增、推荐变了。
 * 四个例子：改章节、加题、推荐变了、什么都没变。每个都看记号露在外面、没被顶栏和提交栏挡住、没有横向溢出。
 */
import { expect, openReview, press, test, waitLanded, type Page } from './support/test';

const FILLER = Array.from({ length: 6 }, (_, i) => `第 ${i + 1} 段补充说明：备份脚本每天跑一次，日志写进本机，失败时重试三次，连续三天失败再提醒你。`).join('\n\n');

interface Opts {
  plan?: string;
  recommended?: string;
  extraDecision?: boolean;
  changes?: string;
  /** 只差空白：段落末尾多两个空格、标题后面多一个空行。 */
  whitespace?: boolean;
}

function md(slug: string, o: Opts = {}): string {
  const extra = o.extraDecision
    ? `
\`\`\`decision
id: q3
question: 恢复演练多久做一次？
type: single
options: [每月, 每季度]
recommended: 每季度
\`\`\`
`
    : '';
  return `---
title: 版本对比 ${slug}
summary: 给博客和记账两个服务加每日备份，需要你定存储位置和保留时长。
slug: ${slug}
${o.changes ? `changes: ${o.changes}\n` : ''}---

## 背景
两个服务的数据都在服务器本地的 SQLite 文件里，目前没有任何备份。${o.whitespace ? '  ' : ''}

${FILLER}

## 方案${o.whitespace ? '\n' : ''}
${o.plan ?? '每天 03:00 用 VACUUM INTO 生成快照，加密后传到对象存储。'}

${FILLER}

## 需要你决定
\`\`\`decision
id: q1
question: 备份存到哪里？
type: single
options:
  - { id: s3, label: 对象存储 }
  - { id: nas, label: 家里的 NAS }
recommended: ${o.recommended ?? 's3'}
\`\`\`

\`\`\`decision
id: q2
question: 备份保留多久？
type: single
options: [7 天, 30 天]
recommended: 30 天
\`\`\`
${extra}
## 风险
凭据泄露后，别人能读到加密的备份文件，但没有私钥无法解密。

${FILLER}

## 下一步
你确认后，我会写定时任务和上传脚本。

${FILLER}
`;
}

/** 发第 1 版和第 2 版，打开第 2 版。 */
async function twoVersions(page: Page, touch: boolean, space: { publish(m: string): Promise<{ id: string }>; update(s: string, m: string): Promise<unknown> }, slug: string, v2: Opts) {
  const p = await space.publish(md(slug));
  await space.update(slug, md(slug, v2));
  await openReview(page, touch, p.id);
  await expect(page.locator('select.ver')).toHaveValue('2');
}

/** 右侧目录在页面上（宽屏）；窄屏收进「批注与目录」面板，平时看不到。 */
const sideToc = (page: Page) => page.evaluate(() => !window.matchMedia('(max-width: 999px)').matches);

/** 元素整个露在顶栏和提交栏之间（先滚过去）。 */
async function revealed(page: Page, selector: string): Promise<{ ok: boolean; over?: string[] }> {
  return page.evaluate((sel) => window.__ab.reveal(document.querySelector(sel)!), selector);
}

/** 没有横向溢出，记号在正文这一列里。 */
async function layoutOk(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > innerWidth + 1) out.push(`横向溢出 ${doc.scrollWidth} > ${innerWidth}`);
    const body = document.querySelector('.doc-body')!.getBoundingClientRect();
    for (const m of document.querySelectorAll('.sec-mark')) {
      const r = m.getBoundingClientRect();
      if (r.left < body.left - 1 || r.right > body.right + 1) out.push(`记号「${m.textContent}」超出正文 ${Math.round(r.left)}–${Math.round(r.right)}，正文 ${Math.round(body.left)}–${Math.round(body.right)}`);
    }
    const note = document.querySelector('.vd-note');
    const ov = document.querySelector('.overview')!.getBoundingClientRect();
    if (note) {
      const r = note.getBoundingClientRect();
      if (r.left < ov.left || r.right > ov.right + 1) out.push('「这一版改了什么」超出概要卡');
    }
    return out;
  });
}

test('改章节：总括写出改了哪一节，点章节名跳到标题；标题和目录旁有「改过」', async ({ page, touch, space }) => {
  const slug = 'vd-section';
  await twoVersions(page, touch, space, slug, { plan: '每天 04:00 用 VACUUM INTO 生成快照，加密后传到 NAS。', changes: '按你的意见改到凌晨 4 点、换成 NAS' });

  // 页首：Agent 写的 changes 在前，自动总括跟在后面；不用滚动就看得到
  const note = page.locator('.overview .vd-note');
  await expect(note.locator('.vd-changes')).toHaveText('按你的意见改到凌晨 4 点、换成 NAS');
  await expect(note.locator('.vd-auto')).toHaveText('和第 1 版比：改了「方案」一节');
  expect(await page.evaluate(() => window.__ab.unobscured(document.querySelector('.vd-note .vd-changes')!)), '页首的 changes 露在外面').toBe(true);

  // 只有「方案」有记号
  const heading = page.locator('.doc h2', { hasText: '方案' });
  await expect(heading.locator('.sec-mark')).toHaveText('改过');
  await expect(page.locator('.doc .sec-mark')).toHaveCount(1);
  await expect(page.locator('.toc .toc-mark')).toHaveCount(1);
  await expect(page.locator('.toc a.has-mark')).toHaveText(/方案\s*改过/);
  if (await sideToc(page)) await expect(page.locator('.toc a.has-mark .toc-mark')).toBeVisible();

  // 点总括里的章节名：标题落在顶栏和提交栏之间，记号也露在外面
  await press(touch, note.locator('.vd-sec', { hasText: '「方案」' }));
  const landed = await waitLanded(page, () =>
    page.evaluate(() => {
      const h = [...document.querySelectorAll('.doc h2')].find((e) => e.textContent?.startsWith('方案'))!;
      return { ok: window.__ab.clear(h) && window.__ab.unobscured(h.querySelector('.sec-mark')!), top: Math.round(h.getBoundingClientRect().top) };
    }),
  );
  expect(landed.ok, `标题落点 ${landed.top}`).toBe(true);
  expect(await layoutOk(page)).toEqual([]);
});

test('加题：题目卡片标「新增」，总括写「新增第 3 题」，章节不算改过', async ({ page, touch, space }) => {
  await twoVersions(page, touch, space, 'vd-add', { extraDecision: true });
  await expect(page.locator('.overview .vd-auto')).toHaveText('和第 1 版比：新增第 3 题');
  await expect(page.locator('.vd-changes')).toHaveCount(0);
  await expect(page.locator('.sec-mark')).toHaveCount(0);
  await expect(page.locator('.toc-mark')).toHaveCount(0);
  const tag = page.locator('#dec-q3 .dec-tags .vd-tag');
  await expect(tag).toHaveText('新增');
  await expect(page.locator('.vd-tag')).toHaveCount(1);
  expect(await revealed(page, '#dec-q3 .dec-tags .vd-tag')).toMatchObject({ ok: true });
  expect(await layoutOk(page)).toEqual([]);
});

test('推荐变了：题目卡片标「推荐变了」，总括写「第 1 题的推荐变了」', async ({ page, touch, space }) => {
  await twoVersions(page, touch, space, 'vd-rec', { recommended: 'nas', changes: '推荐改成 NAS：你说对象存储每月的费用不想出' });
  await expect(page.locator('.overview .vd-changes')).toHaveText('推荐改成 NAS：你说对象存储每月的费用不想出');
  await expect(page.locator('.overview .vd-auto')).toHaveText('和第 1 版比：第 1 题的推荐变了');
  await expect(page.locator('#dec-q1 .dec-tags .vd-tag')).toHaveText('推荐变了');
  await expect(page.locator('#dec-q1 .dec-tags .chip.rec')).toContainText('家里的 NAS');
  await expect(page.locator('#dec-q2 .vd-tag')).toHaveCount(0);
  await expect(page.locator('.sec-mark')).toHaveCount(0);
  expect(await revealed(page, '#dec-q1 .dec-tags .vd-tag')).toMatchObject({ ok: true });
  expect(await layoutOk(page)).toEqual([]);
});

test('什么都没变（只差空白）：总括写「和第 1 版比没有变化」，没有任何记号', async ({ page, touch, space }) => {
  await twoVersions(page, touch, space, 'vd-same', { whitespace: true });
  await expect(page.locator('.overview .vd-auto')).toHaveText('和第 1 版比没有变化');
  await expect(page.locator('.sec-mark, .toc-mark, .vd-tag')).toHaveCount(0);
  expect(await page.evaluate(() => window.__ab.unobscured(document.querySelector('.vd-note .vd-auto')!)), '页首的总括露在外面').toBe(true);
  expect(await layoutOk(page)).toEqual([]);
});
