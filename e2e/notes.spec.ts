/**
 * Agent 的回复和进展（不发新版本写给机主的话）：批阅页上的卡片和批注下面的回复、列表和空间卡片上的记号、
 * 打开页面后标为已看（回到列表记号消失）、汇报页面、带卡片时悬浮元素不挡内容（照 review-layout 的判定）。
 */
import { annotateBlock, BASE_URL, createSpace, fixture, submitReview, type PageRef, type SpaceRef } from './support/api';
import { MAX_COVER } from './support/limits';
import { expect, note, openReview, press, test, type Page } from './support/test';

// 用自己的账号：管理员账号下有并行的其他测试建的空间，「批完了」里列出的别的空间会一直变，页面跟着动
test.use({ ownAccount: true });

const uniq = (testInfo: { project: { name: string }; testId: string }) => `${testInfo.project.name} ${testInfo.testId.slice(0, 6)}`;

/** Agent 用 API 写一条回复或进展（POST /api/v1/pages/{ref}/notes）。 */
async function writeNote(space: SpaceRef, ref: string, body: Record<string, unknown>): Promise<{ id: string; created_at: string }> {
  const res = await fetch(`${BASE_URL}/api/v1/pages/${encodeURIComponent(ref)}/notes`, {
    method: 'POST',
    headers: { authorization: `Bearer ${space.key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status !== 201) throw new Error(`写回复失败：${res.status} ${text}`);
  // 下一条的时间一定更晚：列表上「最新一条的开头」按时间取
  await new Promise((r) => setTimeout(r, 15));
  return (JSON.parse(text) as { note: { id: string; created_at: string } }).note;
}

/** Agent 取走批阅结果。 */
async function collect(space: SpaceRef, slug: string): Promise<void> {
  const res = await fetch(`${BASE_URL}/api/v1/pages/${encodeURIComponent(slug)}/review`, { headers: { authorization: `Bearer ${space.key}` } });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { status: string }).status).toBe('collected');
}

/** 正文里第一段（不是标题、不是题目）的块 id：用来写整段批注。 */
async function firstParagraph(page: Page, p: PageRef): Promise<string> {
  await page.goto(`/p/${p.id}`);
  await page.locator('.doc-body [data-block]').first().waitFor();
  const id = await page.evaluate(
    () => [...document.querySelectorAll('.doc-body [data-block]')].find((e) => !/^H\d$/.test(e.tagName) && !e.querySelector('.dec') && (e.textContent ?? '').trim())?.getAttribute('data-block') ?? null,
  );
  expect(id).not.toBeNull();
  return id!;
}

const seenPosted = (page: Page) =>
  page.waitForResponse((r) => r.url().includes('/notes/seen') && r.request().method() === 'POST', { timeout: 15_000 });

const COMMENT = '备份要放异地，保留期改成 14 天。\n恢复演练每月做一次。';
const ANNO = '这一段的数字是从哪来的？';
const PROGRESS = '已按你的选择执行，PR #123 已合并：https://github.com/example/infra/pull/123 ，今晚 03:00 第一次跑。';

test('已被取走的方案：进展、回复总评、回复批注在列表和空间卡片上有记号；打开页面看到卡片和批注下面的回复，回到列表记号消失', async ({ page, touch, account }, testInfo) => {
  const name = `回复和进展 ${uniq(testInfo)}`;
  const space = await createSpace(name, account);
  const title = '回复和进展：备份方案';
  const p = await space.publish(fixture('long.md', { slug: 'notes-plan', title }));
  const block = await firstParagraph(page, p);
  const { annotation } = (await annotateBlock(p, block, ANNO, account)) as { annotation: { id: string } };
  await submitReview(p, 'revise', COMMENT, account);
  await collect(space, 'notes-plan');

  await writeNote(space, 'notes-plan', { reply_to: 'comment', text: '收到：已经改成异地备份，保留 14 天；演练排在每月第一个周日。' });
  await writeNote(space, 'notes-plan', { reply_to: annotation.id, text: '来自上周三台机器的磁盘用量统计，原始数据在附件里。' });
  await writeNote(space, 'notes-plan', { text: PROGRESS, links: [{ label: 'PR #123', url: 'https://github.com/example/infra/pull/123' }] });

  // 列表「已被取走」和「全部」：那一行有 ✦ 记号和最新一条的开头
  for (const status of ['?status=collected', '']) {
    await page.goto(`/s/${space.id}${status}`);
    const hint = page.locator('.list .row', { hasText: title }).locator('.notes-hint');
    await expect(hint, `列表${status || '（全部）'}的记号`).toBeVisible();
    await expect(hint.locator('.nh-label')).toHaveText('3 条 Agent 新回复');
    await expect(hint.locator('.nh-text')).toContainText('已按你的选择执行，PR #123 已合并');
  }
  // 空间卡片
  await page.goto('/');
  await expect(page.locator('.space-card', { hasText: name }).locator('.sc-notes')).toHaveText('1 份有 Agent 新回复');

  // 打开页面：卡片在提交栏之外，没看过的标「新」；回复总评引用了原文；文字里的地址是链接、旁边标域名
  const seen = seenPosted(page);
  await openReview(page, touch, p.id);
  const card = page.locator('.review-main .agent-notes');
  await expect(card).toBeVisible();
  await expect(page.locator('.dock .agent-notes, .dock .an-item')).toHaveCount(0);
  await expect(card.locator('.an-item')).toHaveCount(2);
  await expect(card.locator('.an-item.is-new')).toHaveCount(2);
  const progress = card.locator('.an-item').first();
  await expect(progress.locator('.an-kind')).toHaveText('进展');
  await expect(progress.locator('a.note-url')).toHaveAttribute('href', 'https://github.com/example/infra/pull/123');
  await expect(progress.locator('a.note-url')).toHaveAttribute('target', '_blank');
  await expect(progress.locator('.an-text .link-domain')).toHaveText('（github.com）');
  await expect(progress.locator('.note-links .note-link')).toContainText('PR #123');
  const reply = card.locator('.an-item').nth(1);
  await expect(reply.locator('.an-kind')).toHaveText('回复你的总评');
  await expect(reply.locator('.an-q-label')).toHaveText('你在第 1 版的总评');
  expect(await reply.locator('.an-quote .an-own').innerText()).toBe(COMMENT);
  await expect(reply.locator('.an-text')).toHaveText('收到：已经改成异地备份，保留 14 天；演练排在每月第一个周日。');
  // 卡片在正文之前
  const [cardBox, docBox] = [await card.boundingBox(), await page.locator('article.doc').boundingBox()];
  expect(cardBox!.y + cardBox!.height).toBeLessThanOrEqual(docBox!.y);

  // 标为已看：显示出来的最新一条及之前的都标了；这次打开期间「新」还留着
  const res = await seen;
  expect(res.status()).toBe(200);
  expect(((await res.json()) as { unseen: number }).unseen).toBe(0);
  await expect(card.locator('.an-item.is-new')).toHaveCount(2);

  // 批注回复挂在那条批注下面：从卡片底部的「查看」打开批注栏（窄屏是底部面板）
  const pointer = card.locator('.an-pointer');
  await expect(pointer).toContainText('批注栏里还有 Agent 的 1 条回复');
  await press(touch, pointer.getByRole('button', { name: '查看' }));
  if (await page.evaluate(() => matchMedia('(max-width: 999px)').matches)) await expect(page.locator('.r-side .sheet-close')).toBeVisible();
  const item = page.locator('.r-side .anno-item', { hasText: ANNO });
  await expect(item.locator('.reply')).toContainText('来自上周三台机器的磁盘用量统计');
  await expect(item.locator('.reply')).toBeVisible();
  await expect(item.locator('.reply .an-new')).toHaveText('新');

  // 回到列表：记号消失；空间卡片上也没有了
  await page.goto(`/s/${space.id}?status=collected`);
  await expect(page.locator('.list .row', { hasText: title })).toBeVisible();
  await expect(page.locator('.list .row', { hasText: title }).locator('.notes-hint')).toHaveCount(0);
  await page.goto('/');
  await expect(page.locator('.space-card', { hasText: name })).toBeVisible();
  await expect(page.locator('.space-card', { hasText: name }).locator('.sc-notes')).toHaveCount(0);
});

test('汇报：已阅、被取走后 Agent 回复总评、写进展，页面上同样显示，在汇报概要卡之前', async ({ page, touch, account }, testInfo) => {
  const space = await createSpace(`回复和进展汇报 ${uniq(testInfo)}`, account);
  const report = await space.publish(fixture('report.md', { slug: 'notes-report' }));
  await submitReview(report, 'approve', '看过了。异地备份什么时候做？', account);
  await collect(space, 'notes-report');
  await writeNote(space, 'notes-report', { reply_to: 'comment', text: '排在下周三，NAS 的网络修好后开始。' });
  await writeNote(space, 'notes-report', { text: '异地备份已经开始跑了，第一份快照 3.1 GB。' });

  await openReview(page, touch, report.id);
  const card = page.locator('.review-main .agent-notes');
  await expect(card).toBeVisible();
  await expect(page.locator('.report-ov')).toBeVisible();
  const [cardBox, ovBox] = [await card.boundingBox(), await page.locator('.report-ov').boundingBox()];
  expect(cardBox!.y + cardBox!.height).toBeLessThanOrEqual(ovBox!.y);
  await expect(card.locator('.an-item.is-new')).toHaveCount(2);
  await expect(card.locator('.an-item').first().locator('.an-text')).toHaveText('异地备份已经开始跑了，第一份快照 3.1 GB。');
  const reply = card.locator('.an-item').nth(1);
  await expect(reply.locator('.an-q-label')).toHaveText('你在第 1 版的总评');
  await expect(reply.locator('.an-quote')).toContainText('异地备份什么时候做？');
});

test('带卡片时（可作答的新版本，front matter 回复了上一版的总评，另有一条长进展）：悬浮元素挡住的不超过门槛，卡片里每块内容、每个链接和按钮都能滑到悬浮元素之外，没有横向溢出', async ({ page, touch, size, account }, testInfo) => {
  const space = await createSpace(`回复和进展布局 ${uniq(testInfo)}`, account);
  const v1 = await space.publish(fixture('long.md', { slug: 'notes-layout' }));
  await submitReview(v1, 'revise', '保留期改成 14 天，理由写清楚。', account);
  const v2md = fixture('long.md', { slug: 'notes-layout' }).replace(/^slug: .*$/m, (l) => `${l}\nreplies:\n  - { comment: 1, reply: "已改成 14 天，理由写在「方案」里。" }`);
  const v2 = await space.update('notes-layout', v2md);
  expect(v2.version).toBe(2);
  const longUrl = `https://ci.example.com/runs/${'0123456789abcdef'.repeat(8)}`;
  await writeNote(space, 'notes-layout', {
    text: `迁移进行中：\n1. 测试库上跑完了 VACUUM INTO，用时 41 秒\n2. 日志在 ${longUrl}\n3. 正式库今晚 03:00 跑`,
    links: ['https://github.com/example/infra/pull/123', { label: '监控看板', url: 'https://grafana.example.com/d/backup' }],
  });

  await openReview(page, touch, v2.id);
  const card = page.locator('.review-main .agent-notes');
  await expect(card.locator('.an-item')).toHaveCount(2);
  await expect(card.locator('.an-item', { hasText: '你在第 1 版的总评' }).locator('.an-text')).toHaveText('已改成 14 天，理由写在「方案」里。');
  await expect(page.locator('.dock .submit-bar .btn.primary')).toBeVisible();

  // 卡片停在屏幕 35% 处时，悬浮元素合计挡住的高度不超过门槛
  await page.evaluate(() => {
    const el = document.querySelector('.agent-notes')!;
    window.scrollTo({ top: scrollY + el.getBoundingClientRect().top - innerHeight * 0.35, behavior: 'instant' });
  });
  await page.evaluate(() => window.__ab.frame());
  const cover = await page.evaluate(() => window.__ab.cover());
  note(testInfo, '遮挡（卡片）', `${cover.px}px（${(cover.ratio * 100).toFixed(1)}%）：${cover.items.join('；')}`);
  expect(cover.ratio, `挡住 ${cover.px}px：${cover.items.join('；')}`).toBeLessThanOrEqual(MAX_COVER[size]!);

  const res = await page.evaluate(async () => {
    const ab = window.__ab;
    const fails: string[] = [];
    const label = (el: Element) => `${el.className}「${((el as HTMLElement).innerText || '').trim().slice(0, 12)}」`;
    // 每块内容都能完整露出
    const blocks = [...document.querySelectorAll('.agent-notes :is(.an-head, .an-meta, .an-quote, .an-text, .note-links, .an-foot)')];
    for (const el of blocks) {
      const r = await ab.reveal(el);
      if (!r.ok) fails.push(`${label(el)} 被${r.over?.join('、') || '视口'}挡住（高 ${r.h}）`);
    }
    // 每个链接和按钮：滑到底边刚好贴着提交栏上沿，第一行的中心点点得到它自己
    const ctrls = [...document.querySelectorAll('.agent-notes :is(a[href], button)')];
    for (const el of ctrls) {
      const first = el.getClientRects()[0]!;
      window.scrollTo({ top: scrollY + first.bottom - (ab.bandBottom() - 4), behavior: 'instant' });
      await ab.frame();
      const r = el.getClientRects()[0]!;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !(el.contains(hit) || hit.contains(el))) fails.push(`${label(el)} 被 ${hit ? hit.className || hit.tagName : '（视口外）'} 盖住`);
    }
    return { n: blocks.length + ctrls.length, fails, overflow: Math.round(document.documentElement.scrollWidth - innerWidth) };
  });
  expect(res.n, '检查的内容和控件数').toBeGreaterThanOrEqual(10);
  expect(res.fails).toEqual([]);
  expect(res.overflow, '横向溢出（px）').toBeLessThanOrEqual(0);
});
