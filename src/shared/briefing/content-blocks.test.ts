/**
 * 正文内容块：关键数字（```metrics）、折叠块（> [!DETAILS] 标题）的解析和校验。
 */
import { toString } from 'mdast-util-to-string';
import { describe, expect, it } from 'vitest';
import { parseBriefing } from './parse';
import type { BriefingBlock, BriefingIssue, ParsedBriefing } from './types';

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
const codes = (issues: BriefingIssue[]) => issues.map((i) => i.code);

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

  it('YAML 写错：invalid_metrics，行号是整份文件的行号，带 docs #metrics，不设 block.metrics', () => {
    const body = ['```metrics', '改动文件: 42', '测试: a: b', '```'].join('\n');
    const r = parse(body);
    expect(r.ok).toBe(false);
    expect(r.errors).toMatchObject([{ code: 'invalid_metrics', line: lineOf(body, '测试: a: b'), docs: `${DOCS}#metrics` }]);
    expect(r.errors[0]!.hint).toContain('名称: 数值');
    expect(last(r).metrics).toBeUndefined();
    expect(last(r).node).toMatchObject({ type: 'code', lang: 'metrics' });
  });

  it('空的、写成一段文字、写成标量列表都报错', () => {
    const empty = parse('```metrics\n```');
    expect(empty.errors).toMatchObject([{ code: 'invalid_metrics', message: expect.stringContaining('是空的') }]);
    const text = parse('```metrics\n改动了 42 个文件\n```');
    expect(text.errors).toMatchObject([{ code: 'invalid_metrics', message: expect.stringContaining('名称: 数值') }]);
    const list = parse('```metrics\n- 42\n- { label: a, value: 1 }\n```');
    expect(list.errors).toMatchObject([{ code: 'invalid_metrics', message: '关键数字第 1 项要写成 { label, value, detail }' }]);
    expect(parse('```metrics\n[]\n```').errors).toMatchObject([{ code: 'invalid_metrics', message: expect.stringContaining('是空的') }]);
  });

  it('缺数值、数值写成列表、值里的 # 被当成注释：field=value，指向那一行', () => {
    const body = ['```metrics', '测试:', '耗时: [1, 2]', '问题: #12', '```'].join('\n');
    const r = parse(body);
    expect(r.errors.map((e) => [e.field, e.line, e.message])).toEqual([
      ['value', lineOf(body, '测试:'), '「测试」缺少数值'],
      ['value', lineOf(body, '耗时:'), '「耗时」的数值要写成一行文字'],
      ['value', lineOf(body, '问题:'), '「问题」缺少数值'],
    ]);
    expect(r.errors[2]!.hint).toContain('#');
  });

  it('长度：label ≤ 30、value ≤ 30、detail ≤ 60 字（按字符数）', () => {
    const ok = parse(`\`\`\`metrics\n- { label: ${'名'.repeat(30)}, value: ${'值'.repeat(30)}, detail: ${'说'.repeat(60)} }\n\`\`\``);
    expect(ok.errors).toEqual([]);
    const body = `\`\`\`metrics\n- { label: ${'名'.repeat(31)}, value: ${'值'.repeat(31)}, detail: ${'说'.repeat(61)} }\n\`\`\``;
    const r = parse(body);
    expect(r.errors.map((e) => [e.field, e.message])).toEqual([
      ['label', '关键数字第 1 项的 label 有 31 个字，超过了 30 字'],
      ['value', '关键数字第 1 项的数值有 31 个字，超过了 30 字'],
      ['detail', '关键数字第 1 项的 detail 有 61 个字，超过了 60 字'],
    ]);
    const short = parse(`\`\`\`metrics\n${'名'.repeat(31)}: 1\n\`\`\``);
    expect(short.errors).toMatchObject([{ field: 'label', message: expect.stringContaining('…」的名称有 31 个字') }]);
  });

  it('单行纯文本：换行和控制字符报错', () => {
    const body = ['```metrics', '说明: |', '  第一行', '  第二行', '"响\\a铃": 1', '```'].join('\n');
    const r = parse(body);
    expect(r.errors.map((e) => [e.field, e.message])).toEqual([
      ['value', '「说明」的数值含有不允许的字符 U+000A（换行）'],
      ['label', '「响 铃」的名称含有不允许的字符 U+0007（控制字符）'],
    ]);
  });

  it('1–12 项：第 13 项所在行报错', () => {
    const items = Array.from({ length: 13 }, (_, i) => `指标${i + 1}: ${i}`);
    const body = ['```metrics', ...items, '```'].join('\n');
    const r = parse(body);
    expect(r.errors).toMatchObject([{ code: 'invalid_metrics', message: '关键数字最多 12 项，现在有 13 项', line: lineOf(body, '指标13:') }]);
    expect(parse(['```metrics', ...items.slice(0, 12), '```'].join('\n')).errors).toEqual([]);
  });

  it('完整写法：缺 label、缺 value，未知字段只警告；同一块里的错误一次列出', () => {
    const body = ['```metrics', '- { value: 1 }', '- { label: b }', '- { label: c, value: 3, unit: 个 }', '```'].join('\n');
    const r = parse(body);
    expect(r.errors.map((e) => [e.field, e.message])).toEqual([
      ['label', '关键数字第 1 项缺少 label'],
      ['value', '关键数字第 2 项缺少 value'],
    ]);
    expect(r.warnings).toMatchObject([{ code: 'unknown_field', field: 'unit', line: lineOf(body, 'unit'), docs: `${DOCS}#metrics` }]);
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

/* ---------------- 方案和汇报都能用 ---------------- */

describe('方案和汇报都能用关键数字、折叠块', () => {
  const body = [
    '```metrics',
    '改动文件: 42',
    '```',
    '',
    '> [!DETAILS] 过程日志',
    '> 内容',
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
