/**
 * ```svg 代码块和 data:image/svg+xml 内联图片：校验（只用字符串处理）、补 xmlns、宽高、图注、按图片显示用的 data 地址。
 */
import type { Image, Nodes } from 'mdast';
import { describe, expect, it } from 'vitest';
import { inlineImageOf } from './images';
import { parseBriefing } from './parse';
import { checkSvgSource, SVG_MAX_BYTES, svgDataUrl } from './svg';
import type { BriefingBlock, BriefingIssue, ParsedBriefing } from './types';
import { isVisualBlock } from './visual';

const DOCS = 'https://briefing.example.com/agent-guide.md';
const FM = '---\ntitle: 标题\nsummary: 摘要\n---\n\n';

function parse(body: string): ParsedBriefing {
  return parseBriefing(`${FM}${body}\n`, { docsUrl: DOCS });
}

const svgBlock = (src: string, meta = '') => `\`\`\`svg${meta ? ` ${meta}` : ''}\n${src}\n\`\`\``;
const last = (r: ParsedBriefing): BriefingBlock => r.blocks.at(-1)!;
const warned = (r: ParsedBriefing, code = 'invalid_svg'): BriefingIssue[] => r.warnings.filter((w) => w.code === code);
/** 和图块有关的警告：去掉整页的章节、篇幅提醒（它们由别的规则管）。 */
const PAGE_LEVEL = ['missing_section', 'empty_body', 'long_page', 'long_lead', 'many_decisions', 'no_visual'];
const blockWarnings = (r: ParsedBriefing) => r.warnings.filter((w) => !PAGE_LEVEL.includes(w.code));

/** data 地址解回源码（测试里用 Node 的 atob）。 */
function decode(src: string): string {
  const b64 = src.slice('data:image/svg+xml;base64,'.length);
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}

const GOOD = '<svg viewBox="0 0 640 240" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="100" height="40" fill="#4a7"/><text x="20" y="36" font-size="14">A &amp; B</text></svg>';

describe('```svg：合格的', () => {
  it('设 block.svg：data 地址、宽高、图注；不报警告；算图', () => {
    const r = parse(svgBlock(GOOD, '数据从采集到看板的流向'));
    expect(blockWarnings(r)).toEqual([]);
    const svg = last(r).svg!;
    expect(svg).toMatchObject({ width: 640, height: 240, caption: '数据从采集到看板的流向' });
    expect(svg.src.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(decode(svg.src)).toBe(GOOD);
    expect(isVisualBlock(last(r))).toBe(true);
  });

  it('没写 xmlns 自动补上；用了 xlink: 没声明也补上；去掉 BOM、开头空白和 <?xml?> 声明', () => {
    const src = '\uFEFF  <?xml version="1.0" encoding="UTF-8"?>\n<svg viewBox="0 0 10 10"><use xlink:href="#a"/></svg>  ';
    const r = parse(svgBlock(src));
    expect(blockWarnings(r)).toEqual([]);
    expect(decode(last(r).svg!.src)).toBe('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><use xlink:href="#a"/></svg>');
  });

  it('宽高：数字的 width、height 优先（可以带 px）；只写一个时按 viewBox 的比例补；都没有时是 viewBox 的宽高', () => {
    const size = (attrs: string) => {
      const r = checkSvgSource(`<svg ${attrs}></svg>`);
      return r.ok ? [r.width, r.height] : r.message;
    };
    expect(size('viewBox="0 0 800 400"')).toEqual([800, 400]);
    expect(size('viewBox="0,0,800,400" width="400px"')).toEqual([400, 200]);
    expect(size('viewBox="-10 -10 800 400" height="100"')).toEqual([200, 100]);
    expect(size('width="300" height="150"')).toEqual([300, 150]);
    expect(size('width="300" height="150" viewBox="0 0 10 10"')).toEqual([300, 150]);
    // 百分比、其他单位不算数字宽度，有 viewBox 时用 viewBox
    expect(size('viewBox="0 0 640 240" width="100%"')).toEqual([640, 240]);
  });

  it('SMIL 动画、<style>、注释、CDATA、处理指令、各种实体都照常接受', () => {
    const src = [
      '<svg viewBox="0 0 100 20">',
      '  <!-- 一条流动的线 -->',
      '  <style><![CDATA[ .a { fill: red } ]]></style>',
      "  <circle r='3' cy=\"10\"><animate attributeName=\"cx\" from=\"0\" to=\"100\" dur=\"2s\" repeatCount=\"indefinite\"/></circle>",
      '  <text>&lt;1&gt; &quot;x&quot; &apos; &#20013; &#x6587;</text>',
      '</svg>',
    ].join('\n');
    expect(checkSvgSource(src).ok).toBe(true);
  });

  it('svgDataUrl 按 UTF-8 编码（中文不乱码）', () => {
    expect(decode(svgDataUrl('<svg viewBox="0 0 1 1"><text>中文</text></svg>'))).toBe('<svg viewBox="0 0 1 1"><text>中文</text></svg>');
  });

  it('只在顶层生效：列表里的 ```svg 按普通代码块显示、不报警告', () => {
    const r = parse(`- 一项\n\n  ${svgBlock('<svg/>').replace(/\n/g, '\n  ')}`);
    expect(blockWarnings(r)).toEqual([]);
    expect(r.blocks.every((b) => !b.svg)).toBe(true);
  });

  it('语言名不区分大小写', () => {
    expect(last(parse(svgBlock(GOOD).replace('```svg', '```SVG'))).svg).toBeDefined();
  });
});

describe('```svg：不合格的给 invalid_svg 警告，按普通代码块显示', () => {
  const bad = (src: string) => {
    const r = parse(svgBlock(src));
    expect(last(r).svg, src).toBeUndefined();
    const w = warned(r);
    expect(w, src).toHaveLength(1);
    expect(w[0]!.docs).toBe(`${DOCS}#svg`);
    expect(w[0]!.message).toMatch(/按普通代码块显示$/);
    expect(w[0]!.hint).toBeTruthy();
    return w[0]!;
  };

  it('不以 <svg 开头、根元素不是 svg、是空的', () => {
    expect(bad('<div><svg viewBox="0 0 1 1"></svg></div>').message).toContain('要以 <svg 开头');
    expect(bad('<!-- 注释 --><svg viewBox="0 0 1 1"></svg>').message).toContain('要以 <svg 开头');
    expect(bad('<svgx viewBox="0 0 1 1"></svgx>').message).toContain('要以 <svg 开头');
    expect(bad('   ').message).toContain('是空的');
  });

  it('DOCTYPE、ENTITY 不接受（行号指到那一行）', () => {
    const w = bad('<svg viewBox="0 0 1 1">\n<!DOCTYPE x>\n</svg>');
    expect(w.message).toContain('<!DOCTYPE');
    // 围栏在第 6 行，SVG 第 2 行是第 8 行
    expect(w.line).toBe(8);
    expect(bad('<svg viewBox="0 0 1 1"><!ENTITY a "b"></svg>').message).toContain('<!ENTITY');
  });

  it('没有 viewBox 也没有数字的 width 和 height；viewBox 写错；宽高比太悬殊', () => {
    expect(bad('<svg></svg>').message).toContain('算不出宽高比');
    expect(bad('<svg width="100%" height="200"></svg>').message).toContain('算不出宽高比');
    expect(bad('<svg viewBox="0 0 100"></svg>').message).toContain('viewBox');
    expect(bad('<svg viewBox="0 0 0 100"></svg>').message).toContain('viewBox');
    expect(bad('<svg viewBox="0 0 2100 100"></svg>').message).toContain('20 倍');
    expect(checkSvgSource('<svg viewBox="0 0 2000 100"></svg>').ok).toBe(true);
  });

  it('XML 写错：标签没闭合、对不上、属性没加引号、没写值、写了两次、没转义的 & 和 <、根元素后面还有内容', () => {
    expect(bad('<svg viewBox="0 0 1 1"><g></svg>').message).toContain('对不上');
    expect(bad('<svg viewBox="0 0 1 1"><g>').message).toContain('没有闭合');
    expect(bad('<svg viewBox="0 0 1 1"><rect width=10/></svg>').message).toContain('没有加引号');
    expect(bad('<svg viewBox="0 0 1 1"><rect hidden/></svg>').message).toContain('没有写值');
    expect(bad('<svg viewBox="0 0 1 1"><rect x="1" x="2"/></svg>').message).toContain('写了两次');
    expect(bad('<svg viewBox="0 0 1 1"><text>A & B</text></svg>').message).toContain('没有转义的 &');
    expect(bad('<svg viewBox="0 0 1 1"><text title="a&b">x</text></svg>').message).toContain('没有转义的 &');
    expect(bad('<svg viewBox="0 0 1 1"><text>1 < 2</text></svg>').message).toContain('不是元素名');
    expect(bad('<svg viewBox="0 0 1 1"><rect x="1"y="2"/></svg>').message).toContain('属性写法不对');
    expect(bad('<svg viewBox="0 0 1 1"></svg><svg viewBox="0 0 1 1"></svg>').message).toContain('后面还有内容');
    expect(bad('<svg viewBox="0 0 1 1"></svg>\n多出来的字').message).toContain('后面还有内容');
    expect(bad('<svg viewBox="0 0 1 1"></g></svg>').message).toContain('对不上');
  });

  it('xmlns 写成别的、用了没声明的前缀（xlink 以外）', () => {
    expect(bad('<svg xmlns="http://www.w3.org/1999/xhtml" viewBox="0 0 1 1"></svg>').message).toContain('xmlns');
    expect(bad('<svg viewBox="0 0 1 1"><rect inkscape:label="a"/></svg>').message).toContain('inkscape:');
    expect(checkSvgSource('<svg viewBox="0 0 1 1" xmlns:inkscape="x"><rect inkscape:label="a"/></svg>').ok).toBe(true);
  });

  it('超过 256 KB', () => {
    const big = `<svg viewBox="0 0 1 1"><!--${'x'.repeat(SVG_MAX_BYTES)}--></svg>`;
    expect(bad(big).message).toContain('256 KB');
  });

  it('图注有控制字符或太长', () => {
    const r = parse(svgBlock(GOOD, 'x'.repeat(121)));
    expect(warned(r)[0]!.message).toContain('图注');
    expect(last(r).svg).toBeUndefined();
  });

  it('错误信息里引用原文不超过 30 个字', () => {
    const w = bad(`<svg viewBox="0 0 1 1"><${'a'.repeat(100)}></svg>`);
    expect(w.message.length).toBeLessThan(80);
  });
});

describe('内联 SVG 图片 ![说明](data:image/svg+xml;base64,...)', () => {
  const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  const imageOf = (r: ParsedBriefing): Image => {
    let found: Image | undefined;
    const walk = (n: Nodes) => {
      if (n.type === 'image') found = n;
      if ('children' in n) n.children.forEach(walk);
    };
    r.blocks.forEach((b) => walk(b.node));
    return found!;
  };

  it('合格：和 ```svg 走同一套校验，挂上 inlineImage（补过 xmlns、重新拼的 data 地址），算图', () => {
    const r = parse(`![流程](data:image/svg+xml;base64,${b64('<svg viewBox="0 0 320 120"><text>中</text></svg>')})`);
    expect(blockWarnings(r)).toEqual([]);
    const img = inlineImageOf(imageOf(r))!;
    expect(img).toMatchObject({ mime: 'image/svg+xml', width: 320, height: 120 });
    expect(decode(img.src)).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><text>中</text></svg>');
    expect(isVisualBlock(last(r))).toBe(true);
  });

  it('不合格：给 invalid_svg 警告（指向 #svg），不挂 inlineImage', () => {
    const r = parse(`![流程](data:image/svg+xml;base64,${b64('<svg></svg>')})`);
    expect(inlineImageOf(imageOf(r))).toBeUndefined();
    const w = warned(r);
    expect(w).toHaveLength(1);
    expect(w[0]!.message).toContain('算不出宽高比');
    expect(w[0]!.message).toContain('只显示成「图片：说明」');
    expect(w[0]!.docs).toBe(`${DOCS}#svg`);
    expect(warned(r, 'invalid_image')).toEqual([]);
  });

  it('没用 base64、不是 UTF-8：给提示，指向 ```svg 代码块的写法', () => {
    const r1 = parse('![流程](data:image/svg+xml,%3Csvg%3E)');
    expect(warned(r1, 'invalid_image')[0]!.hint).toContain('```svg');
    const r2 = parse(`![流程](data:image/svg+xml;base64,${btoa('\xff\xfe<svg>')})`);
    expect(warned(r2)[0]!.message).toContain('UTF-8');
  });

  it('声明成 png、内容是 SVG：提示改成 image/svg+xml', () => {
    const r = parse(`![流程](data:image/png;base64,${b64('<svg viewBox="0 0 1 1"></svg>')})`);
    expect(warned(r, 'invalid_image')[0]!.hint).toContain('data:image/svg+xml;base64,');
  });
});

describe('```svg：纵深防御（脚本和外部引用一律拒收）', () => {
  const NS = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"';
  const check = (inner: string, attrs = '') => checkSvgSource(`<svg ${NS}${attrs}>${inner}</svg>`);
  const rejected = (inner: string, attrs = '') => {
    const r = check(inner, attrs);
    expect(r.ok, inner || attrs).toBe(false);
    return r as Extract<ReturnType<typeof checkSvgSource>, { ok: false }>;
  };

  it('脚本：<script>（带前缀的也算）、on… 事件属性、javascript: 地址（实体写法、动画改 href 也算）；提示改用 SMIL 或 CSS 动画', () => {
    for (const [inner, attrs] of [
      ['<script>alert(1)</script>', ''],
      ['<svg:script xmlns:svg="http://www.w3.org/2000/svg">alert(1)</svg:script>', ''],
      ['', ' onload="alert(1)"'],
      ['<rect width="1" height="1" ONCLICK="alert(1)"/>', ''],
      ['<a href="javascript:alert(1)"><text>x</text></a>', ''],
      ['<a href="&#106;ava&#x73;cript:alert(1)"><text>x</text></a>', ''],
      ['<a href=" java\tscript:alert(1)"><text>x</text></a>', ''],
      ['<a><animate attributeName="href" values="javascript:alert(1)"/><text>x</text></a>', ''],
    ] as const) {
      const r = rejected(inner, attrs);
      expect(r.hint, inner || attrs).toContain('<animate>');
      expect(r.hint).toContain('@keyframes');
    }
  });

  it('外部引用：href、xlink:href、src 不是 # 或 data: 开头的，CSS 里的 url(http…)、@import，处理指令，嵌入别的文档的元素；提示把外部资源内联', () => {
    for (const [inner, attrs] of [
      ['<image href="https://example.com/a.png" width="10" height="10"/>', ''],
      ['<image xlink:href="http://example.com/a.png" width="10" height="10"/>', ''],
      ['<use href="other.svg#icon"/>', ''],
      ['<a href="https://example.com"><text>x</text></a>', ''],
      ['<rect width="1" height="1" style="fill:url(http://example.com/p.svg#g)"/>', ''],
      ['<rect width="1" height="1" fill="url(\'//example.com/g\')"/>', ''],
      ['<style>@import url(a.css);</style>', ''],
      ['<style><![CDATA[ .a { background: url("https://example.com/x.png") } ]]></style>', ''],
      ['<?xml-stylesheet href="https://example.com/a.css"?>', ''],
      ['<foreignObject width="10" height="10"><iframe xmlns="http://www.w3.org/1999/xhtml" src="https://example.com"></iframe></foreignObject>', ''],
      ['<foreignObject width="10" height="10"><img xmlns="http://www.w3.org/1999/xhtml" src="https://example.com/a.png"/></foreignObject>', ''],
    ] as const) {
      expect(rejected(inner, attrs).hint, inner).toContain('内联');
    }
  });

  it('图里的引用、内联的数据、<foreignObject> 里的文字照常接受', () => {
    for (const inner of [
      '<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="1" height="1" fill="url(#g)"/>',
      '<style>.a { fill: url(#g) } @keyframes k { to { opacity: 0 } }</style>',
      '<use href="#g"/><use xlink:href="#g"/><a href=""><text>x</text></a>',
      '<image href="data:image/png;base64,AAAA" width="10" height="10"/>',
      '<foreignObject width="80" height="40"><div xmlns="http://www.w3.org/1999/xhtml">会自动换行的一段文字</div></foreignObject>',
      '<text>写在文字里的 url(http://example.com) 和 onload 只是字</text>',
    ]) {
      const r = check(inner);
      expect(r.ok, `${inner}\n${r.ok ? '' : r.message}`).toBe(true);
    }
  });

  it('审查报告里的输入：都拦下来', () => {
    const cases = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)"></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><image href="https://evil.example/a.png"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100"><image xlink:href="https://evil.example/a.png"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><style>@import url(https://evil.example/a.css);</style></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></div></foreignObject></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><?xml-stylesheet href="https://evil.example/a.css"?></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="1e999 0 100 100"></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g xmlns:a="urn:a"><rect a:x="1"/></g><rect a:y="1"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><!-- a -- b --></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text>&#0;</text></svg>',
    ];
    for (const c of cases) expect(checkSvgSource(c).ok, c).toBe(false);
  });
});

describe('```svg：浏览器解析不了的 XML 在校验时拦下', () => {
  const check = (src: string) => checkSvgSource(src);
  const bad = (src: string) => {
    const r = check(src);
    expect(r.ok, src).toBe(false);
    return r.ok ? '' : r.message;
  };

  it('viewBox 四个数都要有限', () => {
    expect(bad('<svg viewBox="1e999 0 100 100"></svg>')).toContain('viewBox');
    expect(bad('<svg viewBox="0 -1e400 100 100"></svg>')).toContain('viewBox');
    expect(bad('<svg viewBox="0 0 1e309 100"></svg>')).toContain('viewBox');
  });

  it('注释里有 --、以 - 结尾', () => {
    expect(bad('<svg viewBox="0 0 1 1"><!-- a -- b --></svg>')).toContain('注释里有 --');
    expect(bad('<svg viewBox="0 0 1 1"><!-- a ---></svg>')).toContain('注释里有 --');
    expect(check('<svg viewBox="0 0 1 1"><!-- a - b --></svg>').ok).toBe(true);
  });

  it('数字字符引用要指向 XML 允许的字符；原文里也不能有控制字符', () => {
    for (const ref of ['&#0;', '&#x1;', '&#xFFFE;', '&#xD800;', '&#x110000;', '&#9999999;']) expect(bad(`<svg viewBox="0 0 1 1"><text>${ref}</text></svg>`), ref).toContain('不允许的字符引用');
    expect(bad('<svg viewBox="0 0 1 1"><text title="&#0;">x</text></svg>')).toContain('不允许的字符引用');
    for (const ref of ['&#9;', '&#x4E2D;', '&#x1F600;', '&#65;']) expect(check(`<svg viewBox="0 0 1 1"><text>${ref}</text></svg>`).ok, ref).toBe(true);
    expect(bad('<svg viewBox="0 0 1 1"><text>a\u0001b</text></svg>')).toContain('控制字符 U+0001');
  });

  it('名字空间前缀按元素的作用域算：兄弟元素上的声明管不到这里，外层的、自己身上的声明算数', () => {
    const NS = 'xmlns:a="urn:a"';
    expect(bad(`<svg viewBox="0 0 1 1"><g ${NS}><rect a:x="1"/></g><rect a:y="1"/></svg>`)).toContain('没有声明的名字空间前缀 a:');
    expect(bad(`<svg viewBox="0 0 1 1"><rect ${NS} a:x="1"/><a:thing/></svg>`)).toContain('没有声明的名字空间前缀 a:');
    expect(check(`<svg viewBox="0 0 1 1"><g ${NS}><g><rect a:x="1"/><a:thing/></g></g></svg>`).ok).toBe(true);
    expect(check(`<svg viewBox="0 0 1 1"><rect ${NS} a:x="1"/></svg>`).ok).toBe(true);
    expect(check(`<svg viewBox="0 0 1 1" ${NS}><rect a:x="1"/></svg>`).ok).toBe(true);
  });
});

describe('```svg：脚本和外部引用只查该查的属性；<style> 拼起来一起查（增量审查 B #6）', () => {
  const NS = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"';
  const check = (inner: string, attrs = '') => checkSvgSource(`<svg ${NS}${attrs}>${inner}</svg>`);
  const ok = (inner: string, attrs = '') => {
    const r = check(inner, attrs);
    expect(r.ok, `${inner}${attrs}\n${r.ok ? '' : r.message}`).toBe(true);
  };
  const rejected = (inner: string, attrs = '') => {
    const r = check(inner, attrs);
    expect(r.ok, `${inner}${attrs}`).toBe(false);
    return r as Extract<ReturnType<typeof checkSvgSource>, { ok: false }>;
  };

  it('名字空间声明和带前缀的 on…不是事件属性：xmlns:on、on:click、foo:onload 都不算脚本', () => {
    ok('<rect width="1" height="1"/>', ' xmlns:on="http://example.com/ns"');
    ok('<rect width="1" height="1" on:click="x" foo:onload="y" xmlns:foo="urn:foo"/>', ' xmlns:on="urn:on"');
    // 前缀恰好叫 href、src、fill 的名字空间声明也不是地址或样式
    ok('<rect width="1" height="1" href:x="1" fill:y="2"/>', ' xmlns:href="http://example.com/ns" xmlns:fill="url(http://example.com/ns)"');
    // 真正的事件属性照样拦
    expect(rejected('<rect width="1" height="1" onmouseover="x"/>').hint).toContain('<animate>');
    expect(rejected('', ' OnLoad="x"').hint).toContain('<animate>');
  });

  it('不是样式也不写地址的属性（aria-*、data-*、id、class、title 这类）里写什么都行', () => {
    ok('<rect width="1" height="1" aria-label="url(foo)"/>');
    ok('<rect width="1" height="1" data-note="@import url(http://example.com/a.css)" class="url(x)" id="g"/>');
    ok('<a href="#g" aria-description="javascript: 是一种语言"><text>x</text></a>');
    ok('<text font-family="url(x)" textLength="10">url(http://example.com)</text>');
  });

  it('style 属性、能写 url() 的呈现属性照样查（还原 CSS 转义后）', () => {
    for (const attrs of [
      ' style="background:url(http://example.com/a.png)"',
      ' style="background:\\75rl(http://example.com/a.png)"',
      ' style="background-image:image-set(\'https://example.com/a.png\' 1x)"',
      ' fill="url(https://example.com/p.svg#g)"',
      ' stroke="u\\72l(//example.com/g)"',
      ' filter="url(\'http://example.com/f.svg#f\')"',
      ' mask="url(http://example.com/m.svg#m)"',
      ' marker-end="url(http://example.com/m.svg#m)"',
    ]) {
      expect(rejected(`<rect width="1" height="1"${attrs}/>`).hint, attrs).toContain('内联');
    }
    ok('<rect width="1" height="1" fill="url(#g)" style="fill:url(&quot;#g&quot;);background:url(data:image/png;base64,AAAA)"/>');
  });

  it('<style> 里用 XML 注释把 @import、url( 拆开，分成几段文字或 CDATA：拼起来一起查', () => {
    for (const inner of [
      '<style>@im<!--x-->port url(a.css);</style>',
      '<style>.a { background: u<!--x-->rl(http://example.com/a.png) }</style>',
      '<style><![CDATA[@im]]>port url(a.css);</style>',
      '<style><![CDATA[.a { background: u]]><![CDATA[rl(http://example.com/a.png) }]]></style>',
      '<style>.a { background: ur<!--1-->l(<!--2-->http://example.com/a.png) }</style>',
      '<style>&#64;import url(a.css);</style>',
    ]) {
      const r = rejected(inner);
      expect(r.message, inner).toMatch(/^<style> 里/);
      expect(r.hint).toContain('内联');
    }
  });

  it('<style> 里的 CSS 转义（\\75rl(、@\\69mport）和夹在 url( 里的 CSS 注释也查得出来', () => {
    for (const inner of [
      '<style>.a { background: \\75rl(http://example.com/a.png) }</style>',
      '<style>.a { background: \\000075 rl(http://example.com/a.png) }</style>',
      '<style>@\\69mport "a.css";</style>',
      '<style>.a { background: url(/**/"http://example.com/a.png") }</style>',
      '<style>.a {} \\/* x */ .b { background: url(http://example.com/a.png) }</style>',
    ]) {
      expect(rejected(inner).message, inner).toMatch(/^<style> 里/);
    }
    // 图里的引用、注释、动画照常
    ok('<style>/* 注释 */ .a { fill: url(#g) } @keyframes k { to { opacity: 0 } } .b { background: url("data:image/png;base64,AAAA") }</style>');
    ok('<style><![CDATA[ .a > .b { fill: url(#g) } ]]><!-- 注释 --> .c { stroke: #333 }</style>');
  });

  it('动画元素：from、to、by、values 按 attributeName 指的属性查（<set attributeName="href" to="https://…"> 和直接写 href 一样）', () => {
    for (const inner of [
      '<a><set attributeName="href" to="https://example.com"/><text>x</text></a>',
      '<a><animate attributeName="xlink:href" values="#a;https://example.com/b"/><text>x</text></a>',
      '<a><set attributeName="href" from="#a" to="javascript:alert(1)"/><text>x</text></a>',
      '<rect width="1" height="1"><animate attributeName="fill" values="url(#a);url(https://example.com/p.svg#g)"/></rect>',
      '<rect width="1" height="1"><set attributeName="style" to="background:url(http://example.com/a.png)"/></rect>',
      '<rect width="1" height="1"><set attributeName="onclick" to="alert(1)"/></rect>',
    ]) {
      expect(rejected(inner).message, inner).toContain('改成的值');
    }
    ok('<rect width="1" height="1"><animate attributeName="opacity" values="0;1;0" dur="2s" repeatCount="indefinite"/><set attributeName="fill" to="url(#g)"/></rect>');
    ok('<a><set attributeName="href" to="#b"/><text>x</text></a>');
  });

  it('<foreignObject> 里 HTML 写地址的属性也查：srcset、表单的 action', () => {
    const fo = (html: string) => `<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">${html}</div></foreignObject>`;
    expect(rejected(fo('<img src="data:image/png;base64,AAAA" srcset="data:image/png;base64,AAAA 1x, https://example.com/a.png 2x"/>')).hint).toContain('内联');
    expect(rejected(fo('<form action="javascript:alert(1)"><button>x</button></form>')).hint).toContain('<animate>');
    ok(fo('<img src="data:image/png;base64,AAAA" srcset="data:image/png;base64,AAAA 1x"/>'));
  });
});
