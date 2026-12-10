/**
 * 图表、链路图在各种合法输入下都画得出来：SVG 里没有 NaN、Infinity，图不被推出画布。
 * 一部分是审查里报的具体数值（13 位时间戳、极大极小的数），一部分是随机生成的合法输入（固定种子，每次一样）。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../../shared/briefing';
import type { ChartSpec, FlowSpec } from '../../../shared/briefing/types';
import { Chart } from './Chart';
import { niceTicks, unitPos } from './chart-layout';
import { layoutFlow } from './flow-layout';
import { tickFormatter } from './measure';

const WIDTHS = [160, 322, 680, 1200];
const BAD = /NaN|Infinity/;

function spec(over: Partial<ChartSpec>): ChartSpec {
  return { type: 'bar', title: null, unit: null, note: null, stacked: false, horizontal: false, categories: ['a', 'b'], series: [{ name: '', values: [1, 2] }], ...over };
}

const render = (s: ChartSpec, width: number) => renderToStaticMarkup(<Chart spec={s} initialWidth={width} />);

/** 画布宽和最右边的东西：<svg width=W>，以及可点区域 rect.viz-hit 的 x + width。 */
function frame(html: string): { W: number; hitRight: number } {
  const W = Number(/<svg[^>]*class="viz-svg"[^>]*width="([\d.]+)"/.exec(html)![1]);
  const hit = /class="viz-hit" x="([\d.-]+)" y="[\d.-]+" width="([\d.-]+)"/.exec(html);
  return { W, hitRight: hit ? Number(hit[1]) + Number(hit[2]) : 0 };
}

describe('刻度', () => {
  it('13 位整数挨得很近（毫秒时间戳）：刻度分得开、从小到大、覆盖数据，刻度文字也各不相同', () => {
    const t = niceTicks(1700000000001, 1700000000002, 5);
    expect(t.min).toBeLessThanOrEqual(1700000000001);
    expect(t.max).toBeGreaterThanOrEqual(1700000000002);
    expect(t.values.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < t.values.length; i++) expect(t.values[i]!).toBeGreaterThan(t.values[i - 1]!);
    const fmt = tickFormatter(t.step, t.max);
    expect(new Set(t.values.map(fmt)).size).toBe(t.values.length);
    expect(fmt(1700000000001.2)).toBe('1,700,000,000,001.2');
  });

  it('不是有限数、跨度溢出、非正规数：退回能用的刻度，不出 NaN', () => {
    for (const [lo, hi] of [
      [NaN, 1],
      [0, Infinity],
      [-1e308, 1e308],
      [0, 5e-324],
      [5, 5],
      [3, -3],
    ] as const) {
      const t = niceTicks(lo, hi, 5);
      expect(t.values.length, `${lo}–${hi}`).toBeGreaterThanOrEqual(2);
      expect(t.max).toBeGreaterThan(t.min);
      expect(t.values.every(Number.isFinite)).toBe(true);
    }
    expect(unitPos(3, 5, 5)).toBe(0.5);
    expect(unitPos(3, 0, Infinity)).toBe(0.5);
  });
});

describe('图表：审查里报的数值', () => {
  it('13 位时间戳的折线图画得出来，两个点高度不同', () => {
    const r = parseBriefing('---\ntitle: t\nsummary: s\n---\n\n```chart\ntype: line\nx: [a, b]\nseries:\n  - { data: [1700000000001, 1700000000002] }\n```\n');
    const c = r.blocks.find((b) => b.chart)!.chart!;
    const html = render(c, 680);
    expect(html).not.toMatch(BAD);
    const ys = [...html.matchAll(/class="viz-dot" cx="[\d.]+" cy="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(ys).toHaveLength(2);
    expect(ys[0]).toBeGreaterThan(ys[1]!);
  });

  it('绕过解析器直接给极端数值（±1e308、1e100、5e-324、合计溢出）：不出 NaN，图不被推出画布', () => {
    const cases: ChartSpec[] = [
      spec({ series: [{ name: '', values: [-1e308, 1e308] }] }),
      spec({ series: [{ name: '', values: [1e100, 1] }] }),
      spec({ type: 'line', series: [{ name: '', values: [0, 5e-324] }] }),
      spec({ stacked: true, series: [{ name: 's', values: [1e308, 1] }, { name: 't', values: [1e308, 1] }] }),
      spec({ horizontal: true, series: [{ name: '', values: [1e100, -1e100] }] }),
      spec({ type: 'donut', series: [{ name: '', values: [1e308, 1e308] }] }),
      spec({ type: 'pie', series: [{ name: '', values: [0, 0] }] }),
    ];
    for (const c of cases) {
      for (const w of WIDTHS) {
        const html = render(c, w);
        expect(html, `${c.type} ${c.series[0]!.values} @${w}`).not.toMatch(BAD);
        const { W, hitRight } = frame(html);
        expect(hitRight, `${c.type} ${c.series[0]!.values} @${w}`).toBeLessThanOrEqual(W);
      }
    }
  });
});

/* ---------------- 随机生成的合法输入 ---------------- */

/** 固定种子的伪随机数（mulberry32）：每次跑生成的输入一样，失败了能复现。 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('随机的合法输入', () => {
  it('600 张随机图表：解析通过，四种宽度下 SVG 里都没有 NaN、Infinity，图不超出画布', () => {
    const rand = rng(20261211);
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    const pick = <T,>(xs: readonly T[]) => xs[int(0, xs.length - 1)]!;
    /** 一种「数值长什么样」：小整数、正负都有、13 位时间戳、很大、很小、全是 0、都一样。 */
    const kinds = ['small', 'signed', 'stamp', 'huge', 'tiny', 'zero', 'same'] as const;
    let drawn = 0;
    for (let n = 0; n < 600; n++) {
      const type = pick(['bar', 'line', 'area', 'pie', 'donut'] as const);
      const pie = type === 'pie' || type === 'donut';
      const stacked = (type === 'bar' || type === 'area') && rand() < 0.4;
      const horizontal = type === 'bar' && rand() < 0.3;
      const m = pie ? 1 : int(1, 8);
      const maxCats = pie ? 8 : type === 'bar' ? (stacked || m === 1 ? 30 : Math.floor(60 / m)) : 60;
      const cats = int(1, maxCats);
      const kind = pick(kinds);
      const nonNeg = pie || stacked;
      const sameValue = rand() * 1000;
      const value = (): number => {
        switch (kind) {
          case 'small':
            return int(0, 100);
          case 'signed':
            return nonNeg ? int(0, 50) : int(-100, 100);
          case 'stamp':
            return 1700000000000 + int(0, 5);
          case 'huge':
            // 堆叠和饼图要加起来也不超过 1e15
            return Math.round((rand() * 1e15) / (nonNeg ? 8 * Math.max(cats, m) : 1));
          case 'tiny':
            return Number(((1 + rand() * 9) * 1e-9).toPrecision(3));
          case 'zero':
            return 0;
          case 'same':
            return sameValue;
        }
      };
      const series = Array.from({ length: m }, (_, j) => Array.from({ length: cats }, value).map((v, i) => (pie && i === 0 && v <= 0 ? 1 : v)));
      if (pie && series[0]!.every((v) => v === 0)) series[0]![0] = 1;
      const yaml = [
        `type: ${type}`,
        stacked ? 'stacked: true' : '',
        horizontal ? 'horizontal: true' : '',
        rand() < 0.5 ? 'unit: ms' : '',
        `x: [${Array.from({ length: cats }, (_, i) => (rand() < 0.2 ? `很长的类别名字第${i}项` : `c${i}`)).join(', ')}]`,
        'series:',
        ...series.map((vs, j) => `  - { name: s${j}, data: [${vs.map((v) => String(v)).join(', ')}] }`),
      ]
        .filter(Boolean)
        .join('\n');
      const r = parseBriefing(`---\ntitle: t\nsummary: s\n---\n\n\`\`\`chart\n${yaml}\n\`\`\`\n`);
      const block = r.blocks.find((b) => b.node.type === 'code')!;
      expect(block.chart, `${yaml}\n${JSON.stringify(r.warnings.filter((w) => w.code === 'invalid_chart'))}`).toBeDefined();
      for (const w of WIDTHS) {
        const html = render(block.chart!, w);
        if (BAD.test(html)) throw new Error(`@${w}px 出现 NaN/Infinity：\n${yaml}`);
        if (!pie) {
          const { W, hitRight } = frame(html);
          expect(hitRight, `@${w}px\n${yaml}`).toBeLessThanOrEqual(W);
        }
      }
      drawn++;
    }
    expect(drawn).toBe(600);
  });

  it('300 张随机链路图：各种宽度下排出来的坐标和路径里都没有 NaN、Infinity', () => {
    const rand = rng(1211);
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    for (let n = 0; n < 300; n++) {
      const count = int(2, 16);
      const ids = Array.from({ length: count }, (_, i) => `n${i}`);
      const pairs = new Set<string>();
      const edges: FlowSpec['edges'] = [];
      for (let k = 0, want = int(0, 24); k < want * 3 && edges.length < want; k++) {
        const a = int(0, count - 1);
        const b = int(0, count - 1);
        if (a === b || pairs.has(`${a}-${b}`)) continue;
        pairs.add(`${a}-${b}`);
        edges.push({ from: ids[a]!, to: ids[b]!, label: rand() < 0.3 ? '一段标注' : null, state: null });
      }
      const flow: FlowSpec = {
        title: null,
        direction: rand() < 0.3 ? 'down' : 'right',
        animate: true,
        nodes: ids.map((id) => ({ id, label: rand() < 0.2 ? '一个比较长的节点名称要折行' : id, note: rand() < 0.3 ? '说明' : null, state: null })),
        edges,
      };
      for (const w of [120, 322, 680, 1400]) {
        const l = layoutFlow(flow, w);
        const numbers = [l.width, l.height, ...l.boxes.flatMap((b) => [b.x, b.y, b.w, b.h]), ...l.links.flatMap((k) => [k.mid.x, k.mid.y, k.cut.x, k.cut.y])];
        if (!numbers.every(Number.isFinite) || l.links.some((k) => BAD.test(k.d) || BAD.test(k.arrow))) {
          throw new Error(`@${w}px 出现 NaN/Infinity：${JSON.stringify(flow)}`);
        }
      }
    }
  });
});
