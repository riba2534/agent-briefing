/**
 * 图块（```svg、```chart、```flow、```timeline 和内联 SVG 图片）：每个尺寸上都画出来了（SVG 的 <img> 加载成功），
 * 图不超出正文、页面没有横向溢出，图里的文字互不重叠、节点的字在框里；窄屏上链路图改成从上往下；
 * 悬停或点一下图表能看到数值（触屏上点图不会点选段落）；写错的块显示成普通代码块。
 * 手机和电脑宽度上各截一张图（test-results 里的 blocks-<尺寸>.png），给人看图确认画得对。
 */
import { fixture } from './support/api';
import { expect, openReview, test, type Page } from './support/test';

/** 等 .doc 里的图片都加载完（懒加载的先滚到眼前）。 */
async function loadImages(page: Page): Promise<void> {
  for (const img of await page.locator('.doc img').all()) {
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete), { message: '图片加载完' }).toBe(true);
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
}

test('四种图块都画出来了：SVG 图片加载成功、图不超出正文、文字不重叠、没有横向溢出；窄屏上链路图竖排', async ({ page, touch, size, space }, testInfo) => {
  const p = await space.publish(fixture('blocks.md', { slug: 'blocks-demo' }));
  await openReview(page, touch, p.id);
  await loadImages(page);

  const res = await page.evaluate(() => {
    const doc = document.querySelector('.doc-body')!.getBoundingClientRect();
    const out: string[] = [];
    const rect = (el: Element) => el.getBoundingClientRect();
    const inside = (r: DOMRect, outer: DOMRect, what: string, tol = 0.5) => {
      if (r.left < outer.left - tol || r.right > outer.right + tol) out.push(`${what} 超出：${Math.round(r.left)}–${Math.round(r.right)}，外框 ${Math.round(outer.left)}–${Math.round(outer.right)}`);
    };
    const overlap = (a: DOMRect, b: DOMRect, tol = 1) => a.left < b.right - tol && b.left < a.right - tol && a.top < b.bottom - tol && b.top < a.bottom - tol;

    // SVG：<img> 加载成功、有宽度；显示宽度不超过正文，也不超过它声明的宽度
    const imgs = [...document.querySelectorAll<HTMLImageElement>('.doc .svg-fig img')];
    for (const img of imgs) {
      if (!img.complete || img.naturalWidth <= 0) out.push(`SVG 图片没加载出来：${img.alt}`);
      inside(rect(img), doc, `SVG 图片「${img.alt}」`);
      if (rect(img).width > Number(img.getAttribute('width')) + 0.5) out.push(`SVG 图片「${img.alt}」比声明的宽度宽`);
    }
    // 图表、链路图：SVG 不超出正文；同一张图里的文字互不重叠（提示框之外）
    const svgs = [...document.querySelectorAll<SVGSVGElement>('.doc .viz-svg')];
    for (const [k, svg] of svgs.entries()) {
      inside(rect(svg), doc, `第 ${k + 1} 张图`);
      // 图里的字都在图的范围里（超出的部分会被裁掉）
      const frame = rect(svg);
      for (const t of svg.querySelectorAll('text')) {
        const r = rect(t);
        if (r.width && (r.left < frame.left - 0.5 || r.right > frame.right + 0.5 || r.top < frame.top - 0.5 || r.bottom > frame.bottom + 0.5)) out.push(`第 ${k + 1} 张图的字被裁掉：「${t.textContent}」（文字 ${Math.round(r.left - frame.left)},${Math.round(r.top - frame.top)} 到 ${Math.round(r.right - frame.left)},${Math.round(r.bottom - frame.top)}，图 ${Math.round(frame.width)}×${Math.round(frame.height)}）`);
      }
      const texts = [...svg.querySelectorAll('text')].filter((t) => !t.closest('.viz-tip') && t.textContent?.trim()).map((t) => ({ t: t.textContent!, r: rect(t) }));
      for (let i = 0; i < texts.length; i++) {
        for (let j = i + 1; j < texts.length; j++) {
          if (overlap(texts[i]!.r, texts[j]!.r)) out.push(`第 ${k + 1} 张图的文字重叠：「${texts[i]!.t}」和「${texts[j]!.t}」`);
        }
      }
    }
    // 链路图：每个节点的字都在框里
    for (const node of document.querySelectorAll('.doc .flow-node')) {
      const box = rect(node.querySelector('.flow-box')!);
      for (const t of node.querySelectorAll('text')) {
        const r = rect(t);
        if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5) out.push(`节点里的字出框：「${t.textContent}」`);
      }
    }
    // 图例、时间线也不超出正文
    for (const el of document.querySelectorAll('.doc .viz-legend, .doc .viz-pie, .doc .tl')) inside(rect(el), doc, el.className);
    const flow = document.querySelector<HTMLElement>('.doc .viz.flow');
    return {
      problems: out,
      counts: {
        svg: imgs.length,
        charts: document.querySelectorAll('.doc .viz.chart').length,
        bars: document.querySelectorAll('.doc .viz.chart .viz-bar').length,
        lines: document.querySelectorAll('.doc .viz.chart .viz-line').length,
        slices: document.querySelectorAll('.doc .viz.chart .viz-slice').length,
        nodes: document.querySelectorAll('.doc .flow-node').length,
        arrows: document.querySelectorAll('.doc .flow-arrow').length,
        items: document.querySelectorAll('.doc .tl-item').length,
      },
      flowDir: flow?.dataset.dir,
      canvas: Math.floor(flow?.querySelector('.viz-canvas')?.getBoundingClientRect().width ?? 0),
      overflow: Math.round(document.documentElement.scrollWidth - innerWidth),
    };
  });
  expect(res.counts).toEqual({ svg: 2, charts: 4, bars: 18, lines: 2, slices: 4, nodes: 4, arrows: 4, items: 5 });
  expect(res.problems).toEqual([]);
  expect(res.overflow, '横向溢出（px）').toBeLessThanOrEqual(0);
  // 这张链路图 4 层、一段标注：每个节点至少 100 像素宽，加上层间距离要 4 × 100 + 44 × 2 + 48 = 536 像素，放不下就竖排
  expect(res.flowDir, `链路图的方向（容器 ${res.canvas}px）`).toBe(res.canvas >= 536 ? 'right' : 'down');
  if (size === 'phone') expect(res.flowDir).toBe('down');
  if (size === 'desktop' || size === 'wide') expect(res.flowDir).toBe('right');

  // 给人看的截图：手机和电脑宽度各一张
  if (size === 'phone' || size === 'desktop') {
    // 顶栏、提交栏这些悬浮的东西先藏起来，不然会压在长截图上（只改这个标签页里元素的 style，不注入样式表）
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('body *')) {
        const pos = getComputedStyle(el).position;
        if (pos === 'fixed' || pos === 'sticky') el.style.visibility = 'hidden';
      }
    });
    await page.locator('.doc').screenshot({ path: testInfo.outputPath(`blocks-${size}.png`), animations: 'disabled' });
  }
});

test('图表：悬停（触屏上点一下）看到这一项的数值；触屏上点图不会点选这一段', async ({ page, touch, space }) => {
  const p = await space.publish(fixture('blocks.md', { slug: 'blocks-tip' }));
  await openReview(page, touch, p.id);
  const chart = page.locator('.doc .viz.chart').first();
  await chart.scrollIntoViewIfNeeded();
  const hit = chart.locator('.viz-hit');
  const box = (await hit.boundingBox())!;
  // 第 4 个类别（周四）的中间
  const x = box.x + (box.width * 3.5) / 7;
  const y = box.y + box.height / 2;
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.move(x, y);
  const tip = chart.locator('.viz-tip');
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('周四');
  await expect(tip).toContainText('450条');
  await expect(tip).toContainText('110条');
  // 提示框整个在图里
  const svg = (await chart.locator('.viz-svg').boundingBox())!;
  const t = (await tip.boundingBox())!;
  expect(t.x).toBeGreaterThanOrEqual(svg.x - 0.5);
  expect(t.x + t.width).toBeLessThanOrEqual(svg.x + svg.width + 0.5);
  if (touch) {
    // 点图看数值，不点选段落（底部不出「给这一段写批注」）
    await expect(page.locator('.blk-picked')).toHaveCount(0);
    // 点到图外面，提示框收起
    await page.touchscreen.tap(3, Math.round(page.viewportSize()!.height * 0.6));
    await expect(tip).toHaveCount(0);
  } else {
    await page.mouse.move(2, 2);
    await expect(tip).toHaveCount(0);
  }
});

test('写错的图块显示成普通代码块，原文都在；发布时给出警告', async ({ page, touch, space }) => {
  const md = [
    '---',
    'title: 写错的图块',
    'summary: 四种图块各写错一处。',
    'type: report',
    'slug: blocks-broken',
    '---',
    '',
    '## 做了什么',
    '```svg',
    '<svg viewBox="0 0 100 40"><text>A & B</text></svg>',
    '```',
    '',
    '```chart',
    'type: radar',
    'data: { a: 1 }',
    '```',
    '',
    '```flow',
    'nodes: [a, b]',
    'edges:',
    '  - { from: a, to: c }',
    '```',
    '',
    '```timeline',
    '- { title: 没有时间 }',
    '```',
    '',
  ].join('\n');
  const res = await fetch(`${process.env.E2E_BASE_URL}/api/v1/pages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${space.key}`, 'content-type': 'text/markdown' },
    body: md,
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { page: { id: string }; warnings: { code: string }[] };
  expect(body.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['invalid_svg', 'invalid_chart', 'invalid_flow', 'invalid_timeline']));

  await openReview(page, touch, body.page.id);
  await expect(page.locator('.doc .viz')).toHaveCount(0);
  await expect(page.locator('.doc .svg-fig')).toHaveCount(0);
  await expect(page.locator('.doc .code .code-lang')).toHaveText(['svg', 'chart', 'flow', 'timeline']);
  await expect(page.locator('.doc .code').first()).toContainText('A & B');
  expect(await page.evaluate(() => Math.round(document.documentElement.scrollWidth - innerWidth)), '横向溢出（px）').toBeLessThanOrEqual(0);
});
