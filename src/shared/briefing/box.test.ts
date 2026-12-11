/**
 * 盒子（```html-box、```mermaid、```echarts）的发布校验：围栏后面的 height= 和图注、echarts 的内容是 JSON 对象、
 * 一页最多 12 个。写错的给警告（invalid_box、invalid_echarts），按普通代码块显示，不算图。
 */
import { describe, expect, it } from 'vitest';
import { BOX_HEIGHT_MAX, BOX_HEIGHT_MIN, BOX_MAX_PER_PAGE } from './box';
import { parseBriefing } from './parse';
import type { BriefingBlock, ParsedBriefing } from './types';
import { isVisualBlock } from './visual';

const DOCS = 'https://briefing.example.com/agent-guide.md';
const FM = '---\ntitle: 标题\nsummary: 摘要\n---\n\n';
const PAGE_LEVEL = ['missing_section', 'empty_body', 'long_page', 'long_lead', 'many_decisions', 'no_visual'];

function parse(body: string): ParsedBriefing {
  return parseBriefing(`${FM}${body}\n`, { docsUrl: DOCS });
}
const fence = (lang: string, content: string, meta = '') => `\`\`\`${lang}${meta ? ` ${meta}` : ''}\n${content}\n\`\`\``;
const last = (r: ParsedBriefing): BriefingBlock => r.blocks.at(-1)!;
const blockWarnings = (r: ParsedBriefing) => r.warnings.filter((w) => !PAGE_LEVEL.includes(w.code));

describe('三种盒子：写对了的', () => {
  it('html-box、mermaid、echarts 都设 block.box（种类、高度、图注），不报警告，算图；语言名不分大小写', () => {
    const cases: [string, string, string][] = [
      ['html-box', '<p>你好</p>', 'html'],
      ['HTML-Box', '<p>你好</p>', 'html'],
      ['mermaid', 'graph LR\n  A --> B', 'mermaid'],
      ['Mermaid', 'graph LR\n  A --> B', 'mermaid'],
      ['echarts', '{"series": []}', 'echarts'],
    ];
    for (const [lang, content, kind] of cases) {
      const r = parse(fence(lang, content));
      expect(blockWarnings(r), lang).toEqual([]);
      expect(last(r).box, lang).toEqual({ kind, height: null, caption: null });
      expect(isVisualBlock(last(r)), lang).toBe(true);
      // 内容仍在 code 节点上（服务器从这里取）
      expect(last(r).node).toMatchObject({ type: 'code', value: content });
    }
  });

  it('围栏后面：height=数字（前后都行）和图注', () => {
    expect(last(parse(fence('html-box', '<p>x</p>', 'height=420 每 4 小时的消息量'))).box).toEqual({ kind: 'html', height: 420, caption: '每 4 小时的消息量' });
    expect(last(parse(fence('echarts', '{}', '消息量 height=300'))).box).toEqual({ kind: 'echarts', height: 300, caption: '消息量' });
    expect(last(parse(fence('mermaid', 'graph LR\nA-->B', `height=${BOX_HEIGHT_MIN}`))).box).toEqual({ kind: 'mermaid', height: BOX_HEIGHT_MIN, caption: null });
    expect(last(parse(fence('mermaid', 'graph LR\nA-->B', `height=${BOX_HEIGHT_MAX}`))).box?.height).toBe(BOX_HEIGHT_MAX);
  });

  it('```html 仍是普通代码块；放在列表里的不是盒子', () => {
    const r = parse(`${fence('html', '<p>x</p>')}\n\n- 一项\n\n  ${fence('html-box', '<p>x</p>').replace(/\n/g, '\n  ')}`);
    expect(r.blocks.map((b) => b.box)).toEqual([undefined, undefined]);
    expect(blockWarnings(r)).toEqual([]);
  });
});

describe('三种盒子：写错的按普通代码块显示', () => {
  const failed = (r: ParsedBriefing, code = 'invalid_box') => {
    expect(last(r).box).toBeUndefined();
    expect(isVisualBlock(last(r))).toBe(false);
    const w = blockWarnings(r);
    expect(w.map((x) => x.code)).toEqual([code]);
    expect(w[0]!.message).toMatch(/按普通代码块显示$/);
    return w[0]!;
  };

  it('height 不是整数、超出范围、写了两个：invalid_box，field 是 height，指向围栏所在行', () => {
    for (const meta of ['height=abc', 'height=', `height=${BOX_HEIGHT_MIN - 1}`, `height=${BOX_HEIGHT_MAX + 1}`, 'height=42.5', 'height=300 height=400', 'height=-5']) {
      const w = failed(parse(fence('html-box', '<p>x</p>', meta)));
      expect(w, meta).toMatchObject({ field: 'height', line: 6, docs: `${DOCS}#html-box` });
    }
  });

  it('图注有控制字符或超过 120 字：invalid_box，field 是 caption', () => {
    expect(failed(parse(fence('mermaid', 'graph LR\nA-->B', `${'长'.repeat(121)}`)))).toMatchObject({ field: 'caption', docs: `${DOCS}#mermaid` });
    expect(failed(parse(fence('echarts', '{}', '图‮注')))).toMatchObject({ field: 'caption', docs: `${DOCS}#echarts` });
  });

  it('内容是空的：invalid_box', () => {
    failed(parse(fence('html-box', '  ')));
    failed(parse(fence('mermaid', '')));
  });

  it('echarts 不是合法 JSON、不是对象：invalid_echarts，行号指到出错的那一行', () => {
    const bad = failed(parse(fence('echarts', '{\n  "title": {"text": "x"},\n  series: []\n}')), 'invalid_echarts');
    expect(bad.docs).toBe(`${DOCS}#echarts`);
    expect(bad.line).toBe(9);
    for (const content of ['[1, 2]', 'null', '"x"', '42', "{ title: 'x' }", '{"a": 1,}']) failed(parse(fence('echarts', content)), 'invalid_echarts');
  });

  it(`一页最多 ${BOX_MAX_PER_PAGE} 个盒子（三种合计）：第 ${BOX_MAX_PER_PAGE + 1} 个起 invalid_box；写错的不占名额`, () => {
    const kinds = ['html-box', 'mermaid', 'echarts'];
    const good = Array.from({ length: BOX_MAX_PER_PAGE }, (_, i) => fence(kinds[i % 3]!, kinds[i % 3] === 'echarts' ? '{}' : 'graph LR\nA-->B'));
    const r = parse([fence('echarts', 'oops'), ...good, fence('html-box', '<p>13</p>')].join('\n\n'));
    expect(r.blocks.filter((b) => b.box).length).toBe(BOX_MAX_PER_PAGE);
    expect(r.blocks[0]!.box).toBeUndefined();
    expect(last(r).box).toBeUndefined();
    const w = blockWarnings(r);
    expect(w.map((x) => x.code)).toEqual(['invalid_echarts', 'invalid_box']);
    expect(w[1]).toMatchObject({ line: last(r).line, docs: `${DOCS}#html-box` });
    expect(w[1]!.message).toContain(`第 ${BOX_MAX_PER_PAGE + 1} 个`);
  });
});
