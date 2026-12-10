/**
 * 批阅页的布局：悬浮元素挡住多少、内容能不能露出来、控件点不点得到、有没有横向溢出、弹窗出不出屏。
 * 「悬浮元素」不按类名点名：position 为 fixed 或 sticky、画在屏幕上的都算（见 support/in-page.ts）。
 */
import { fixture, submitReview, type PageRef, type SpaceRef } from './support/api';
import { MAX_COVER } from './support/limits';
import { animationsDone, expect, expectVisible, note, openReview, press, test } from './support/test';

/**
 * 后三项检查在两种页面上各跑一遍：长页面（e2e/fixtures/long.md），以及同样的正文里夹着三道细项的页面（minor.md）：
 * 细项默认收成一行「细项：题干，按推荐：…」，概要卡下面多一行「另有 N 项细节」。
 */
const VARIANTS: { name: string; minN: number; open: (longPage: () => Promise<PageRef>, space: SpaceRef) => Promise<PageRef> }[] = [
  { name: '', minN: 40, open: (longPage) => longPage() },
  { name: '（带细项）', minN: 30, open: (_longPage, space) => space.publish(fixture('minor.md', { slug: 'e2e-minor-layout' })) },
];

test('悬浮元素合计挡住的高度不超过门槛（可作答、只读）', async ({ page, touch, size, longPage }, testInfo) => {
  const limit = MAX_COVER[size]!;
  const p = await longPage();
  await openReview(page, touch, p.id);
  // 滚到第一道题：题目在屏幕 35% 处
  await page.evaluate(() => {
    const el = document.querySelector('.doc .dec')!;
    window.scrollTo({ top: scrollY + el.getBoundingClientRect().top - innerHeight * 0.35, behavior: 'instant' });
  });
  await page.evaluate(() => window.__ab.frame());
  const cover = await page.evaluate(() => window.__ab.cover());
  note(testInfo, '遮挡（可作答）', `${cover.px}px（${(cover.ratio * 100).toFixed(1)}%）：${cover.items.join('；')}`);
  expect(cover.ratio, `可作答时挡住 ${cover.px}px：${cover.items.join('；')}`).toBeLessThanOrEqual(limit);

  const ro = await longPage();
  await submitReview(ro, 'revise', '只读状态检查');
  await openReview(page, touch, ro.id);
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight * 0.4, behavior: 'instant' }));
  await page.evaluate(() => window.__ab.frame());
  const roCover = await page.evaluate(() => window.__ab.cover());
  note(testInfo, '遮挡（只读）', `${roCover.px}px（${(roCover.ratio * 100).toFixed(1)}%）：${roCover.items.join('；')}`);
  expect(roCover.ratio, `只读时挡住 ${roCover.px}px：${roCover.items.join('；')}`).toBeLessThanOrEqual(limit);
});

for (const v of VARIANTS) {
  test(`每段正文、每道题的题干和选项都能滑到悬浮元素之外完整露出${v.name}`, async ({ page, touch, longPage, space }) => {
    const p = await v.open(longPage, space);
    await openReview(page, touch, p.id);
    const rev = await page.evaluate(async () => {
      const doc = document.querySelector('.doc-body')!;
      const list: [Element, string][] = [];
      for (const el of doc.querySelectorAll('[data-block] :is(p, li, h2, h3, tr, .alert, blockquote)')) if (!el.closest('.dec')) list.push([el, '正文']);
      for (const el of doc.querySelectorAll('[data-block]:is(h2, h3, p)')) list.push([el, '正文']);
      for (const el of doc.querySelectorAll('.dec .dec-q')) list.push([el, '题干']);
      for (const el of doc.querySelectorAll('.dec .opt')) list.push([el, '选项']);
      for (const el of doc.querySelectorAll('.dec .reason, .dec textarea, .dec .dec-foot')) list.push([el, '题目其他']);
      for (const el of doc.querySelectorAll('.dec-mini')) list.push([el, '收起的细项']);
      for (const el of document.querySelectorAll('.overview .todo, .overview .ov-summary, .overview .rec-line, .overview .ov-minor-toggle')) list.push([el, '概要卡']);
      const seen = new Set<Element>();
      const fails: string[] = [];
      for (const [el, kind] of list) {
        if (seen.has(el)) continue;
        seen.add(el);
        const r = await window.__ab.reveal(el);
        if (!r.ok) fails.push(`${kind}「${((el as HTMLElement).innerText || '').trim().slice(0, 14)}」被${r.over?.join('、') || '视口'}挡住（高 ${r.h}）`);
      }
      return { n: seen.size, fails };
    });
    expect(rev.n, '检查的内容条数').toBeGreaterThan(v.minN);
    expect(rev.fails, `${rev.n} 项里露不全的`).toEqual([]);
  });

  test(`每个可点的控件，滑到提交栏上方时中心点没被悬浮元素盖住；悬浮元素里的控件也没被别的悬浮元素盖住${v.name}`, async ({ page, touch, longPage, space }) => {
    const p = await v.open(longPage, space);
    await openReview(page, touch, p.id);
    const res = await page.evaluate(async () => {
      const ab = window.__ab;
      const sel = 'button, a[href], input:not([type=hidden]), textarea, select, [role=button], [tabindex]:not([tabindex="-1"])';
      const label = (el: Element) => `${el.tagName.toLowerCase()}「${((el as HTMLElement).innerText || (el as HTMLInputElement).value || el.getAttribute('aria-label') || '').trim().slice(0, 12)}」`;
      const inFloating = (el: Element) => {
        for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
          const pos = getComputedStyle(p).position;
          if (pos === 'fixed' || pos === 'sticky') return true;
        }
        return false;
      };
      // 单选、多选框本身是隐藏的，点的是外面的 label
      const target = (el: Element) => (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox') ? (el.closest('label') ?? el) : el);
      const fails: string[] = [];
      let n = 0;
      // 1. 正文里的控件：滑到底边刚好贴着提交栏上沿，中心点要点得到它自己
      window.scrollTo({ top: 0, behavior: 'instant' });
      await ab.frame();
      const docCtrls = [...document.querySelectorAll(`.review-main ${sel.split(', ').join(', .review-main ')}`)].filter((el) => !inFloating(el) && !el.closest('.dock'));
      for (const raw of docCtrls) {
        const el = target(raw);
        if (!ab.visible(el)) continue;
        const r0 = ab.rect(el);
        if (r0.width < 4 || r0.height < 4) continue;
        window.scrollTo({ top: scrollY + r0.bottom - (ab.bandBottom(r0) - 4), behavior: 'instant' });
        await ab.frame();
        n++;
        const h = ab.hits(el);
        if (!h.ok) fails.push(`正文 ${label(el)} 被 ${h.at} 盖住`);
      }
      // 2. 悬浮元素（顶栏、提交栏）里的控件：页面停在中间，中心点要点得到它自己
      window.scrollTo({ top: Math.round((document.documentElement.scrollHeight - innerHeight) * 0.4), behavior: 'instant' });
      await ab.frame();
      const fixedCtrls = [...document.querySelectorAll(sel)].filter((el) => inFloating(el) && ab.visible(el) && !el.closest('.r-side'));
      for (const el of fixedCtrls) {
        const r = ab.rect(el);
        if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.top >= innerHeight) continue;
        n++;
        const h = ab.hits(el);
        if (!h.ok) fails.push(`悬浮元素里的 ${label(el)} 被 ${h.at} 盖住`);
      }
      return { n, fails };
    });
    expect(res.n, '检查的控件数').toBeGreaterThan(20);
    expect(res.fails, `${res.n} 个控件里被盖住的`).toEqual([]);
  });

  /**
   * PR #2 那一类：手机宽度上确认弹窗超出屏幕。这一项只用按钮名字和 role 找元素，不依赖提交栏的类名，
   * PR #4 改版之前的界面也能跑（用来确认它在 PR #2 之前的构建上会变红）。
   */
  test(`没有横向溢出；确认提交的弹窗整个在视口内${v.name}`, async ({ page, touch, longPage, space }) => {
    const overflow = () => page.evaluate(() => Math.round(document.documentElement.scrollWidth - innerWidth));
    await page.goto('/');
    await expect(page.locator('.topbar')).toBeVisible();
    expect(await overflow(), '首页横向溢出（px）').toBeLessThanOrEqual(0);

    const p = await v.open(longPage, space);
    await page.goto(`/p/${p.id}`);
    const approve = page.getByRole('button', { name: '同意并提交', exact: true });
    await approve.waitFor();
    await expectVisible(page);
    if (touch) await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));
    expect(await overflow(), '批阅页横向溢出（px）').toBeLessThanOrEqual(0);

    // 三种结论的确认弹窗：弹窗和里面的每个按钮都完整在视口里。先按推荐答完必答题、写上总评（否决要求写总评）
    await press(touch, page.getByRole('button', { name: /全部按推荐/ }));
    const comment = page.getByPlaceholder(/^总评/);
    if (!(await comment.isVisible())) await press(touch, page.getByRole('button', { name: /^总评/ }));
    await comment.fill('检查确认弹窗：这一段总评写得长一些，弹窗里的回顾会折成好几行');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (const name of ['否决', '要求修改', '同意并提交']) {
      await press(touch, page.getByRole('button', { name, exact: true }));
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      // 弹窗有淡入、上移的动画，播完再量（机器忙时 300ms 不一定够）
      await animationsDone(page, '[role=dialog]');
      await animationsDone(page, 'body');
      const box = await page.evaluate(() => {
        const d = document.querySelector('[role=dialog]')!;
        const out = (el: Element) => {
          const r = el.getBoundingClientRect();
          return r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5 ? `${(el as HTMLElement).innerText?.trim().slice(0, 10) || el.tagName}（${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)}）` : null;
        };
        return { dialog: out(d), buttons: [...d.querySelectorAll('button')].map(out).filter(Boolean), overflow: Math.round(document.documentElement.scrollWidth - innerWidth) };
      });
      expect(box, `「${name}」的确认弹窗`).toEqual({ dialog: null, buttons: [], overflow: 0 });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
  });
}
