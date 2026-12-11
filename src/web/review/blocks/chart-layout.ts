/**
 * 图表的纯计算：数值范围、整齐的刻度、横轴标签隔几个显示一个。和 React 无关，方便测试。
 */
import type { ChartSpec } from '../../../shared/briefing/types';

export interface Ticks {
  min: number;
  max: number;
  step: number;
  values: number[];
}

/** 1、2、2.5、5 × 10^n 里不小于 raw 的最小值；raw 不是正的有限数时为 NaN。 */
function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return NaN;
  const exp = Math.floor(Math.log10(raw));
  const base = 10 ** exp;
  const f = raw / base;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * base;
}

/** 刻度间隔要几位小数才写得下（0.25 是两位，2500 是零位），最多 20 位。 */
export function stepDecimals(step: number): number {
  for (let d = 0; d < 20; d++) if (Math.abs(Number(step.toFixed(d)) - step) <= step * 1e-9) return d;
  return 20;
}

/** 算不出刻度时的退路：0 到 1。 */
const FALLBACK_TICKS: Ticks = { min: 0, max: 1, step: 0.25, values: [0, 0.25, 0.5, 0.75, 1] };
/** 刻度最多几个（正常是 count + 2 个以内）。 */
const MAX_TICKS = 50;

/**
 * 覆盖 [lo, hi] 的整齐刻度，大约 count 个间隔：间隔取 1、2、2.5、5 × 10^n，刻度是间隔的整数倍。
 * 保证 min < max、刻度从小到大不重复、都是有限数；输入不是有限数时退回 0 到 1。
 * 刻度按间隔的小数位舍入（不按有效数字舍入）：1700000000001 和 1700000000002 这种 13 位整数挨得很近时也分得开。
 */
export function niceTicks(lo: number, hi: number, count: number): Ticks {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return FALLBACK_TICKS;
  if (lo > hi) [lo, hi] = [hi, lo];
  // 差得比数值本身小 13 个数量级以上（双精度已经分不清）或者完全相等：当成一个值，往两边各留一点
  const mag = Math.max(Math.abs(lo), Math.abs(hi));
  if (hi - lo <= mag * 1e-13) {
    const pad = mag === 0 ? 1 : mag * 0.5;
    lo = lo >= 0 && lo - pad < 0 ? 0 : lo - pad;
    hi = hi + pad;
  }
  const step = niceStep((hi - lo) / Math.max(1, count));
  if (!Number.isFinite(step) || step <= 0) return FALLBACK_TICKS;
  // 用乘回去的值比较，不靠给除法结果加减一个小数：大数除以小间隔时误差比 1e-9 大得多
  let kLo = Math.floor(lo / step);
  while ((kLo + 1) * step <= lo) kLo++;
  while (kLo * step > lo) kLo--;
  let kHi = Math.ceil(hi / step);
  while ((kHi - 1) * step >= hi) kHi--;
  while (kHi * step < hi) kHi++;
  if (!(kHi > kLo) || kHi - kLo > MAX_TICKS) return FALLBACK_TICKS;
  const decimals = stepDecimals(step);
  const values: number[] = [];
  for (let k = kLo; k <= kHi; k++) {
    const v = Number((k * step).toFixed(decimals));
    // 舍入后撞上前一个（不会出现，兜一层）就不要
    if (Number.isFinite(v) && (values.length === 0 || v > values[values.length - 1]!)) values.push(v);
  }
  if (values.length < 2) return FALLBACK_TICKS;
  return { min: values[0]!, max: values[values.length - 1]!, step, values };
}

/**
 * v 在 [min, max] 里的位置，夹在 0 到 1 之间（刻度总是覆盖数据，正常不会被夹）；
 * 范围是空的、算出来不是有限数时放在中间。保证坐标不出 NaN、不溢出。
 */
export function unitPos(v: number, min: number, max: number): number {
  const span = max - min;
  const r = (v - min) / span;
  if (!(span > 0) || !Number.isFinite(span) || !Number.isFinite(r)) return 0.5;
  return Math.min(1, Math.max(0, r));
}

/** 第 i 个类别各系列的合计（堆叠图）。 */
export function stackTotal(spec: ChartSpec, i: number): number {
  return spec.series.reduce((a, s) => a + s.values[i]!, 0);
}

/** 数值轴要覆盖的范围：堆叠时按每个类别的合计；柱状图和面积图从 0 开始；折线图离 0 不远时也带上 0。 */
export function valueDomain(spec: ChartSpec): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  if (spec.stacked) {
    spec.categories.forEach((_, i) => {
      const sum = stackTotal(spec, i);
      lo = Math.min(lo, sum);
      hi = Math.max(hi, sum);
    });
  } else {
    for (const s of spec.series) {
      for (const v of s.values) {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    }
  }
  if (spec.type !== 'line') return [Math.min(0, lo), Math.max(0, hi)];
  if (lo > 0 && lo <= hi / 2) lo = 0;
  if (hi < 0 && hi >= lo / 2) hi = 0;
  return [lo, hi];
}

/** 横轴标签：每 every 个显示一个（第一个总显示），每个最宽 maxWidth。step 是相邻两个类别的间距。 */
export function labelEvery(step: number, widest: number, cap = 110): { every: number; maxWidth: number } {
  const want = Math.min(widest, cap) + 8;
  const every = Math.max(1, Math.ceil(want / Math.max(step, 1)));
  return { every, maxWidth: every * step - 8 };
}

/** 柱子的路径：远离 0 的一端是圆角（半径 r），贴着 0 的一端是直角。horizontal 时柱子横着长。 */
export function barPath(x: number, y: number, w: number, h: number, r: number, end: 'top' | 'bottom' | 'left' | 'right'): string {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  if (rr === 0) return `M${x},${y}h${w}v${h}h${-w}Z`;
  const f = (n: number) => Number(n.toFixed(2));
  switch (end) {
    case 'top':
      return `M${f(x)},${f(y + h)}V${f(y + rr)}Q${f(x)},${f(y)} ${f(x + rr)},${f(y)}H${f(x + w - rr)}Q${f(x + w)},${f(y)} ${f(x + w)},${f(y + rr)}V${f(y + h)}Z`;
    case 'bottom':
      return `M${f(x)},${f(y)}V${f(y + h - rr)}Q${f(x)},${f(y + h)} ${f(x + rr)},${f(y + h)}H${f(x + w - rr)}Q${f(x + w)},${f(y + h)} ${f(x + w)},${f(y + h - rr)}V${f(y)}Z`;
    case 'right':
      return `M${f(x)},${f(y)}H${f(x + w - rr)}Q${f(x + w)},${f(y)} ${f(x + w)},${f(y + rr)}V${f(y + h - rr)}Q${f(x + w)},${f(y + h)} ${f(x + w - rr)},${f(y + h)}H${f(x)}Z`;
    case 'left':
      return `M${f(x + w)},${f(y)}H${f(x + rr)}Q${f(x)},${f(y)} ${f(x)},${f(y + rr)}V${f(y + h - rr)}Q${f(x)},${f(y + h)} ${f(x + rr)},${f(y + h)}H${f(x + w)}Z`;
  }
}

/** 饼图的一块：从 a0 到 a1（弧度，0 在 12 点方向、顺时针），外半径 r、内半径 ir（0 是实心饼）。 */
export function arcPath(cx: number, cy: number, r: number, ir: number, a0: number, a1: number): string {
  const f = (n: number) => Number(n.toFixed(2));
  const pt = (rad: number, a: number) => [cx + rad * Math.sin(a), cy - rad * Math.cos(a)] as const;
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {
    // 整圈：两个半圆拼起来（一段弧画不出整圈）
    const outer = `M${f(cx)},${f(cy - r)}A${r},${r} 0 1 1 ${f(cx)},${f(cy + r)}A${r},${r} 0 1 1 ${f(cx)},${f(cy - r)}Z`;
    return ir > 0 ? `${outer}M${f(cx)},${f(cy - ir)}A${ir},${ir} 0 1 0 ${f(cx)},${f(cy + ir)}A${ir},${ir} 0 1 0 ${f(cx)},${f(cy - ir)}Z` : outer;
  }
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = pt(r, a0);
  const [x1, y1] = pt(r, a1);
  if (ir <= 0) return `M${f(cx)},${f(cy)}L${f(x0)},${f(y0)}A${r},${r} 0 ${large} 1 ${f(x1)},${f(y1)}Z`;
  const [x2, y2] = pt(ir, a1);
  const [x3, y3] = pt(ir, a0);
  return `M${f(x0)},${f(y0)}A${r},${r} 0 ${large} 1 ${f(x1)},${f(y1)}L${f(x2)},${f(y2)}A${ir},${ir} 0 ${large} 0 ${f(x3)},${f(y3)}Z`;
}
