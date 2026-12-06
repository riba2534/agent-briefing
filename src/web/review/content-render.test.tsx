/**
 * 正文内容块的渲染：关键数字卡片、折叠块、内联图片；以及它们和批注（整段批注、选字批注的文字、跳转时展开折叠块）的关系。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Image, Nodes } from 'mdast';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import { isAnnotatableBlock } from '../../shared/briefing/markdown';
import { INLINE_IMAGE_KEY, type BriefingBlock } from '../../shared/briefing/types';
import { blockSnippet, BriefingDocument, metricColumns, openDetailsFor } from './markdown';

const FRONT = '---\ntitle: 测试页\nsummary: 测试\n---\n\n';

function blocksOf(markdown: string): BriefingBlock[] {
  return parseBriefing(FRONT + markdown).blocks;
}

function render(blocks: BriefingBlock[], annotate = false): string {
  return renderToStaticMarkup(
    <BriefingDocument blocks={blocks} renderDecision={() => null} onBlockAnnotate={annotate ? () => {} : undefined} />,
  );
}

const renderDoc = (markdown: string) => render(blocksOf(markdown));

function walk(node: Nodes, visit: (n: Nodes) => void): void {
  visit(node);
  if ('children' in node) for (const c of node.children) walk(c, visit);
}

/**
 * 选字批注用的块文字（和 dom-text.ts 的 blockText 同一个规则）：去掉带 data-nq 的元素整棵子树、去掉标签后的文字。
 * 测试环境没有 DOM，这里按渲染出来的 HTML 字符串算。
 */
function quoteText(html: string): string {
  let out = html;
  for (;;) {
    const m = /<([a-z0-9]+)\b[^>]*\sdata-nq=""[^>]*>/.exec(out);
    if (!m) break;
    // 找到配对的结束标签（同名标签可能嵌套）
    let depth = 0;
    const re = new RegExp(`<(/?)${m[1]}\\b[^>]*?(/?)>`, 'g');
    re.lastIndex = m.index;
    let end = -1;
    for (let t = re.exec(out); t; t = re.exec(out)) {
      if (t[2] === '/') continue;
      depth += t[1] === '/' ? -1 : 1;
      if (depth === 0) {
        end = t.index + t[0].length;
        break;
      }
    }
    out = out.slice(0, m.index) + out.slice(end);
  }
  return out.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const png = (w: number, h: number) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...u32be(w), ...u32be(h), 8, 6, 0, 0, 0, 0, 0, 0, 0, 0];
const jpeg1x1 = [0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0xff, 0xd9];
const PNG = `data:image/png;base64,${b64(png(800, 600))}`;

describe('关键数字', () => {
  it('并排的小卡片：名称、数值、说明都是纯文本，不解析 Markdown', () => {
    const html = renderDoc(['```metrics', '- { label: 改动文件, value: 42 }', '- { label: "**测试**", value: 912 项通过, detail: "新增 `36` 项" }', '- { label: 比例, value: 0.50 }', '```'].join('\n'));
    expect(html).toContain(
      '<dl class="metrics cols-3"><div class="metric"><dt class="m-label">改动文件</dt><dd class="m-value">42</dd></div>' +
        '<div class="metric"><dt class="m-label">**测试**</dt><dd class="m-value">912 项通过</dd><dd class="m-detail">新增 `36` 项</dd></div>' +
        '<div class="metric"><dt class="m-label">比例</dt><dd class="m-value">0.50</dd></div></dl>',
    );
    expect(html).not.toContain('<pre');
    expect(html).not.toContain('<strong');
  });

  it('一行最多几张：少时一行放下，多时每行尽量一样多', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(metricColumns)).toEqual([2, 2, 3, 4, 3, 3, 4, 4, 3, 4, 4, 4]);
  });

  it('写错的 metrics 照旧显示成代码块', () => {
    const html = renderDoc('```metrics\n测试: [\n```');
    expect(html).toContain('<span class="code-lang" data-nq="">metrics</span>');
    expect(html).toContain('测试: [');
    expect(html).not.toContain('class="metrics');
  });
});

describe('折叠块', () => {
  const md = [
    '> [!DETAILS] 过程日志',
    '> 第一段',
    '>',
    '> ```text',
    '> npm test',
    '> ```',
    '>',
    '> | 列 |',
    '> |---|',
    '> | 值 |',
    '>',
    '> > [!WARNING]',
    '> > 小心',
  ].join('\n');

  it('原生 details，默认收起；标题在 summary 里，内容照常渲染（代码块、表格、提示框）', () => {
    const html = renderDoc(md);
    expect(html).toMatch(/^<div class="blk" data-block="b1"><details class="fold"><summary data-nq=""><svg class="svg-ico fold-chev"[^>]*>.*?<\/svg><span class="fold-title">过程日志<\/span><\/summary><div class="fold-body">/);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
    expect(html).toContain('<p>第一段</p>');
    expect(html).toContain('<span class="code-lang" data-nq="">text</span>');
    expect(html).toContain('<div class="tbl"><table>');
    expect(html).toMatch(/<div class="alert alert-warning" role="note"><div class="at" data-nq="">.*注意<\/div><p>小心<\/p><\/div>/);
    expect(html).not.toContain('[!WARNING]');
    expect(html).not.toContain('[!DETAILS]');
  });

  it('标题不进选字批注的文字（和服务端的块文字一致：解析器已把标题从节点里删掉）', () => {
    const html = renderDoc('> [!DETAILS] 过程日志\n> 第一段');
    expect(quoteText(html)).toBe('第一段');
  });

  it('不是折叠块的 [!DETAILS] 引用照旧是普通引用', () => {
    expect(renderDoc('> 文字 [!DETAILS] 标题')).toContain('<blockquote><p>文字 [!DETAILS] 标题</p></blockquote>');
  });
});

describe('内联图片', () => {
  it('段落里只有一张合格的图：figure + 说明文字；img 带宽高、懒加载，src 是解析器重新拼的', () => {
    const data = b64([...png(800, 600), 0]);
    const html = renderDoc(`![部署后的首页](<DATA:image/PNG;name=x;base64,${data.slice(0, 8)} ${data.slice(8).replace(/=+$/, '')}>)`);
    expect(html).toBe(
      '<div class="blk" data-block="b1"><figure class="fig">' +
        '<button type="button" class="img-zoom" aria-label="查看大图：部署后的首页" data-nq="">' +
        `<img src="data:image/png;base64,${data}" alt="部署后的首页" width="800" height="600" loading="lazy" decoding="async"/>` +
        '</button><figcaption aria-hidden="true" data-nq="">部署后的首页</figcaption></figure></div>',
    );
  });

  it('jpg 写法的 src 换成 image/jpeg；没写说明时没有 figcaption', () => {
    const html = renderDoc(`![](data:image/jpg;base64,${b64(jpeg1x1)})`);
    expect(html).toContain(`<img src="data:image/jpeg;base64,${b64(jpeg1x1)}" alt="" width="1" height="1"`);
    expect(html).toContain('aria-label="查看大图"');
    expect(html).not.toContain('<figcaption');
  });

  it('和文字在一起、在列表和表格里：行内的 img，不用 figure', () => {
    const html = renderDoc(`看这里 ![图](${PNG}) 结尾\n\n- ![列表](${PNG})\n\n| 列 |\n|---|\n| ![表格](${PNG}) |`);
    expect(html).not.toContain('<figure');
    expect(html).toMatch(/<p>看这里 <button type="button" class="img-zoom"[^>]*><img src="data:image\/png;base64,[^"]+" alt="图"[^>]*\/><\/button> 结尾<\/p>/);
    expect(html).toMatch(/<li><button type="button" class="img-zoom"[^>]*><img [^>]*alt="列表"/);
    expect(html).toMatch(/<td><button type="button" class="img-zoom"[^>]*><img [^>]*alt="表格"/);
    // 图片没有文字节点：选字批注的文字只有正文
    expect(quoteText(html)).toBe('看这里  结尾列');
  });

  it('只认 data.inlineImage：不合格的 data 图片、外链图片、链接里的图片都不生成 img', () => {
    const html = renderDoc(
      [
        '![坏的](data:image/png;base64,AAAA)',
        '![矢量](data:image/svg+xml;base64,PHN2Zz4=)',
        '![外链](https://cdn.example.com/a.png)',
        `[![链接里](${PNG})](https://example.com)`,
      ].join('\n\n'),
    );
    expect(html).not.toMatch(/<img/);
    expect(html).toContain('<span class="img-link plain" data-nq="">图片：坏的</span>');
    expect(html).toContain('<span class="img-link plain" data-nq="">图片：矢量</span>');
    expect(html).toContain('图片：外链<span class="link-domain">（cdn.example.com）</span></a>');
    expect(html).toContain('<span class="img-link plain" data-nq="">图片：链接里</span>');
    expect(quoteText(html)).not.toContain('图片：');
  });

  it('旧数据（解析结果里没有 inlineImage）、被改过的 inlineImage：显示成「图片：说明」', () => {
    const blocks = blocksOf(`![旧图](${PNG})\n\n![改过](${PNG})`);
    const imgs: Image[] = [];
    for (const b of blocks) walk(b.node, (n) => n.type === 'image' && imgs.push(n));
    delete (imgs[0]!.data as Record<string, unknown>)[INLINE_IMAGE_KEY];
    (imgs[1]!.data as Record<string, { src: string }>)[INLINE_IMAGE_KEY]!.src = 'https://evil.example/x.png';
    const html = render(blocks);
    expect(html).not.toMatch(/<img/);
    expect(html).toContain('图片：旧图');
    expect(html).toContain('图片：改过');
  });
});

describe('批注', () => {
  const md = ['```metrics', '改动文件: 42', '```', '', '> [!DETAILS] 日志', '> 内容', '', `![截图](${PNG})`, '', `文字和 ![图](${PNG})`].join('\n');

  it('关键数字、折叠块、图片所在段落都能写整段批注', () => {
    const blocks = blocksOf(md);
    expect(blocks.map((b) => isAnnotatableBlock(b))).toEqual([true, true, true, true]);
    const html = render(blocks, true);
    expect(html.match(/class="blk-add"/g)).toHaveLength(4);
  });

  it('侧栏里整段批注的引文：关键数字是「名称 数值」，折叠块以标题开头', () => {
    const [metrics, details, image] = blocksOf(md);
    expect(blockSnippet(metrics)).toBe('改动文件 42');
    expect(blockSnippet(details)).toBe('日志：内容');
    expect(blockSnippet(image)).toBe('截图');
  });

  it('openDetailsFor：展开目标外面（和它自己）收起的折叠块，返回有没有展开', () => {
    class El {
      nodeType = 1;
      open = false;
      constructor(
        readonly tagName: string,
        readonly parentElement: El | null = null,
      ) {}
      closest(selector: string): El | null {
        expect(selector).toBe('details:not([open])');
        for (let e: El | null = this; e; e = e.parentElement) if (e.tagName === 'DETAILS' && !e.open) return e;
        return null;
      }
    }
    const outer = new El('DETAILS', new El('DIV'));
    const inner = new El('DETAILS', new El('DIV', outer));
    const p = new El('P', inner);
    const text = { nodeType: 3, parentElement: p };
    expect(openDetailsFor(text as unknown as Node)).toBe(true);
    expect([outer.open, inner.open]).toEqual([true, true]);
    expect(openDetailsFor(text as unknown as Node)).toBe(false);
    const self = new El('DETAILS');
    expect(openDetailsFor(self as unknown as Node)).toBe(true);
    expect(self.open).toBe(true);
    expect(openDetailsFor(null)).toBe(false);
  });
});

describe('review.css：正文内容块', () => {
  const css = readFileSync(fileURLToPath(new URL('../styles/review.css', import.meta.url)), 'utf8');
  const section = css.slice(css.indexOf('正文内容块：关键数字、折叠块、图片'), css.indexOf('/* ---------- 顶层块与批注'));

  it('集中在一段里，只用设计变量（不写十六进制颜色）', () => {
    expect(section.length).toBeGreaterThan(200);
    expect(section).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it('数字卡片窄了自动换行，不横向溢出；图片宽度不超过正文、高度自适应；summary 去掉默认的三角', () => {
    expect(section).toContain('grid-template-columns:repeat(auto-fill, minmax(min(100%,');
    expect(section).toMatch(/\.img-zoom img\{[^}]*max-width:100%;height:auto/);
    expect(section).toMatch(/\.img-zoom\{[^}]*max-width:100%/);
    expect(section).toMatch(/\.fold>summary\{[^}]*list-style:none/);
    expect(section).toContain('.fold>summary::-webkit-details-marker{display:none}');
  });
});
