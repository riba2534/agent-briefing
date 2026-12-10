/**
 * ```chart 渲染成图表：柱状（分组、堆叠、横向）、折线、面积、饼图、环形图。全部是 React 生成的 SVG 元素，不经过 innerHTML。
 * 按容器的实际像素宽度排版（字号在手机上不缩小），容器变宽变窄时重排；颜色用 blocks.css 里的分类色（.s1 … .s8）。
 * 悬停（触屏上点一下）看每个类别的数值；读屏软件读隐藏的文字说明。整块不参与选字批注（data-nq），可以写整段批注。
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import type { ChartSpec } from '../../../shared/briefing/types';
import { NO_QUOTE as nq } from '../dom-text';
import { arcPath, barPath, labelEvery, niceTicks, stackTotal, unitPos, valueDomain } from './chart-layout';
import { formatCompact, formatPercent, formatValue, textWidth, tickFormatter, truncate, useWidth, withUnit } from './measure';

/** 坐标轴、图例、提示框的字号。 */
const FS = 12;
const KIND: Record<ChartSpec['type'], string> = { bar: '柱状图', line: '折线图', area: '面积图', pie: '饼图', donut: '环形图' };

/** initialWidth：量到容器宽度之前（第一次渲染、服务端渲染）按多宽排版。 */
export function Chart({ spec, initialWidth = 640 }: { spec: ChartSpec; initialWidth?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>(initialWidth);
  const pie = spec.type === 'pie' || spec.type === 'donut';
  return (
    <figure className={`viz chart chart-${spec.type}`} {...nq}>
      {spec.title ? <figcaption className="viz-title">{spec.title}</figcaption> : null}
      {!pie && spec.series.length > 1 ? <Legend spec={spec} /> : null}
      <div ref={ref} className="viz-canvas">
        {pie ? <Pie spec={spec} width={width} /> : <Cartesian spec={spec} width={width} />}
      </div>
      {spec.note ? <div className="viz-note">{spec.note}</div> : null}
      <ChartText spec={spec} />
    </figure>
  );
}

/** 多系列的图例：色块（折线是一小段线）+ 系列名。数据在隐藏的文字说明里，读屏软件不重复读图例。 */
function Legend({ spec }: { spec: ChartSpec }) {
  return (
    <div className="viz-legend" aria-hidden="true">
      {spec.series.map((s, i) => (
        <span key={i} className={`viz-key s${i + 1}`}>
          <span className={`viz-swatch${spec.type === 'line' ? ' is-line' : ''}`} />
          {s.name}
        </span>
      ))}
    </div>
  );
}

/** 给读屏软件的文字说明：图的类型和标题，然后每个类别一行数值。 */
function ChartText({ spec }: { spec: ChartSpec }) {
  const sum = spec.series[0]!.values.reduce((a, b) => a + b, 0);
  const total = Number.isFinite(sum) && sum > 0 ? sum : 1;
  const pie = spec.type === 'pie' || spec.type === 'donut';
  const multi = spec.series.length > 1;
  return (
    <div className="sr-only">
      <div>{`${KIND[spec.type]}${spec.title ? `：${spec.title}` : ''}`}</div>
      {spec.categories.map((c, i) => (
        <div key={i}>
          {pie
            ? `${c}：${withUnit(formatValue(spec.series[0]!.values[i]!), spec.unit)}（${formatPercent(spec.series[0]!.values[i]! / total)}）`
            : `${c}：${spec.series.map((s) => `${multi ? `${s.name} ` : ''}${withUnit(formatValue(s.values[i]!), spec.unit)}`).join('，')}`}
        </div>
      ))}
    </div>
  );
}

/** 触屏上点了某一项之后，点到图以外的地方就收起。 */
function useDismiss(root: RefObject<Element | null>, active: number | null, setActive: (i: number | null) => void): void {
  useEffect(() => {
    if (active === null) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !root.current?.contains(e.target)) setActive(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [active, root, setActive]);
}

/** 图里的点击不往外传：触屏上点图看数值，不算「点选这一段准备写批注」（批阅视图的 onDocClick）。 */
const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

/* ---------------- 柱状、折线、面积 ---------------- */

interface Tip {
  title: string;
  rows: { cls: string; name: string; value: string }[];
}

function Cartesian({ spec, width }: { spec: ChartSpec; width: number }) {
  const [active, setActive] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  useDismiss(svgRef, active, setActive);
  const g = useMemo(() => (spec.type === 'bar' && spec.horizontal ? horizontalGeometry(spec, width) : verticalGeometry(spec, width)), [spec, width]);
  const n = spec.categories.length;

  const pick = (e: ReactPointerEvent<SVGRectElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const k = rect.width > 0 ? g.W / rect.width : 1;
    const pos = g.horizontal ? (e.clientY - rect.top) * k - g.plot.y : (e.clientX - rect.left) * k - g.plot.x;
    const i = Math.floor(pos / g.step);
    setActive(i >= 0 && i < n ? i : null);
  };

  const tip = active === null ? null : tipFor(spec, active);
  return (
    <svg ref={svgRef} className="viz-svg" width={g.W} height={g.H} viewBox={`0 0 ${g.W} ${g.H}`} aria-hidden="true" focusable="false" onClick={stop}>
      {spec.unit ? (
        <text className="viz-axis-text" x={2} y={15}>
          单位：{spec.unit}
        </text>
      ) : null}
      {active !== null && spec.type === 'bar' ? <rect className="viz-band" {...g.band(active)} /> : null}
      {g.grid}
      {g.marks}
      {active !== null && spec.type !== 'bar' ? g.focus(active) : null}
      {g.labels}
      <rect className="viz-hit" x={g.plot.x} y={g.plot.y} width={g.plot.w} height={g.plot.h} onPointerMove={pick} onPointerDown={pick} onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)} />
      {tip && active !== null ? <Tooltip tip={tip} anchor={g.anchor(active)} W={g.W} H={g.H} /> : null}
    </svg>
  );
}

function tipFor(spec: ChartSpec, i: number): Tip {
  const multi = spec.series.length > 1;
  const rows = spec.series.map((s, j) => ({ cls: `s${j + 1}`, name: multi ? s.name : '数值', value: withUnit(formatValue(s.values[i]!), spec.unit) }));
  if (spec.stacked && multi) rows.push({ cls: '', name: '合计', value: withUnit(formatValue(stackTotal(spec, i)), spec.unit) });
  return { title: spec.categories[i]!, rows };
}

/** 提示框：类别名 + 每个系列一行。放在 anchor 右边，放不下放左边；整个在图里。 */
function Tooltip({ tip, anchor, W, H }: { tip: Tip; anchor: { x: number; y: number; side: number }; W: number; H: number }) {
  const pad = 8;
  const lh = 18;
  const nameW = Math.max(...tip.rows.map((r) => textWidth(r.name, FS)));
  const valueW = Math.max(...tip.rows.map((r) => textWidth(r.value, FS)));
  const w = Math.min(W - 4, Math.max(textWidth(tip.title, FS) + 1, 14 + nameW + 12 + valueW) + pad * 2);
  const h = pad * 2 + lh * (tip.rows.length + 1);
  let x = anchor.x + anchor.side;
  if (x + w > W - 2) x = anchor.x - anchor.side - w;
  x = Math.max(2, Math.min(x, W - 2 - w));
  const y = Math.max(2, Math.min(anchor.y, H - 2 - h));
  const inner = w - pad * 2;
  return (
    <g className="viz-tip" transform={`translate(${x},${y})`} pointerEvents="none">
      <rect className="viz-tip-box" width={w} height={h} rx={8} />
      <text className="viz-tip-title" x={pad} y={pad + 13}>
        {truncate(tip.title, inner, FS)}
      </text>
      {tip.rows.map((r, k) => (
        <g key={k} transform={`translate(${pad},${pad + lh * (k + 1)})`}>
          {r.cls ? <rect className={`viz-tip-swatch ${r.cls}`} y={4} width={9} height={9} rx={2} /> : null}
          <text className="viz-tip-name" x={14} y={13}>
            {truncate(r.name, Math.max(20, inner - 14 - valueW - 10), FS)}
          </text>
          <text className="viz-tip-value" x={inner} y={13} textAnchor="end">
            {r.value}
          </text>
        </g>
      ))}
    </g>
  );
}

interface Geometry {
  W: number;
  H: number;
  horizontal: boolean;
  plot: { x: number; y: number; w: number; h: number };
  /** 相邻两个类别的间距（横向图是行高）。 */
  step: number;
  grid: ReactNode;
  marks: ReactNode;
  labels: ReactNode;
  band(i: number): { x: number; y: number; width: number; height: number };
  focus(i: number): ReactNode;
  /** 提示框靠着哪里放：x、y 是参考点，side 是离开它多远。 */
  anchor(i: number): { x: number; y: number; side: number };
}

/** 每个类别、每个系列的柱子起止（堆叠时是累加后的区间）。 */
function segments(spec: ChartSpec): { from: number; to: number }[][] {
  return spec.series.map((s, j) =>
    s.values.map((v, i) => {
      if (!spec.stacked) return { from: 0, to: v };
      const base = spec.series.slice(0, j).reduce((a, t) => a + t.values[i]!, 0);
      return { from: base, to: base + v };
    }),
  );
}

/** 堆叠时每个类别最上面那个非零系列（只有它画圆角、只在它上面标合计）。 */
function topSeries(spec: ChartSpec, i: number): number {
  for (let j = spec.series.length - 1; j >= 0; j--) if (spec.series[j]!.values[i] !== 0) return j;
  return -1;
}

function verticalGeometry(spec: ChartSpec, width: number): Geometry {
  const n = spec.categories.length;
  const m = spec.series.length;
  const isBar = spec.type === 'bar';
  const plotH = width < 480 ? 200 : 240;
  const [lo, hi] = valueDomain(spec);
  const ticks = niceTicks(lo, hi, width < 480 ? 4 : 5);
  const fmtTick = tickFormatter(ticks.step, Math.max(Math.abs(ticks.min), Math.abs(ticks.max)));
  const W = Math.max(width, 160);
  // 刻度文字最多占宽度的 45%，再长的截断（数值范围有上限，正常到不了）
  const tickMax = Math.round(W * 0.45) - 10;
  const tickW = Math.min(tickMax, Math.max(0, ...ticks.values.map((v) => textWidth(fmtTick(v), FS))));
  const left = Math.ceil(tickW) + 10;
  // 「单位：…」一行（基线在 15，Firefox 量文字框按字体的上伸部算，离顶边要留够）
  const top = (spec.unit ? 26 : 8) + (isBar ? 12 : 4);
  const plot = { x: left, y: top, w: Math.max(40, W - left - 8), h: plotH };
  const H = top + plotH + 26;
  const step = plot.w / n;
  const cx = (i: number) => plot.x + step * (i + 0.5);
  const y = (v: number) => plot.y + plot.h * (1 - unitPos(v, ticks.min, ticks.max));
  const y0 = y(Math.min(Math.max(0, ticks.min), ticks.max));

  const grid = (
    <g>
      {ticks.values.map((v) => (
        <g key={v}>
          <line className={v === 0 ? 'viz-zero' : 'viz-grid'} x1={plot.x} x2={plot.x + plot.w} y1={y(v)} y2={y(v)} />
          <text className="viz-axis-text" x={plot.x - 8} y={y(v) + 4} textAnchor="end">
            {truncate(fmtTick(v), tickMax, FS)}
          </text>
        </g>
      ))}
    </g>
  );

  const widest = Math.max(0, ...spec.categories.map((c) => textWidth(c, FS)));
  const { every, maxWidth } = labelEvery(step, widest);
  const xLabels = spec.categories.map((c, i) =>
    i % every === 0 ? (
      <text key={i} className="viz-axis-text" x={cx(i)} y={plot.y + plot.h + 18} textAnchor="middle">
        {truncate(c, maxWidth, FS)}
      </text>
    ) : null,
  );

  const segs = segments(spec);
  let marks: ReactNode;
  let valueLabels: ReactNode = null;
  if (isBar) {
    const groupW = spec.stacked || m === 1 ? Math.min(step * 0.62, 56) : Math.min(step * 0.78, m * 40);
    const gap = spec.stacked || m === 1 ? 0 : Math.min(2, groupW * 0.05);
    const bw = spec.stacked ? groupW : (groupW - gap * (m - 1)) / m;
    const barX = (i: number, j: number) => cx(i) - groupW / 2 + (spec.stacked ? 0 : j * (bw + gap));
    marks = (
      <g>
        {segs.map((row, j) => (
          <g key={j} className={`s${j + 1}`}>
            {row.map(({ from, to }, i) => {
              if (to === from) return null;
              const a = y(Math.max(from, to));
              const b = y(Math.min(from, to));
              const h = Math.max(1, b - a);
              const rounded = !spec.stacked || j === topSeries(spec, i);
              return <path key={i} className={`viz-bar${spec.stacked ? ' stacked' : ''}`} d={barPath(barX(i, j), to >= from ? a : b - h, bw, h, rounded ? 4 : 0, to >= from ? 'top' : 'bottom')} />;
            })}
          </g>
        ))}
      </g>
    );
    // 数值标注：每个都放得下才标（单系列标在柱子上方，堆叠标合计；分组的柱子窄，只在够宽时标）
    const items = spec.stacked
      ? spec.categories.map((_, i) => ({ i, j: -1, v: stackTotal(spec, i), x: cx(i) }))
      : spec.series.flatMap((s, j) => s.values.map((v, i) => ({ i, j, v, x: barX(i, j) + bw / 2 })));
    const room = spec.stacked || m === 1 ? step - 4 : bw + gap + 2;
    if (items.length <= 40 && items.every((it) => textWidth(formatCompact(it.v), FS) <= room)) {
      valueLabels = (
        <g>
          {items.map((it, k) => (
            <text key={k} className="viz-value" x={it.x} y={it.v >= 0 ? y(it.v) - 5 : y(it.v) + 14} textAnchor="middle">
              {formatCompact(it.v)}
            </text>
          ))}
        </g>
      );
    }
  } else {
    const pts = segs.map((row) => row.map(({ to }, i) => [cx(i), y(to)] as const));
    const line = (p: readonly (readonly [number, number])[]) => p.map(([px, py], k) => `${k ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
    const areas =
      spec.type === 'area'
        ? segs.map((row, j) => {
            const upper = pts[j]!;
            const lower = spec.stacked ? row.map(({ from }, i) => [cx(i), y(from)] as const) : row.map((_, i) => [cx(i), y0] as const);
            return <path key={j} className={`viz-area s${j + 1}${spec.stacked ? ' stacked' : ''}`} d={`${line(upper)}${line([...lower].reverse()).replace(/^M/, 'L')}Z`} />;
          })
        : null;
    marks = (
      <g>
        {areas}
        {pts.map((p, j) => (
          <g key={j} className={`s${j + 1}`}>
            <path className="viz-line" d={line(p)} />
            {n <= 24 ? p.map(([px, py], i) => <circle key={i} className="viz-dot" cx={px} cy={py} r={3.5} />) : null}
          </g>
        ))}
      </g>
    );
  }

  return {
    W,
    H,
    horizontal: false,
    plot,
    step,
    grid,
    marks,
    labels: (
      <g>
        {xLabels}
        {valueLabels}
      </g>
    ),
    band: (i) => ({ x: cx(i) - step / 2, y: plot.y, width: step, height: plot.h }),
    focus: (i) => (
      <g>
        <line className="viz-cross" x1={cx(i)} x2={cx(i)} y1={plot.y} y2={plot.y + plot.h} />
        {segs.map((row, j) => (
          <circle key={j} className={`viz-dot is-active s${j + 1}`} cx={cx(i)} cy={y(row[i]!.to)} r={4.5} />
        ))}
      </g>
    ),
    anchor: (i) => ({ x: cx(i), y: plot.y, side: Math.max(10, step / 2 + 4) }),
  };
}

function horizontalGeometry(spec: ChartSpec, width: number): Geometry {
  const n = spec.categories.length;
  const m = spec.series.length;
  const single = spec.stacked || m === 1;
  const rowH = single ? 30 : Math.max(30, m * 12 + 12);
  const thick = single ? 16 : (rowH - 12 - (m - 1) * 2) / m;
  const W = Math.max(width, 160);
  const [lo, hi] = valueDomain(spec);
  const ticks = niceTicks(lo, hi, W < 480 ? 3 : 5);
  const fmtTick = tickFormatter(ticks.step, Math.max(Math.abs(ticks.min), Math.abs(ticks.max)));
  const catW = Math.min(Math.max(0, ...spec.categories.map((c) => textWidth(c, FS))), W * 0.36);
  const left = Math.ceil(catW) + 12;
  const segs = segments(spec);
  const items = spec.stacked
    ? spec.categories.map((_, i) => ({ i, j: -1, v: stackTotal(spec, i) }))
    : spec.series.flatMap((s, j) => s.values.map((v, i) => ({ i, j, v })));
  const showValues = single || thick >= 11;
  const valueW = showValues ? Math.min(W * 0.25, Math.max(0, ...items.map((it) => textWidth(formatCompact(it.v), FS)))) : 0;
  const top = spec.unit ? 26 : 6;
  const plot = { x: left, y: top, w: Math.max(40, W - left - 10 - (showValues ? valueW + 6 : 0)), h: n * rowH };
  // 有负数时左边也要留出数值标注的位置
  if (showValues && ticks.min < 0) {
    plot.x += valueW + 6;
    plot.w = Math.max(40, plot.w - valueW - 6);
  }
  const H = top + plot.h + 24;
  const x = (v: number) => plot.x + plot.w * unitPos(v, ticks.min, ticks.max);
  // 底下的刻度文字放不下时隔几个显示一个
  const tickTexts = ticks.values.map((v) => truncate(fmtTick(v), plot.w / 2, FS));
  const tickGap = plot.w / Math.max(1, ticks.values.length - 1);
  const tickEvery = Math.max(1, Math.ceil((Math.max(0, ...tickTexts.map((t) => textWidth(t, FS))) + 8) / tickGap));
  const cy = (i: number) => plot.y + rowH * (i + 0.5);
  const barY = (i: number, j: number) => (single ? cy(i) - thick / 2 : cy(i) - (m * thick + (m - 1) * 2) / 2 + j * (thick + 2));

  const grid = (
    <g>
      {ticks.values.map((v, k) => (
        <g key={v}>
          <line className={v === 0 ? 'viz-zero' : 'viz-grid'} x1={x(v)} x2={x(v)} y1={plot.y} y2={plot.y + plot.h} />
          {k % tickEvery === 0 ? (
            <text className="viz-axis-text" x={x(v)} y={plot.y + plot.h + 17} textAnchor="middle">
              {tickTexts[k]}
            </text>
          ) : null}
        </g>
      ))}
    </g>
  );
  const marks = (
    <g>
      {segs.map((row, j) => (
        <g key={j} className={`s${j + 1}`}>
          {row.map(({ from, to }, i) => {
            if (to === from) return null;
            const a = x(Math.min(from, to));
            const w = Math.max(1, x(Math.max(from, to)) - a);
            const rounded = !spec.stacked || j === topSeries(spec, i);
            return <path key={i} className={`viz-bar${spec.stacked ? ' stacked' : ''}`} d={barPath(to >= from ? a : x(from) - w, barY(i, j), w, thick, rounded ? 4 : 0, to >= from ? 'right' : 'left')} />;
          })}
        </g>
      ))}
    </g>
  );
  const labels = (
    <g>
      {spec.categories.map((c, i) => (
        <text key={i} className="viz-axis-text is-cat" x={left - 10} y={cy(i) + 4} textAnchor="end">
          {truncate(c, catW, FS)}
        </text>
      ))}
      {showValues
        ? items.map((it, k) => {
            const yy = (single ? cy(it.i) : barY(it.i, it.j) + thick / 2) + 4;
            return (
              <text key={k} className="viz-value" x={it.v >= 0 ? x(it.v) + 5 : x(it.v) - 5} y={yy} textAnchor={it.v >= 0 ? 'start' : 'end'}>
                {formatCompact(it.v)}
              </text>
            );
          })
        : null}
    </g>
  );
  return {
    W,
    H,
    horizontal: true,
    plot,
    step: rowH,
    grid,
    marks,
    labels,
    band: (i) => ({ x: plot.x, y: plot.y + rowH * i, width: plot.w, height: rowH }),
    focus: () => null,
    anchor: (i) => ({ x: plot.x + 8, y: cy(i) + rowH / 2, side: 0 }),
  };
}

/* ---------------- 饼图、环形图 ---------------- */

function Pie({ spec, width }: { spec: ChartSpec; width: number }) {
  const [active, setActive] = useState<number | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  useDismiss(root, active, setActive);
  const values = spec.series[0]!.values;
  const sum = values.reduce((a, b) => a + b, 0);
  // 解析器保证合计是正的有限数；兜一层，算不出时一块都不画，也不出 NaN
  const total = Number.isFinite(sum) && sum > 0 ? sum : 1;
  const D = Math.min(Math.max(width, 120), width < 480 ? 200 : 220);
  const r = D / 2 - 2;
  const donut = spec.type === 'donut';
  const ir = donut ? r * 0.62 : 0;
  let acc = 0;
  const slices = values.map((v) => {
    const a0 = (acc / total) * Math.PI * 2;
    acc += v;
    return { a0, a1: (acc / total) * Math.PI * 2 };
  });
  const hover = (i: number | null) => (e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse') setActive(i);
  };
  const tap = (i: number) => (e: ReactPointerEvent) => {
    if (e.pointerType !== 'mouse') setActive((cur) => (cur === i ? null : i));
  };
  return (
    <div ref={root} className="viz-pie" onClick={stop}>
      <svg className="viz-svg" width={D} height={D} viewBox={`0 0 ${D} ${D}`} aria-hidden="true" focusable="false">
        {slices.map(({ a0, a1 }, i) =>
          a1 > a0 ? (
            <path
              key={i}
              className={`viz-slice s${i + 1}${active !== null && active !== i ? ' is-dim' : ''}`}
              d={arcPath(D / 2, D / 2, r, ir, a0, a1)}
              onPointerEnter={hover(i)}
              onPointerLeave={hover(null)}
              onPointerDown={tap(i)}
            />
          ) : null,
        )}
        {donut ? (
          <g pointerEvents="none">
            <text className="viz-center-value" x={D / 2} y={D / 2 + 2} textAnchor="middle">
              {truncate(withUnit(formatCompact(active === null ? total : values[active]!), spec.unit), ir * 1.7, 18)}
            </text>
            <text className="viz-center-label" x={D / 2} y={D / 2 + 21} textAnchor="middle">
              {active === null ? '合计' : truncate(`${spec.categories[active]} ${formatPercent(values[active]! / total)}`, ir * 1.7, FS)}
            </text>
          </g>
        ) : null}
      </svg>
      <div className="viz-pie-legend" aria-hidden="true">
        {spec.categories.map((c, i) => (
          <div
            key={i}
            className={`viz-pie-row s${i + 1}${active === i ? ' is-on' : ''}${active !== null && active !== i ? ' is-dim' : ''}`}
            onPointerEnter={hover(i)}
            onPointerLeave={hover(null)}
            onPointerDown={tap(i)}
          >
            <span className="viz-swatch" />
            <span className="viz-pie-name">{c}</span>
            <span className="viz-pie-value">{withUnit(formatValue(values[i]!), spec.unit)}</span>
            <span className="viz-pie-pct">{formatPercent(values[i]! / total)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
