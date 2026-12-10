/**
 * 图块排版的纯计算：刻度、数值范围、横轴标签的间隔、文字折行，链路图的分层、占位点、回头的边、方向。
 */
import { describe, expect, it } from 'vitest';
import type { ChartSpec, FlowSpec } from '../../../shared/briefing/types';
import { arcPath, barPath, labelEvery, niceTicks, valueDomain } from './chart-layout';
import { buildGraph, layoutFlow } from './flow-layout';
import { formatCompact, textWidth, tickFormatter, truncate, withUnit, wrapText } from './measure';

const chart = (over: Partial<ChartSpec>): ChartSpec => ({
  type: 'bar',
  title: null,
  unit: null,
  note: null,
  stacked: false,
  horizontal: false,
  categories: ['a', 'b'],
  series: [{ name: '', values: [1, 2] }],
  ...over,
});

const flow = (nodes: string[], edges: [string, string][] | null, over: Partial<FlowSpec> = {}): FlowSpec => ({
  title: null,
  direction: 'right',
  animate: true,
  nodes: nodes.map((id) => ({ id, label: id, note: null, state: null })),
  edges: (edges ?? nodes.slice(1).map((id, i) => [nodes[i]!, id] as [string, string])).map(([from, to]) => ({ from, to, label: null, state: null })),
  ...over,
});

describe('刻度和数值范围', () => {
  it('刻度取 1、2、2.5、5 × 10^n，覆盖数据范围', () => {
    expect(niceTicks(0, 18, 5).values).toEqual([0, 5, 10, 15, 20]);
    expect(niceTicks(0, 1234, 5).values).toEqual([0, 250, 500, 750, 1000, 1250]);
    expect(niceTicks(-3, 7, 4).values).toEqual([-5, -2.5, 0, 2.5, 5, 7.5]);
    expect(niceTicks(0.1, 0.35, 5).values).toEqual([0.1, 0.15, 0.2, 0.25, 0.3, 0.35]);
    // 只有一个值也能画
    expect(niceTicks(0, 0, 4).values).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(niceTicks(5, 5, 4).max).toBeGreaterThan(5);
  });

  it('柱状图、面积图从 0 开始；堆叠按合计；折线离 0 远时不带 0', () => {
    expect(valueDomain(chart({ series: [{ name: '', values: [5, 8] }] }))).toEqual([0, 8]);
    expect(valueDomain(chart({ stacked: true, series: [{ name: 'a', values: [1, 2] }, { name: 'b', values: [3, 4] }] }))).toEqual([0, 6]);
    expect(valueDomain(chart({ type: 'line', series: [{ name: '', values: [95, 99] }] }))).toEqual([95, 99]);
    expect(valueDomain(chart({ type: 'line', series: [{ name: '', values: [3, 9] }] }))).toEqual([0, 9]);
    expect(valueDomain(chart({ series: [{ name: '', values: [-2, 3] }] }))).toEqual([-2, 3]);
  });

  it('刻度的写法：按间隔定小数位，一万以上用「万」', () => {
    expect([0, 0.25, 0.5].map(tickFormatter(0.25, 0.5))).toEqual(['0', '0.25', '0.5']);
    expect([0, 20000, 40000].map(tickFormatter(20000, 40000))).toEqual(['0', '2万', '4万']);
    expect([0, 5000, 15000].map(tickFormatter(5000, 15000))).toEqual(['0', '0.5万', '1.5万']);
    expect(formatCompact(123456789)).toBe('1.23亿');
    expect(withUnit('12', '%')).toBe('12%');
    expect(withUnit('12', 'ms')).toBe('12 ms');
    expect(withUnit('12', '次')).toBe('12次');
  });

  it('横轴标签放不下时隔几个显示一个', () => {
    expect(labelEvery(60, 30)).toEqual({ every: 1, maxWidth: 52 });
    expect(labelEvery(10, 30)).toEqual({ every: 4, maxWidth: 32 });
  });

  it('柱子和饼图的路径', () => {
    expect(barPath(0, 0, 10, 20, 4, 'top')).toMatch(/^M0,20V4Q0,0 4,0H6Q10,0 10,4V20Z$/);
    expect(barPath(0, 0, 10, 0.5, 0, 'top')).toBe('M0,0h10v0.5h-10Z');
    expect(arcPath(50, 50, 40, 0, 0, Math.PI)).toBe('M50,50L50,10A40,40 0 0 1 50,90Z');
    // 整圈：两个半圆
    expect(arcPath(50, 50, 40, 20, 0, Math.PI * 2).match(/A/g)).toHaveLength(4);
  });
});

describe('文字估算', () => {
  it('中文按一个字号宽，英文窄一些；截断加「…」', () => {
    expect(textWidth('中文', 12)).toBe(24);
    expect(textWidth('ab', 10)).toBeLessThan(textWidth('中文', 10));
    expect(truncate('一二三四五六七八', 60, 12)).toBe('一二三四…');
    expect(truncate('短', 60, 12)).toBe('短');
  });

  it('折行：中文按字断，英文按单词断，太长的单词从中间断，超过行数的截断', () => {
    expect(wrapText('一二三四五六', 36, 12)).toEqual(['一二三', '四五六']);
    expect(wrapText('hello world again', 70, 12)).toEqual(['hello', 'world', 'again']);
    expect(wrapText('abcdefghijklmnopqrstuvwxyz', 60, 12, 5).every((l) => textWidth(l, 12) <= 60)).toBe(true);
    const lines = wrapText('一二三四五六七八九十一二三四五六七八九十', 36, 12, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]!.endsWith('…')).toBe(true);
  });
});

describe('链路图排版', () => {
  it('一条链：每个节点一层，从左到右；连线都不回头', () => {
    const g = buildGraph(flow(['a', 'b', 'c', 'd'], null));
    expect(g.layers.map((l) => l.length)).toEqual([1, 1, 1, 1]);
    expect(g.back.size).toBe(0);
    const l = layoutFlow(flow(['a', 'b', 'c', 'd'], null), 680);
    expect(l.dir).toBe('right');
    const xs = l.boxes.map((b) => b.x);
    expect(xs).toEqual([...xs].sort((p, q) => p - q));
    expect(l.width).toBeLessThanOrEqual(680);
  });

  it('分叉后汇合：中间一层两个节点，上下排开；跨层的边加占位点', () => {
    const spec = flow(['a', 'b', 'c', 'd'], [
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'd'],
      ['c', 'd'],
    ]);
    const g = buildGraph(spec);
    expect(g.layers.map((l) => l.length)).toEqual([1, 2, 1]);
    const l = layoutFlow(spec, 680);
    const [, b, c] = l.boxes;
    expect(b!.x).toBe(c!.x);
    expect(b!.y + b!.h).toBeLessThanOrEqual(c!.y);
    // a → c 直接跨一层：a、b、c 一条链再加 a → c
    const skip = buildGraph(flow(['a', 'b', 'c'], [
      ['a', 'b'],
      ['b', 'c'],
      ['a', 'c'],
    ]));
    expect(skip.chains[2]).toHaveLength(3);
    expect(skip.vertices.filter((v) => v.node < 0)).toHaveLength(1);
  });

  it('只有出边的节点挪到紧挨着下游的那一层', () => {
    const g = buildGraph(flow(['a', 'b', 'c', 'x'], [
      ['a', 'b'],
      ['b', 'c'],
      ['x', 'c'],
    ]));
    expect(g.vertices[3]!.layer).toBe(1);
  });

  it('回头的边：单独记下，画在下面的通道里（right）或右边（down），图变高或变宽', () => {
    const spec = flow(['a', 'b', 'c'], [
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'a'],
    ]);
    const g = buildGraph(spec);
    expect([...g.back]).toEqual([2]);
    const right = layoutFlow(spec, 680);
    const noBack = layoutFlow(flow(['a', 'b', 'c'], null), 680);
    expect(right.links[2]!.back).toBe(true);
    expect(right.height).toBeGreaterThan(noBack.height);
    const down = layoutFlow({ ...spec, direction: 'down' }, 680);
    const downNoBack = layoutFlow(flow(['a', 'b', 'c'], null, { direction: 'down' }), 680);
    expect(down.width).toBeGreaterThan(downNoBack.width);
  });

  it('回头的边的标注不超出图（竖排时压在右边的通道上，要留出半个标注宽）', () => {
    const spec = { ...flow(['a', 'b', 'c'], null, { direction: 'down' as const }) };
    spec.edges = [...spec.edges, { from: 'c', to: 'a', label: '超时重试一次', state: 'broken' as const }];
    for (const avail of [320, 680]) {
      for (const dir of ['down', 'right'] as const) {
        const l = layoutFlow({ ...spec, direction: dir }, avail);
        const back = l.links.find((k) => k.back)!;
        const half = (textWidth('超时重试一次', 12) + 12) / 2;
        expect(back.mid.x + half, `${dir} ${avail}`).toBeLessThanOrEqual(l.width + 0.5);
        expect(back.mid.x - half).toBeGreaterThanOrEqual(-0.5);
        expect(back.mid.y + 10).toBeLessThanOrEqual(l.height + 0.5);
      }
    }
  });

  it('整个是环也能排（从第一个节点出发）', () => {
    const g = buildGraph(flow(['a', 'b'], [
      ['a', 'b'],
      ['b', 'a'],
    ]));
    expect(g.back.size).toBe(1);
    expect(g.vertices.map((v) => v.layer)).toEqual([0, 1]);
  });

  it('方向：right 放不下（每个节点不到 100 像素）时改成 down；写了 down 就是 down', () => {
    const chain = flow(['采集', '清洗', '入库', '汇总', '发布'], null);
    expect(layoutFlow(chain, 680).dir).toBe('right');
    expect(layoutFlow(chain, 340).dir).toBe('down');
    expect(layoutFlow({ ...chain, direction: 'down' }, 2000).dir).toBe('down');
    // down 时从上往下：y 递增，宽度在可用宽度以内
    const down = layoutFlow(chain, 340);
    const ys = down.boxes.map((b) => b.y);
    expect(ys).toEqual([...ys].sort((p, q) => p - q));
    expect(down.width).toBeLessThanOrEqual(340);
  });

  it('连线标注撑开层间距离', () => {
    const plain = layoutFlow(flow(['a', 'b'], null), 2000);
    const labeled = layoutFlow({ ...flow(['a', 'b'], null), edges: [{ from: 'a', to: 'b', label: '每 4 小时发布一次', state: null }] }, 2000);
    expect(labeled.boxes[1]!.x - labeled.boxes[0]!.x).toBeGreaterThan(plain.boxes[1]!.x - plain.boxes[0]!.x);
  });

  it('节点文字按宽度折行，节点高度跟着变', () => {
    const short = layoutFlow(flow(['短', 'b'], null), 680);
    const long = layoutFlow(flow(['一个很长很长很长很长很长很长的节点名称', 'b'], null), 680);
    expect(long.boxes[0]!.lines.length).toBeGreaterThan(1);
    expect(long.boxes[0]!.h).toBeGreaterThan(short.boxes[0]!.h);
  });
});
