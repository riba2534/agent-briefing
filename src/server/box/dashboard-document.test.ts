/** 自定义视图的文档：三段内容各待在自己的位置里，注入的部分排在模板之前，设计变量和网站一致。 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DASHBOARD_BRIDGE_SCRIPT } from './dashboard-bridge';
import { dashboardDocument } from './dashboard-document';
import { WEBRTC_GLOBALS } from './document';
import { rawElements } from './test-html';

const doc = (t: { html?: string; css?: string; js?: string }) => dashboardDocument({ html: '', css: '', js: '', ...t });
const kinds = (html: string) => rawElements(html).map((e) => e.tag);

/** 注入的那几段：基础样式、去掉 WebRTC、报高度、桥接；后面是模板的 css 和 js。 */
const FIXED = ['script', 'style', 'script', 'script'];

describe('自定义视图的文档', () => {
  it('顺序：字符集、关 DNS 预解析、去掉 WebRTC、基础样式、报高度、桥接脚本、css、js，html 在最后', () => {
    const html = doc({ html: '<p id="mine">内容</p>', css: '.mine{color:red}', js: 'window.mine = 1' });
    expect(html.startsWith('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off"><script>')).toBe(true);
    const parts = rawElements(html);
    expect(parts.map((e) => e.tag)).toEqual([...FIXED, 'style', 'script']);
    for (const name of WEBRTC_GLOBALS) expect(parts[0]!.text).toContain(name);
    expect(parts[2]!.text).toContain('"ab-box"');
    expect(parts[3]!.text).toBe(DASHBOARD_BRIDGE_SCRIPT);
    expect(parts[4]!.text).toBe('.mine{color:red}');
    expect(parts[5]!.text).toContain('window.mine = 1');
    expect(html.endsWith('</script></head><body><p id="mine">内容</p></body></html>')).toBe(true);
  });

  it('没写 js 时不放执行它的脚本', () => {
    expect(kinds(doc({ html: '<p>只有 HTML</p>', js: ' \n' }))).toEqual([...FIXED, 'style']);
  });

  it('css 里的 </style> 不能提前结束样式，意思不变', () => {
    for (const css of ['i::after{content:"</style><script>alert(1)</script>"}', 'a{}</STYLE ><script>alert(1)</script>', 'a{}</style/x>', '</sty</style>le>']) {
      const parts = rawElements(doc({ css, html: '<p>x</p>' }));
      expect(parts.map((e) => e.tag), css).toEqual([...FIXED, 'style']);
      expect(parts[4]!.text.replace(/<\\\//g, '</'), css).toBe(css);
      expect(parts.at(-1)!.after, css).toBe('</head><body><p>x</p></body></html>');
    }
  });

  it('js 里的 </script>、<!--<script> 不能提前结束脚本，也不会吞掉后面的 html；执行的就是原文', () => {
    for (const js of ['a = "</script><img src=x>"', 'a = "<!--<script>"', '<!--<script>', 'a = String.raw`</script>` + "\u2028"', 'x</script/.test(y)', 'a = "\\u003c/script>"']) {
      const parts = rawElements(doc({ js, html: '<p>x</p>' }));
      expect(parts.map((e) => e.tag), js).toEqual([...FIXED, 'style', 'script']);
      expect(JSON.parse(/var js=("(?:[^"\\]|\\.)*");/.exec(parts[5]!.text)![1]!), js).toBe(js);
      expect(parts[5]!.after, js).toBe('</head><body><p>x</p></body></html>');
    }
  });

  it('html 里没写完的注释、脚本、<template> 都在 js 之后，挡不住它执行', () => {
    for (const html of ['<!--<script>', '<script>', '<template>', '<textarea>', '</body></html><!--']) {
      const out = doc({ html, js: 'run()' });
      expect(out.indexOf('run()'), html).toBeLessThan(out.indexOf(`<body>${html}`));
      expect(kinds(out).slice(0, 6), html).toEqual([...FIXED, 'style', 'script']);
    }
  });

  it('桥接脚本里没有会弄乱脚本边界的写法', () => {
    expect(DASHBOARD_BRIDGE_SCRIPT).not.toMatch(/<\/script|<!--|<script/i);
  });

  it('注入的设计变量和网站的 base.css 逐个一致，用到的变量都带上了', () => {
    const vars = (css: string) =>
      new Map([...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[a-z0-9-]+):([^;}]+)/g)].map((m) => [m[1]!, m[2]!.replace(/\s+/g, ' ').trim()]));
    const css = fs.readFileSync(new URL('../../web/styles/base.css', import.meta.url), 'utf8');
    const site = vars(css.slice(css.indexOf(':root{'), css.indexOf('/* ---------- 基础 ---------- */')));
    const style = rawElements(doc({}))[1]!.text;
    const mine = vars(style);
    expect(mine.size).toBeGreaterThan(40);
    for (const [name, value] of mine) expect(value, name).toBe(site.get(name));
    for (const m of style.matchAll(/var\((--[a-z0-9-]+)\)/g)) expect(mine.has(m[1]!), m[1]).toBe(true);
  });
});
