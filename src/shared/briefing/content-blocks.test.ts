/**
 * 正文内容块：关键数字（```metrics）、折叠块（> [!DETAILS] 标题）、内联图片（data 地址）的解析和校验。
 */
import type { Image, Nodes } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { describe, expect, it } from 'vitest';
import { formatBytes, inlineImageOf, inlineImageStats } from './images';
import { parseBriefing } from './parse';
import { MAX_SOURCE_BYTES, type BriefingBlock, type BriefingIssue, type ParsedBriefing } from './types';

const DOCS = 'https://briefing.example.com/agent-guide.md';
const FM = '---\ntitle: 标题\nsummary: 摘要\n---\n';
/** 带完整推荐章节的方案正文，避免 missing_section 警告干扰。 */
const SECTIONS = ['## 背景', '正文', '## 做了什么', '## 方案', '## 需要你决定', '## 风险', '## 下一步', ''].join('\n');

function parse(body: string): ParsedBriefing {
  return parseBriefing(`${FM}${SECTIONS}\n${body}\n`, { docsUrl: DOCS });
}

/** body 里某个标记所在的行号（整份源文件）。 */
function lineOf(body: string, needle: string): number {
  const source = `${FM}${SECTIONS}\n${body}\n`;
  const idx = source.split('\n').findIndex((l) => l.includes(needle));
  if (idx < 0) throw new Error(`找不到 ${needle}`);
  return idx + 1;
}

const last = (r: ParsedBriefing): BriefingBlock => r.blocks.at(-1)!;

/** 关键数字、内联图片写错只给警告（不拒收）：取出这一类警告，去掉统一加在 message 后面的「按普通代码块显示」「这张图不显示」说明。 */
function problems(r: ParsedBriefing, code: 'invalid_metrics' | 'invalid_image'): BriefingIssue[] {
  return r.warnings
    .filter((w) => w.code === code)
    .map((w) => ({ ...w, message: w.message.replace(/，按普通代码块显示$/, '').replace(/；这张图不显示，只显示成「图片：说明」$/, '') }));
}
const mp = (r: ParsedBriefing) => problems(r, 'invalid_metrics');
const codes = (issues: BriefingIssue[]) => issues.map((i) => i.code);

function walk(node: Nodes, visit: (n: Nodes) => void): void {
  visit(node);
  if ('children' in node) for (const c of node.children) walk(c, visit);
}

function images(r: ParsedBriefing): Image[] {
  const out: Image[] = [];
  for (const b of r.blocks) walk(b.node, (n) => n.type === 'image' && out.push(n));
  return out;
}

/* ---------------- 关键数字 ---------------- */

describe('关键数字 ```metrics', () => {
  it('简写：按书写顺序，数值保留 YAML 原文写法', () => {
    const body = ['```metrics', '改动文件: 42', '比例: 0.50', '版本: 1.10', '十六进制: 0x1F', '科学计数: 1e3', '开关: true', '首屏增长: +3.1 KB', '引号: "0.50"', '```'].join('\n');
    const r = parse(body);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const b = last(r);
    expect(b.node).toMatchObject({ type: 'code', lang: 'metrics' });
    expect(b.metrics).toEqual([
      { label: '改动文件', value: '42', detail: null },
      { label: '比例', value: '0.50', detail: null },
      { label: '版本', value: '1.10', detail: null },
      { label: '十六进制', value: '0x1F', detail: null },
      { label: '科学计数', value: '1e3', detail: null },
      { label: '开关', value: 'true', detail: null },
      { label: '首屏增长', value: '+3.1 KB', detail: null },
      { label: '引号', value: '0.50', detail: null },
    ]);
  });

  it('完整写法：label、value、detail（detail 可选，空的当没写）；lang 不区分大小写', () => {
    const body = [
      '```METRICS',
      '- { label: 测试, value: 912 项通过, detail: 新增 36 项 }',
      '- label: 首屏',
      '  value: 0.50',
      '- { label: 2024, value: 1, detail: "" }',
      '```',
    ].join('\n');
    const r = parse(body);
    expect(r.errors).toEqual([]);
    expect(last(r).metrics).toEqual([
      { label: '测试', value: '912 项通过', detail: '新增 36 项' },
      { label: '首屏', value: '0.50', detail: null },
      { label: '2024', value: '1', detail: null },
    ]);
  });

  it('YAML 写错：警告 invalid_metrics（不拒收），行号是整份文件的行号，带 docs #metrics，不设 block.metrics', () => {
    const body = ['```metrics', '改动文件: 42', '测试: a: b', '```'].join('\n');
    const r = parse(body);
    expect(r.ok).toBe(true);
    expect(mp(r)).toMatchObject([{ code: 'invalid_metrics', line: lineOf(body, '测试: a: b'), docs: `${DOCS}#metrics` }]);
    expect(mp(r)[0]!.hint).toContain('名称: 数值');
    expect(last(r).metrics).toBeUndefined();
    expect(last(r).node).toMatchObject({ type: 'code', lang: 'metrics' });
  });

  it('空的、写成一段文字、写成标量列表都给警告', () => {
    const empty = parse('```metrics\n```');
    expect(mp(empty)).toMatchObject([{ code: 'invalid_metrics', message: expect.stringContaining('是空的') }]);
    const text = parse('```metrics\n改动了 42 个文件\n```');
    expect(mp(text)).toMatchObject([{ code: 'invalid_metrics', message: expect.stringContaining('名称: 数值') }]);
    const list = parse('```metrics\n- 42\n- { label: a, value: 1 }\n```');
    expect(mp(list)).toMatchObject([{ code: 'invalid_metrics', message: '关键数字第 1 项要写成 { label, value, detail }' }]);
    expect(mp(parse('```metrics\n[]\n```'))).toMatchObject([{ code: 'invalid_metrics', message: expect.stringContaining('是空的') }]);
  });

  it('缺数值、数值写成列表、值里的 # 被当成注释：field=value，指向那一行', () => {
    const body = ['```metrics', '测试:', '耗时: [1, 2]', '问题: #12', '```'].join('\n');
    const r = parse(body);
    expect(mp(r).map((e) => [e.field, e.line, e.message])).toEqual([
      ['value', lineOf(body, '测试:'), '「测试」缺少数值'],
      ['value', lineOf(body, '耗时:'), '「耗时」的数值要写成一行文字'],
      ['value', lineOf(body, '问题:'), '「问题」缺少数值'],
    ]);
    expect(mp(r)[2]!.hint).toContain('#');
  });

  it('长度：label ≤ 30、value ≤ 30、detail ≤ 60 字（按字符数）', () => {
    const ok = parse(`\`\`\`metrics\n- { label: ${'名'.repeat(30)}, value: ${'值'.repeat(30)}, detail: ${'说'.repeat(60)} }\n\`\`\``);
    expect(mp(ok)).toEqual([]);
    const body = `\`\`\`metrics\n- { label: ${'名'.repeat(31)}, value: ${'值'.repeat(31)}, detail: ${'说'.repeat(61)} }\n\`\`\``;
    const r = parse(body);
    expect(mp(r).map((e) => [e.field, e.message])).toEqual([
      ['label', '关键数字第 1 项的 label 有 31 个字，超过了 30 字'],
      ['value', '关键数字第 1 项的数值有 31 个字，超过了 30 字'],
      ['detail', '关键数字第 1 项的 detail 有 61 个字，超过了 60 字'],
    ]);
    const short = parse(`\`\`\`metrics\n${'名'.repeat(31)}: 1\n\`\`\``);
    expect(mp(short)).toMatchObject([{ field: 'label', message: expect.stringContaining('…」的名称有 31 个字') }]);
  });

  it('单行纯文本：换行和控制字符报错', () => {
    const body = ['```metrics', '说明: |', '  第一行', '  第二行', '"响\\a铃": 1', '```'].join('\n');
    const r = parse(body);
    expect(mp(r).map((e) => [e.field, e.message])).toEqual([
      ['value', '「说明」的数值含有不允许的字符 U+000A（换行）'],
      ['label', '「响 铃」的名称含有不允许的字符 U+0007（控制字符）'],
    ]);
  });

  it('1–12 项：第 13 项所在行报错', () => {
    const items = Array.from({ length: 13 }, (_, i) => `指标${i + 1}: ${i}`);
    const body = ['```metrics', ...items, '```'].join('\n');
    const r = parse(body);
    expect(mp(r)).toMatchObject([{ code: 'invalid_metrics', message: '关键数字最多 12 项，现在有 13 项', line: lineOf(body, '指标13:') }]);
    expect(mp(parse(['```metrics', ...items.slice(0, 12), '```'].join('\n')))).toEqual([]);
  });

  it('完整写法：缺 label、缺 value，未知字段只警告；同一块里的错误一次列出', () => {
    const body = ['```metrics', '- { value: 1 }', '- { label: b }', '- { label: c, value: 3, unit: 个 }', '```'].join('\n');
    const r = parse(body);
    expect(mp(r).map((e) => [e.field, e.message])).toEqual([
      ['label', '关键数字第 1 项缺少 label'],
      ['value', '关键数字第 2 项缺少 value'],
    ]);
    expect(r.warnings.filter((w) => w.code === 'unknown_field')).toMatchObject([{ code: 'unknown_field', field: 'unit', line: lineOf(body, 'unit'), docs: `${DOCS}#metrics` }]);
    expect(last(r).metrics).toBeUndefined();
  });

  it('不在顶层（列表、引用里）的 metrics 代码块是普通代码块，不报错', () => {
    const r = parse(['- 列表项', '', '  ```metrics', '  写错: [', '  ```', '', '> ```metrics', '> 也写错: [', '> ```'].join('\n'));
    expect(r.errors).toEqual([]);
    expect(r.blocks.every((b) => b.metrics === undefined)).toBe(true);
  });
});

/* ---------------- 折叠块 ---------------- */

function detailsOf(body: string): { block: BriefingBlock; r: ParsedBriefing } {
  const r = parse(body);
  return { block: last(r), r };
}

describe('折叠块 > [!DETAILS] 标题', () => {
  it('同一行的文字是标题，标记和标题从节点里删掉，剩下的是内容', () => {
    const { block, r } = detailsOf('> [!DETAILS] 过程日志\n> 第一行\n> 第二行');
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(block.details).toEqual({ title: '过程日志' });
    expect(block.alert).toBeUndefined();
    expect(block.node.type).toBe('blockquote');
    expect(toString(block.node)).toBe('第一行\n第二行');
  });

  it('不区分大小写；没写标题用「详情」；标记单独一段', () => {
    expect(detailsOf('> [!details]\n> 内容').block.details).toEqual({ title: '详情' });
    expect(detailsOf('> [!Details]   \n> 内容').block.details).toEqual({ title: '详情' });
    const own = detailsOf('> [!DETAILS] 标题\n>\n> 第二段').block;
    expect(own.details).toEqual({ title: '标题' });
    if (own.node.type !== 'blockquote') throw new Error('应为 blockquote');
    expect(own.node.children.length).toBe(1);
    expect(toString(own.node)).toBe('第二段');
  });

  it('标题行里有加粗、行内代码、链接：取纯文本，内容不受影响', () => {
    const { block } = detailsOf('> [!DETAILS] **过程**日志 `npm test` [链接](https://example.com)\n> 内容 **加粗**');
    expect(block.details).toEqual({ title: '过程日志 npm test 链接' });
    expect(toString(block.node)).toBe('内容 加粗');
  });

  it('标题后面用行尾两个空格或反斜杠换行（break 节点）', () => {
    for (const src of ['> [!DETAILS] 标题  \n> 内容', '> [!DETAILS] 标题\\\n> 内容']) {
      const { block } = detailsOf(src);
      expect(block.details).toEqual({ title: '标题' });
      expect(toString(block.node)).toBe('内容');
      if (block.node.type !== 'blockquote' || block.node.children[0]?.type !== 'paragraph') throw new Error('应为段落');
      expect(block.node.children[0].children[0]?.type).toBe('text');
    }
  });

  it('跨到下一行的行内格式不算标题，留在内容里', () => {
    const { block } = detailsOf('> [!DETAILS] 标题 **跨\n> 行** 后文');
    expect(block.details).toEqual({ title: '标题' });
    expect(toString(block.node)).toBe('跨\n行 后文');
  });

  it('内容里的代码块、表格、提示框照常解析；折叠块里的提示框删掉标记、类型记在节点上', () => {
    const body = ['> [!DETAILS] 过程', '> ```text', '> 日志', '> ```', '>', '> | 列 |', '> |---|', '> | 值 |', '>', '> > [!WARNING]', '> > 小心'].join('\n');
    const { block, r } = detailsOf(body);
    expect(r.errors).toEqual([]);
    if (block.node.type !== 'blockquote') throw new Error('应为 blockquote');
    expect(block.node.children.map((c) => c.type)).toEqual(['code', 'table', 'blockquote']);
    const alert = block.node.children[2]!;
    expect(alert.data).toEqual({ alert: 'warning' });
    expect(toString(alert)).toBe('小心');
  });

  it('内容为空：警告 empty_details，行号指向折叠块，带 docs #details', () => {
    for (const src of ['> [!DETAILS] 空的', '> [!DETAILS]']) {
      const { block, r } = detailsOf(src);
      expect(r.errors).toEqual([]);
      expect(block.details).toBeDefined();
      expect(r.warnings).toMatchObject([{ code: 'empty_details', line: block.line, docs: `${DOCS}#details` }]);
    }
  });

  it('不在顶层、标记不在开头、提示框：都不是折叠块', () => {
    for (const src of ['- > [!DETAILS] 列表里\n  > 内容', '> 文字 [!DETAILS] 标题', '> > [!DETAILS] 引用里的引用', '> [!NOTE] 提示框']) {
      const r = parse(src);
      expect(r.blocks.every((b) => b.details === undefined)).toBe(true);
      expect(r.warnings).toEqual([]);
    }
  });
});

/* ---------------- 内联图片 ---------------- */

const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u16be = (n: number) => [(n >> 8) & 255, n & 255];
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16le = (n: number) => [n & 255, (n >> 8) & 255];
const u24le = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const u32le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

/** 最小的 PNG 文件头：签名 + IHDR（不校验 CRC）。 */
const png = (w: number, h: number) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32be(13), ...ascii('IHDR'), ...u32be(w), ...u32be(h), 8, 6, 0, 0, 0, 0, 0, 0, 0];
/** 最小的 JPEG：SOI、可选的前置段、SOFn、SOS、EOI。 */
const jpeg = (w: number, h: number, opts: { sof?: number; before?: number[] } = {}) => [
  0xff, 0xd8, ...(opts.before ?? []),
  0xff, opts.sof ?? 0xc0, ...u16be(17), 8, ...u16be(h), ...u16be(w), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  0xff, 0xda, ...u16be(12), 3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0,
  0xff, 0xd9,
];
const app1 = (n: number) => [0xff, 0xe1, ...u16be(n + 2), ...Array<number>(n).fill(0x41)];
const dht = [0xff, 0xc4, ...u16be(5), 0, 0, 0];
const webpVp8 = (w: number, h: number) => [...ascii('RIFF'), ...u32le(22), ...ascii('WEBP'), ...ascii('VP8 '), ...u32le(10), 0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, ...u16le(w), ...u16le(h)];
const webpVp8l = (w: number, h: number) => [...ascii('RIFF'), ...u32le(17), ...ascii('WEBP'), ...ascii('VP8L'), ...u32le(5), 0x2f, ...u32le(((w - 1) | ((h - 1) << 14)) >>> 0)];
const webpVp8x = (w: number, h: number) => [...ascii('RIFF'), ...u32le(22), ...ascii('WEBP'), ...ascii('VP8X'), ...u32le(10), 0x10, 0, 0, 0, ...u24le(w - 1), ...u24le(h - 1)];

/** 真实的 1×1 图片（PNG、有损 WebP，以及 macOS sips 转出来的带 Exif、Photoshop 段的 JPEG）。 */
const REAL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const REAL_WEBP = 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=';
const REAL_JPEG =
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A7iiiiv8AQA+XP//Z';

/** 解析一张图，返回它的 inlineImage 和错误。 */
function one(url: string, alt = '截图') {
  const r = parse(`![${alt}](${url})`);
  const img = images(r)[0]!;
  return { r, img, inline: inlineImageOf(img), errors: problems(r, 'invalid_image') };
}

describe('内联图片：合格的', () => {
  it.each([
    ['真实 PNG', `data:image/png;base64,${REAL_PNG}`, 'image/png', 1, 1],
    ['真实 WebP（VP8）', `data:image/webp;base64,${REAL_WEBP}`, 'image/webp', 1, 1],
    ['真实 JPEG（带 Exif 段）', `data:image/jpeg;base64,${REAL_JPEG}`, 'image/jpeg', 1, 1],
    ['PNG 800×600', `data:image/png;base64,${b64(png(800, 600))}`, 'image/png', 800, 600],
    ['JPEG：两个大的 APP1 段、DHT、填充的 FF 之后才是 SOF0', `data:image/jpeg;base64,${b64(jpeg(1600, 900, { before: [...app1(60000), ...app1(30000), 0xff, ...dht] }))}`, 'image/jpeg', 1600, 900],
    ['JPEG 渐进式（SOF2）', `data:image/jpeg;base64,${b64(jpeg(640, 480, { sof: 0xc2 }))}`, 'image/jpeg', 640, 480],
    ['image/jpg 当作 jpeg', `data:image/jpg;base64,${b64(jpeg(10, 20))}`, 'image/jpeg', 10, 20],
    ['WebP VP8', `data:image/webp;base64,${b64(webpVp8(1200, 800))}`, 'image/webp', 1200, 800],
    ['WebP VP8L', `data:image/webp;base64,${b64(webpVp8l(5000, 3000))}`, 'image/webp', 5000, 3000],
    ['WebP VP8X', `data:image/webp;base64,${b64(webpVp8x(4000, 3000))}`, 'image/webp', 4000, 3000],
  ])('%s', (_, url, mime, width, height) => {
    const { errors, inline } = one(url);
    expect(errors).toEqual([]);
    expect(inline).toMatchObject({ mime, width, height });
    expect(inline!.src).toBe(`data:${mime};base64,${url.slice(url.indexOf(',') + 1)}`);
    expect(inline!.bytes).toBe(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').length);
  });

  it('src 用校验过的类型和 base64 重新拼：类型小写、去掉多余参数和空白、补齐 =', () => {
    const padded = b64([...png(3, 4), 0]);
    expect(padded.endsWith('==')).toBe(true);
    const data = padded.replace(/=+$/, '');
    const { errors, inline } = one(`<DATA:Image/PNG;name=a.png;BASE64,${data.slice(0, 10)} ${data.slice(10)}>`);
    expect(errors).toEqual([]);
    expect(inline!.src).toBe(`data:image/png;base64,${padded}`);
  });

  it('列表、表格、引用、脚注里的图片和引用式图片都校验；链接里的图片只显示成文字，不校验、不占像素额度', () => {
    const ok = `data:image/png;base64,${b64(png(2, 2))}`;
    const bad = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
    const body = [
      `- ![a](${ok}) 和 ![b](${bad})`,
      '',
      '| 列 |',
      '|---|',
      `| ![c](${ok}) ![d](${bad}) |`,
      '',
      `> ![e](${ok})`,
      `> ![f](${bad})`,
      '',
      `注[^1]`,
      '',
      `[^1]: ![g](${bad})`,
      '',
      `[![h](${ok})](https://example.com)`,
      '',
      '![i][ref]',
      '',
      `[ref]: ${ok}`,
    ].join('\n');
    const r = parse(body);
    expect(images(r).map((i) => [i.alt, !!inlineImageOf(i)])).toEqual([
      ['a', true],
      ['b', false],
      ['c', true],
      ['d', false],
      ['e', true],
      ['f', false],
      ['g', false],
      ['h', false],
      ['i', true],
    ]);
    expect(r.errors).toEqual([]);
    expect(problems(r, 'invalid_image').map((e) => [e.code, e.line])).toEqual([
      ['invalid_image', lineOf(body, '- ![a]')],
      ['invalid_image', lineOf(body, '| ![c]')],
      ['invalid_image', lineOf(body, '> ![f]')],
      ['invalid_image', lineOf(body, '[^1]: ')],
    ]);
  });

  it('外链图片、链接到 data 地址：不校验、不报错，也没有 inlineImage', () => {
    const r = parse('![外链](https://example.com/a.png) [链接](data:image/png;base64,AAAA)');
    expect(r.errors).toEqual([]);
    expect(images(r).map((i) => inlineImageOf(i))).toEqual([undefined]);
  });
});

describe('内联图片：不合格的给警告 invalid_image，不显示', () => {
  /** 一眼能认出来的数据：错误信息里不能出现它。 */
  const MARK = 'QkFTRTY0TUFSS0VS';

  function bad(url: string): BriefingIssue {
    const { errors, inline } = one(url);
    expect(inline).toBeUndefined();
    expect(errors).toHaveLength(1);
    const e = errors[0]!;
    expect(one(url).r.errors).toEqual([]);
    expect(e).toMatchObject({ code: 'invalid_image', line: lineOf(`![截图](${url})`, '![截图]'), docs: `${DOCS}#images` });
    expect(`${e.message}${e.hint}`).not.toContain(MARK);
    const comma = url.indexOf(',');
    if (comma >= 0) expect(`${e.message}${e.hint}`).not.toContain(url.slice(comma + 1, comma + 9));
    return e;
  }

  it('类型不对：gif、其他类型、没写类型；hint 说怎么改（image/svg+xml 按 ```svg 的规则校验，见 svg.test.ts）', () => {
    const svg = bad(`data:image/svg;base64,${MARK}`);
    expect(svg.message).toContain('类型是 image/svg，只支持 PNG、JPEG、WebP、SVG');
    expect(svg.hint).toContain('```svg');
    expect(bad(`data:image/gif;base64,${MARK}`).hint).toContain('PNG 截图');
    const bmp = bad(`data:image/bmp;base64,${MARK}`);
    expect(bmp.message).toContain('image/bmp');
    expect(bmp.hint).toContain('换成链接');
    expect(bad(`data:text/html;base64,${MARK}`).message).toContain('text/html');
    expect(bad(`data:;base64,${MARK}`).message).toContain('没有写明类型');
    expect(bad(`data:constructor;base64,${MARK}`).message).toContain('没有写明类型');
  });

  it('不是 base64、没有数据', () => {
    expect(bad('data:image/png,BASE64MARKER').message).toContain('没有用 base64 编码');
    expect(bad('data:image/png;base64').message).toContain('没有逗号');
  });

  it('base64 解不开：不在字母表里的字符、长度不对、= 的位置不对', () => {
    for (const data of [`${MARK}@@`, `${MARK}A`, `${MARK}A=`, `${MARK}AAA==`, `${MARK}-_`]) {
      expect(bad(`data:image/png;base64,${data}`).message).toContain('base64 数据解不开');
    }
  });

  it('内容和声明的类型对不上：message 写清楚，hint 给正确的 data 前缀', () => {
    const e = bad(`data:image/png;base64,${b64(jpeg(1, 1))}`);
    expect(e.message).toMatch(/^第 \d+ 行的内联图片声明的是 image\/png，内容是 JPEG（\d+ 字节）$/);
    expect(e.hint).toBe('把开头改成 data:image/jpeg;base64,');
    expect(bad(`data:image/webp;base64,${b64(png(1, 1))}`).hint).toBe('把开头改成 data:image/png;base64,');
    expect(bad(`data:image/jpeg;base64,${REAL_WEBP}`).hint).toBe('把开头改成 data:image/webp;base64,');
    const gif = bad(`data:image/png;base64,${b64([...ascii('GIF89a'), 1, 0, 1, 0])}`);
    expect(gif.message).toContain('内容是 GIF');
    expect(gif.hint).toContain('PNG 截图');
    const svg = bad(`data:image/png;base64,${b64(ascii('  <?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))}`);
    expect(svg.message).toContain('内容是 SVG');
    expect(bad(`data:image/png;base64,${MARK}`).message).toContain('声明的是 image/png，内容不是能识别的图片');
  });

  it('读不出宽高：文件头不完整、没有 SOF、宽或高为 0', () => {
    for (const bytes of [png(1, 1).slice(0, 20), png(0, 10), jpeg(0, 0).slice(0, 4), [0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9], webpVp8(5, 5).slice(0, 26)]) {
      const e = bad(`data:image/${bytes[0] === 0x89 ? 'png' : bytes[0] === 0xff ? 'jpeg' : 'webp'};base64,${b64(bytes)}`);
      expect(e.message).toContain('读不出宽高');
      expect(e.hint).toContain('1600');
    }
  });

  it('像素太大：宽或高超过 8192，或总像素超过 4096×4096；hint 给缩小的办法', () => {
    const e = bad(`data:image/png;base64,${b64(png(8193, 10))}`);
    expect(e.message).toContain('8193×10 像素');
    expect(e.hint).toContain('1600');
    bad(`data:image/png;base64,${b64(png(10, 8193))}`);
    bad(`data:image/png;base64,${b64(png(4097, 4097))}`);
    bad(`data:image/png;base64,${b64(png(8192, 2049))}`);
    expect(one(`data:image/png;base64,${b64(png(8192, 2048))}`).errors).toEqual([]);
    expect(one(`data:image/png;base64,${b64(png(4096, 4096))}`).errors).toEqual([]);
  });
});

describe('内联图片：解码炸弹和动图', () => {
  it('JPEG：段标记是 00（解码器会逐字节找下一个标记）、有两个 SOF、到图像数据之前没有 SOF：都当作读不出', () => {
    const sof = (w: number, h: number) => [0xff, 0xc0, ...u16be(11), 8, ...u16be(h), ...u16be(w), 1, 1, 0x11, 0];
    const sos = [0xff, 0xda, ...u16be(8), 1, 1, 0, 0, 63, 0, 0x11, 0x22, 0xff, 0xd9];
    const ok = [0xff, 0xd8, ...sof(16, 16), ...sos];
    expect(one(`data:image/jpeg;base64,${b64(ok)}`).inline).toMatchObject({ width: 16, height: 16 });
    // 假段：FF 00 后面跟一个「长度」，校验器把它当段跳过，后面再藏一个真的大 SOF
    const smuggled = [0xff, 0xd8, 0xff, 0x00, 0x00, 0x06, 0xff, 0xfe, 0x00, 0x0f, ...sof(16, 16), ...sof(12000, 12000), ...sos];
    expect(one(`data:image/jpeg;base64,${b64(smuggled)}`).errors[0]!.message).toContain('读不出宽高');
    const twoSof = [0xff, 0xd8, ...sof(16, 16), ...sof(12000, 12000), ...sos];
    expect(one(`data:image/jpeg;base64,${b64(twoSof)}`).errors[0]!.message).toContain('读不出宽高');
    const reserved = [0xff, 0xd8, 0xff, 0x80, ...u16be(4), 0, 0, ...sof(16, 16), ...sos];
    expect(one(`data:image/jpeg;base64,${b64(reserved)}`).errors[0]!.message).toContain('读不出宽高');
  });

  it('动图：APNG（IDAT 之前有 acTL）、动画 WebP（VP8X 的动画位）给警告、不显示', () => {
    const chunk = (type: string, data: number[]) => [...u32be(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
    const apng = [...png(4, 4), ...chunk('acTL', [0, 0, 0, 2, 0, 0, 0, 0]), ...chunk('IDAT', [1, 2, 3])];
    expect(one(`data:image/png;base64,${b64(apng)}`).errors[0]!.message).toContain('是动图');
    const still = [...png(4, 4), ...chunk('IDAT', [1, 2, 3]), ...chunk('acTL', [0, 0, 0, 2, 0, 0, 0, 0])];
    expect(one(`data:image/png;base64,${b64(still)}`).inline).toMatchObject({ width: 4, height: 4 });
    const anim = webpVp8x(64, 64);
    anim[20] = 0x12;
    expect(one(`data:image/webp;base64,${b64(anim)}`).errors[0]!.message).toContain('是动图');
    expect(one(`data:image/webp;base64,${b64(webpVp8x(64, 64))}`).inline).toMatchObject({ width: 64, height: 64 });
  });

  it('一页里的内联图片加起来最多约 6700 万像素：放不下的给警告、不显示', () => {
    const big = `![大](data:image/png;base64,${b64(png(4096, 4096))})`;
    const r = parse(Array.from({ length: 5 }, () => big).join('\n\n'));
    expect(images(r).map((i) => !!inlineImageOf(i))).toEqual([true, true, true, true, false]);
    expect(problems(r, 'invalid_image')).toMatchObject([{ message: expect.stringContaining('加起来不能超过约 6700 万像素') }]);
  });
});

describe('超过 1 MiB：too_large 带内联图片的统计', () => {
  it('写明张数、合计大小、最大的一张在第几行（line 指向它），hint 给压缩、缩小、裁剪、换链接、拆页；不带 base64', () => {
    const big = `data:image/png;base64,${'QUJD'.repeat(200_000)}`;
    const small = `data:image/jpeg;base64,${'QUJD'.repeat(10_000)}`;
    const body = [`![小](${small})`, '', '正文', '', `![大](${big})`, '', 'x'.repeat(250_000)].join('\n');
    const source = `${FM}${SECTIONS}\n${body}\n`;
    expect(source.length).toBeGreaterThan(MAX_SOURCE_BYTES);
    const r = parseBriefing(source, { docsUrl: DOCS });
    expect(r.ok).toBe(false);
    expect(r.blocks).toEqual([]);
    expect(r.errors).toHaveLength(1);
    const e = r.errors[0]!;
    expect(e).toMatchObject({ code: 'too_large', line: lineOf(body, '![大]'), docs: `${DOCS}#images` });
    expect(e.message).toContain(`内联图片 2 张，合计 ${formatBytes(big.length + small.length)}，最大的一张在第 ${lineOf(body, '![大]')} 行（${formatBytes(big.length)}）`);
    for (const word of ['WebP', '1600', '裁剪', '链接', '拆']) expect(e.hint).toContain(word);
    expect(JSON.stringify(e)).not.toContain('QUJD');
  });

  it('没有内联图片时照旧', () => {
    const r = parseBriefing(`${FM}${'a'.repeat(MAX_SOURCE_BYTES)}`, { docsUrl: DOCS });
    expect(r.errors).toEqual([expect.objectContaining({ code: 'too_large', docs: `${DOCS}#format` })]);
    expect(r.errors[0]!.line).toBeUndefined();
  });

  it('inlineImageStats：只扫原文，不解析 Markdown', () => {
    expect(inlineImageStats('没有图片')).toEqual({ count: 0, bytes: 0, largest: null });
    const s = 'a\n![x](data:image/png;base64,AAAA)\r\nb\n![y](DATA:IMAGE/WEBP;base64,AAAAAAAA) ![z](data:image/jpeg;base64,AA)';
    expect(inlineImageStats(s)).toEqual({ count: 3, bytes: 26 + 31 + 25, largest: { line: 4, bytes: 31 } });
  });

  it('formatBytes', () => {
    expect([formatBytes(900), formatBytes(3 * 1024 + 300), formatBytes(820 * 1024), formatBytes(1.5 * 1024 * 1024)]).toEqual(['900 字节', '3.3 KB', '820 KB', '1.50 MB']);
  });
});

/* ---------------- 方案和汇报都能用 ---------------- */

describe('方案和汇报都能用关键数字、折叠块、内联图片', () => {
  const body = [
    '```metrics',
    '改动文件: 42',
    '```',
    '',
    '> [!DETAILS] 过程日志',
    '> 内容',
    '',
    `![截图](data:image/png;base64,${REAL_PNG})`,
  ].join('\n');

  it('方案：没有错误和警告', () => {
    const r = parse(body);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.blocks.filter((b) => b.metrics || b.details).length).toBe(2);
  });

  it('汇报：没有错误和警告', () => {
    const source = `---\ntitle: t\nsummary: s\ntype: report\n---\n\n## 做了什么\n完成。\n\n## 结果\n${body}\n\n## 下一步\n没有。\n`;
    const r = parseBriefing(source);
    expect(codes(r.errors)).toEqual([]);
    expect(codes(r.warnings)).toEqual([]);
  });
});

describe('折叠块标题的长度', () => {
  it('最多 200 个字，按码点截，不会截出半个 emoji', () => {
    const r = parse(`> [!DETAILS] ${'a'.repeat(199)}😀😀\n> 内容`);
    const title = r.blocks.at(-1)!.details!.title;
    expect([...title]).toHaveLength(200);
    expect(title.endsWith('😀')).toBe(true);
    expect(title.isWellFormed()).toBe(true);
  });
});
