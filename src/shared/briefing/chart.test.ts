/**
 * ```chart 代码块：两种数据写法、五种类型、各种上限；写错只给 invalid_chart 警告，按普通代码块显示。
 */
import { describe, expect, it } from 'vitest';
import { CHART_MAX_BARS, CHART_MAX_GROUPED_BARS, CHART_MAX_POINTS, CHART_MAX_SERIES, CHART_MAX_SLICES } from './chart';
import { parseBriefing } from './parse';
import type { BriefingBlock, BriefingIssue, ChartSpec, ParsedBriefing } from './types';
import { isVisualBlock } from './visual';

const DOCS = 'https://briefing.example.com/agent-guide.md';
const FM = '---\ntitle: 标题\nsummary: 摘要\n---\n\n';
const PAGE_LEVEL = ['missing_section', 'empty_body', 'long_page', 'long_lead', 'many_decisions', 'no_visual'];

function parse(yaml: string): ParsedBriefing {
  return parseBriefing(`${FM}\`\`\`chart\n${yaml}\n\`\`\`\n`, { docsUrl: DOCS });
}
const last = (r: ParsedBriefing): BriefingBlock => r.blocks.at(-1)!;
const blockWarnings = (r: ParsedBriefing) => r.warnings.filter((w) => !PAGE_LEVEL.includes(w.code));
const chartOf = (yaml: string): ChartSpec => {
  const r = parse(yaml);
  expect(blockWarnings(r), yaml).toEqual([]);
  return last(r).chart!;
};

/** 写错：只有 invalid_chart 警告（指向 #chart），不设 block.chart。返回第一条。 */
function bad(yaml: string): BriefingIssue {
  const r = parse(yaml);
  expect(last(r).chart, yaml).toBeUndefined();
  expect(isVisualBlock(last(r))).toBe(false);
  const w = r.warnings.filter((x) => x.code === 'invalid_chart');
  expect(w.length, yaml).toBeGreaterThan(0);
  expect(w[0]!.docs).toBe(`${DOCS}#chart`);
  expect(w[0]!.message).toMatch(/按普通代码块显示$/);
  return w[0]!;
}

const nums = (n: number) => `[${Array.from({ length: n }, (_, i) => i + 1).join(', ')}]`;
const cats = (n: number) => `[${Array.from({ length: n }, (_, i) => `c${i + 1}`).join(', ')}]`;

describe('```chart：合格的', () => {
  it('单系列简写 data：默认柱状图，类别按书写顺序，系列没有名称；算图', () => {
    const r = parse('data: { 周一: 12, 周二: 18.5, 周三: -3 }');
    expect(blockWarnings(r)).toEqual([]);
    expect(last(r).chart).toEqual({
      type: 'bar',
      title: null,
      unit: null,
      note: null,
      stacked: false,
      horizontal: false,
      categories: ['周一', '周二', '周三'],
      series: [{ name: '', values: [12, 18.5, -3] }],
    });
    expect(isVisualBlock(last(r))).toBe(true);
  });

  it('多系列 x + series，带 title、unit、note、stacked', () => {
    const c = chartOf(['type: bar', 'title: 每周发布次数', 'unit: 次', 'note: 数据来自发布记录', 'stacked: true', 'x: [W1, W2]', 'series:', '  - { name: 前端, data: [3, 4] }', '  - { name: 后端, data: [2, 0] }'].join('\n'));
    expect(c).toMatchObject({ type: 'bar', title: '每周发布次数', unit: '次', note: '数据来自发布记录', stacked: true, categories: ['W1', 'W2'] });
    expect(c.series).toEqual([
      { name: '前端', values: [3, 4] },
      { name: '后端', values: [2, 0] },
    ]);
  });

  it('五种类型都认（不区分大小写）；横向柱状图；数字类别按原文', () => {
    for (const t of ['bar', 'line', 'area', 'pie', 'donut', 'LINE']) expect(chartOf(`type: ${t}\ndata: { a: 1, b: 2 }`).type).toBe(t.toLowerCase());
    expect(chartOf('horizontal: true\ndata: { a: 1 }').horizontal).toBe(true);
    expect(chartOf('type: line\nx: [2024, 2025]\nseries:\n  - { data: [1, 2] }').categories).toEqual(['2024', '2025']);
  });

  it('stacked 写在折线、饼图上，horizontal 写在非柱状图上：给 ignored_field 提醒，照常画', () => {
    const r = parse('type: line\nstacked: true\nhorizontal: true\ndata: { a: 1, b: 2 }');
    expect(last(r).chart).toMatchObject({ type: 'line', stacked: false, horizontal: false });
    expect(blockWarnings(r).map((w) => [w.code, w.field])).toEqual([
      ['ignored_field', 'stacked'],
      ['ignored_field', 'horizontal'],
    ]);
  });

  it('不认识的字段给 unknown_field，照常画', () => {
    const r = parse('colour: red\ndata: { a: 1 }');
    expect(last(r).chart).toBeDefined();
    expect(blockWarnings(r).map((w) => [w.code, w.field, w.docs])).toEqual([['unknown_field', 'colour', `${DOCS}#chart`]]);
  });

  it('上限以内都能画：8 个系列、30 个柱子、60 个点、8 块饼', () => {
    const series = Array.from({ length: CHART_MAX_SERIES }, (_, i) => `  - { name: s${i}, data: [1, 2] }`).join('\n');
    expect(chartOf(`type: line\nx: [a, b]\nseries:\n${series}`).series).toHaveLength(CHART_MAX_SERIES);
    expect(chartOf(`x: ${cats(CHART_MAX_BARS)}\nseries:\n  - { data: ${nums(CHART_MAX_BARS)} }`).categories).toHaveLength(CHART_MAX_BARS);
    expect(chartOf(`type: area\nx: ${cats(CHART_MAX_POINTS)}\nseries:\n  - { data: ${nums(CHART_MAX_POINTS)} }`).categories).toHaveLength(CHART_MAX_POINTS);
    const slices = Array.from({ length: CHART_MAX_SLICES }, (_, i) => `s${i}: ${i}`).join(', ');
    expect(chartOf(`type: pie\ndata: { ${slices} }`).categories).toHaveLength(CHART_MAX_SLICES);
  });
});

describe('```chart：不合格的给 invalid_chart 警告', () => {
  it('YAML 写错、空的、不是字段形式', () => {
    expect(bad('data: { a: 1').message).toContain('YAML');
    expect(bad('').message).toContain('是空的');
    expect(bad('- 1\n- 2').message).toContain('字段: 值');
  });

  it('type 写错；stacked、horizontal 不是布尔值', () => {
    expect(bad('type: radar\ndata: { a: 1 }')).toMatchObject({ field: 'type' });
    expect(bad('stacked: yes\ndata: { a: 1 }')).toMatchObject({ field: 'stacked' });
  });

  it('数据：缺少、两种写法都写了、x 和 series 只写了一种、数量对不上、不是有限数字', () => {
    expect(bad('title: 空的').message).toContain('缺少数据');
    expect(bad('data: { a: 1 }\nx: [a]\nseries:\n  - { data: [1] }').message).toContain('只能写一种');
    expect(bad('x: [a, b]').message).toContain('缺少 series');
    expect(bad('series:\n  - { data: [1] }').message).toContain('缺少 x');
    expect(bad('x: [a, b]\nseries:\n  - { data: [1] }').message).toContain('要一样多');
    expect(bad('data: { a: "12" }').message).toContain('要是数字');
    expect(bad('data: { a: 12% }').message).toContain('要是数字');
    expect(bad('data: { a: .inf }').message).toContain('要是数字');
    expect(bad('data: { a: .nan }').message).toContain('要是数字');
    expect(bad('data: { a: }').message).toContain('空的');
    expect(bad('data: [1, 2]').message).toContain('名称: 数值');
  });

  it('多系列：缺 name、name 重复、系列写法不对', () => {
    expect(bad('x: [a]\nseries:\n  - { data: [1] }\n  - { data: [2] }').message).toContain('缺少 name');
    expect(bad('x: [a]\nseries:\n  - { name: s, data: [1] }\n  - { name: s, data: [2] }').message).toContain('写了两次');
    expect(bad('x: [a]\nseries: [1, 2]').message).toContain('{ name, data');
  });

  it('超上限：系列、柱子、点、分组柱子总数、饼图块数（行号指到第一个超出的）', () => {
    const series = Array.from({ length: CHART_MAX_SERIES + 1 }, (_, i) => `  - { name: s${i}, data: [1] }`).join('\n');
    expect(bad(`x: [a]\nseries:\n${series}`).message).toContain(`最多 ${CHART_MAX_SERIES} 个系列`);
    expect(bad(`x: ${cats(CHART_MAX_BARS + 1)}\nseries:\n  - { data: ${nums(CHART_MAX_BARS + 1)} }`).message).toContain(`最多 ${CHART_MAX_BARS} 个类别`);
    expect(bad(`type: line\nx: ${cats(CHART_MAX_POINTS + 1)}\nseries:\n  - { data: ${nums(CHART_MAX_POINTS + 1)} }`).message).toContain(`最多 ${CHART_MAX_POINTS} 个点`);
    const grouped = Array.from({ length: 3 }, (_, i) => `  - { name: s${i}, data: ${nums(21)} }`).join('\n');
    expect(bad(`x: ${cats(21)}\nseries:\n${grouped}`).message).toContain(`最多 ${CHART_MAX_GROUPED_BARS} 根柱子`);
    // 堆叠时不受分组上限限制
    expect(chartOf(`stacked: true\nx: ${cats(21)}\nseries:\n${grouped}`).series).toHaveLength(3);
    const slices = Array.from({ length: CHART_MAX_SLICES + 1 }, (_, i) => `s${i}: 1`).join('\n  ');
    const w = bad(`type: pie\ndata:\n  ${slices}`);
    expect(w.message).toContain(`最多 ${CHART_MAX_SLICES} 块`);
    // 围栏第 6 行，type 第 7 行，data 第 8 行，第 9 块在第 17 行
    expect(w.line).toBe(17);
  });

  it('饼图：多个系列、负数、加起来是 0、名称重复', () => {
    expect(bad('type: pie\nx: [a]\nseries:\n  - { name: s, data: [1] }\n  - { name: t, data: [2] }').message).toContain('只能有一个系列');
    expect(bad('type: donut\ndata: { a: 3, b: -1 }').message).toContain('不能有负数');
    expect(bad('type: pie\ndata: { a: 0, b: 0 }').message).toContain('加起来是 0');
    expect(bad('type: pie\nx: [a, a]\nseries:\n  - { data: [1, 2] }').message).toContain('写了两次');
  });

  it('堆叠图不能有负数；文字太长', () => {
    expect(bad('stacked: true\nx: [a]\nseries:\n  - { name: s, data: [-1] }').message).toContain('堆叠图不能有负数');
    expect(bad(`title: ${'长'.repeat(61)}\ndata: { a: 1 }`)).toMatchObject({ field: 'title' });
    expect(bad(`data: { ${'名'.repeat(25)}: 1 }`).message).toContain('超过了 24 字');
  });
});
