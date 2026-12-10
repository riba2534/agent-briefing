/**
 * ```chart 代码块：Agent 只写 YAML 数据，网站自己画柱状图、折线图、面积图、饼图和环形图（src/web/review/blocks/Chart.tsx）。
 * 写错只给 invalid_chart 警告，这一块按普通代码块显示。
 */
import type { Code } from 'mdast';
import { openYamlBlock, readBool, readEnum, readText, shortText, warnUnknownFields, type BlockFail } from './block-fields';
import type { IssueCollector } from './issues';
import type { ChartSeries, ChartSpec, ChartType } from './types';
import { entriesOf, isEmptyValue, type YValue } from './yaml';

export const CHART_TYPES: readonly ChartType[] = ['bar', 'line', 'area', 'pie', 'donut'];
/** 最多几个系列（分类色只有 8 个）。 */
export const CHART_MAX_SERIES = 8;
/** 柱状图最多几个类别。 */
export const CHART_MAX_BARS = 30;
/** 分组柱状图（不堆叠、多个系列）的柱子总数上限：类别数 × 系列数。再多手机上每根柱子不到 5 像素。 */
export const CHART_MAX_GROUPED_BARS = 60;
/** 折线图、面积图每个系列最多几个点。 */
export const CHART_MAX_POINTS = 60;
/** 饼图、环形图最多几块（分类色只有 8 个，不循环用色）。 */
export const CHART_MAX_SLICES = 8;
export const CHART_TITLE_MAX = 60;
export const CHART_UNIT_MAX = 10;
export const CHART_NOTE_MAX = 120;
export const CHART_LABEL_MAX = 24;
/**
 * 数值的范围：绝对值不超过 1e15（千万亿，还在双精度能精确表示整数的范围里），不是 0 时不小于 1e-9；
 * 堆叠图每个类别的合计、饼图的合计也不超过 1e15。超出的数画不出有意义的坐标（溢出成 Infinity、舍成 0）。
 */
export const CHART_VALUE_MAX = 1e15;
export const CHART_VALUE_MIN = 1e-9;
const RANGE_HINT = '数值的绝对值要在 1e-9 到 1e15 之间（0 也可以）；太大的先换单位（例如按万、亿），太小的换成毫、微';

const FIELDS = ['type', 'title', 'unit', 'note', 'stacked', 'horizontal', 'x', 'series', 'data'];
const SERIES_FIELDS = ['name', 'data'];

const SHAPE_HINT = [
  '单系列写 data，每行「名称: 数值」：',
  '```chart',
  'type: bar',
  'data: { 周一: 12, 周二: 18, 周三: 9 }',
  '```',
  '多系列写 x 和 series：',
  '```chart',
  'type: line',
  'x: [1月, 2月, 3月]',
  'series:',
  '  - { name: 新增, data: [12, 18, 9] }',
  '  - { name: 流失, data: [3, 5, 4] }',
  '```',
].join('\n');

/** lang 为 chart 的代码块（不区分大小写）。 */
export function isChartCode(node: Code): boolean {
  return node.lang?.toLowerCase() === 'chart';
}

/** 解析一个顶层的 ```chart 块；写错时给警告、返回 null。 */
export function parseChart(code: Code, issues: IssueCollector): ChartSpec | null {
  const block = openYamlBlock(code, issues, 'invalid_chart', 'chart', '图表', SHAPE_HINT);
  if (!block) return null;
  const { root, fenceLine, fail, failed, warn } = block;
  if (root.kind !== 'map') {
    fail('图表要写成「字段: 值」的形式', root.line, undefined, SHAPE_HINT);
    return null;
  }
  warnUnknownFields(root, FIELDS, '图表', 'chart', warn);
  const f = entriesOf(root);
  const v = (k: string) => f.get(k)?.value;
  const lineOf = (k: string) => f.get(k)?.line ?? root.line;

  const typeRead = readEnum(v('type'), CHART_TYPES, '图表的 type', 'type', fail);
  const type = typeRead === null ? 'bar' : typeRead;
  const title = readText(v('title'), '图表的 title', 'title', CHART_TITLE_MAX, fail);
  const unit = readText(v('unit'), '图表的 unit', 'unit', CHART_UNIT_MAX, fail, { hint: 'unit 写数值后面的单位，例如 ms、%、次' });
  const note = readText(v('note'), '图表的 note', 'note', CHART_NOTE_MAX, fail);
  let stacked = readBool(v('stacked'), '图表的 stacked', 'stacked', false, fail);
  let horizontal = readBool(v('horizontal'), '图表的 horizontal', 'horizontal', false, fail);
  if (type === undefined) return null;

  // stacked、horizontal 只对部分类型有意义：写在别的类型上只提醒、照常画
  const ignore = (field: string, only: string) => {
    warn('ignored_field', `${field} 只用于 ${only}，${type} 图已忽略`, 'chart', { line: lineOf(field), field });
  };
  if (stacked && type !== 'bar' && type !== 'area') {
    ignore('stacked', 'bar 和 area');
    stacked = false;
  }
  if (horizontal && type !== 'bar') {
    ignore('horizontal', 'bar');
    horizontal = false;
  }

  // 先按 YAML 里写了几项查上限，超了只记一条、不逐项读：误把上万行数据贴进来时不会逐条校验、记上万条警告
  if (!countsWithinLimits(type, stacked ?? false, v('data'), v('x'), v('series'), lineOf, fenceLine, fail)) return null;
  const data = readData(v('data'), v('x'), v('series'), lineOf, fenceLine, fail);
  if (!data || failed()) return null;
  const { categories, series } = data;
  const isPie = type === 'pie' || type === 'donut';
  const count = categories.length;

  if (isPie) {
    const values = series[0]!.values;
    const neg = values.findIndex((x) => x < 0);
    if (neg >= 0) {
      fail(`${type} 图不能有负数（「${shortText(categories[neg]!)}」是 ${values[neg]}）`, data.lines[neg] ?? fenceLine, 'data', '有正有负的数据用柱状图（type: bar）');
      return null;
    }
    const total = values.reduce((a, b) => a + b, 0);
    if (total <= 0) {
      fail(`${type} 图的数值加起来是 0，画不出来`, lineOf('data'), 'data', '至少有一项大于 0');
      return null;
    }
    if (total > CHART_VALUE_MAX) {
      fail(`${type} 图的数值加起来超过了 1e15`, lineOf('data'), 'data', RANGE_HINT);
      return null;
    }
    const seen = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      const prev = seen.get(categories[i]!);
      if (prev !== undefined) {
        fail(`${type} 图的「${shortText(categories[i]!)}」写了两次`, data.lines[i] ?? fenceLine, 'data', '每一块的名称不能重复');
        return null;
      }
      seen.set(categories[i]!, i);
    }
  } else if (stacked) {
    for (const s of series) {
      const neg = s.values.findIndex((x) => x < 0);
      if (neg >= 0) {
        fail(`堆叠图不能有负数（${s.name ? `「${shortText(s.name)}」` : ''}「${shortText(categories[neg]!)}」是 ${s.values[neg]}）`, lineOf('series'), 'stacked', '有负数时去掉 stacked: true，按分组显示');
        return null;
      }
    }
    const over = categories.findIndex((_, i) => series.reduce((a, s) => a + s.values[i]!, 0) > CHART_VALUE_MAX);
    if (over >= 0) {
      fail(`堆叠图「${shortText(categories[over]!)}」这一项的合计超过了 1e15`, data.lines[over] ?? fenceLine, 'stacked', RANGE_HINT);
      return null;
    }
  }
  return { type, title: title ?? null, unit: unit ?? null, note: note ?? null, stacked: stacked ?? false, horizontal: horizontal ?? false, categories, series };
}

/** YAML 里一个值是列表时有几项，不是列表为 null。 */
const seqLength = (v: YValue | undefined): number | null => (v && v.kind === 'seq' ? v.items.length : null);

/**
 * 按 YAML 里写了几项查数量上限（系列数、类别数、点数、饼图块数、分组柱子总数），不读每一项的内容。
 * 超了记一条警告、返回 false。data 和 x 都不是列表或 map 时由 readData 报写法问题。
 */
function countsWithinLimits(
  type: ChartType,
  stacked: boolean,
  data: YValue | undefined,
  x: YValue | undefined,
  series: YValue | undefined,
  lineOf: (k: string) => number,
  fenceLine: number,
  fail: BlockFail,
): boolean {
  const isPie = type === 'pie' || type === 'donut';
  const fromData = data !== undefined && data.kind === 'map';
  const itemLines = fromData ? data.entries.map((e) => e.line) : x?.kind === 'seq' ? x.items.map((i) => i.line) : [];
  const count = itemLines.length;
  const seriesCount = fromData ? 1 : (seqLength(series) ?? 0);
  const at = (i: number) => itemLines[i] ?? fenceLine;
  if (seriesCount > CHART_MAX_SERIES) {
    fail(`图表最多 ${CHART_MAX_SERIES} 个系列，现在有 ${seriesCount} 个`, lineOf('series'), 'series', '只留最重要的几个系列，其余合成「其他」或拆成几张图');
    return false;
  }
  if (isPie) {
    if (seriesCount > 1) {
      fail(`${type} 图只能有一个系列，现在有 ${seriesCount} 个`, lineOf('series'), 'series', '饼图写成 data: { 名称: 数值, … }；要比较几组数据用柱状图（type: bar）');
      return false;
    }
    if (count > CHART_MAX_SLICES) {
      fail(`${type} 图最多 ${CHART_MAX_SLICES} 块，现在有 ${count} 块`, at(CHART_MAX_SLICES), 'data', '把小的几块合成「其他」；类别很多时用横向柱状图（type: bar，horizontal: true）');
      return false;
    }
    return true;
  }
  const max = type === 'bar' ? CHART_MAX_BARS : CHART_MAX_POINTS;
  if (count > max) {
    const what = type === 'bar' ? '类别' : '点';
    fail(`${type} 图最多 ${max} 个${what}，现在有 ${count} 个`, at(max), fromData ? 'data' : 'x', type === 'bar' ? '只留最重要的几项，或者按周、按月汇总；很多个点的趋势用折线图（type: line）' : '按天、按周汇总后再画');
    return false;
  }
  if (type === 'bar' && !stacked && seriesCount > 1 && count * seriesCount > CHART_MAX_GROUPED_BARS) {
    fail(
      `分组柱状图最多 ${CHART_MAX_GROUPED_BARS} 根柱子（类别数 × 系列数），现在是 ${count} × ${seriesCount}`,
      lineOf('series'),
      'series',
      '减少类别或系列；看构成用 stacked: true；看趋势用折线图（type: line）',
    );
    return false;
  }
  return true;
}

interface ChartData {
  categories: string[];
  series: ChartSeries[];
  /** 每个类别所在行（指出第 N 项在哪）。 */
  lines: number[];
}

/** 读数据：单系列简写 data: { 名称: 数值 }，或者多系列 x + series。 */
function readData(
  data: YValue | undefined,
  x: YValue | undefined,
  series: YValue | undefined,
  lineOf: (k: string) => number,
  fenceLine: number,
  fail: BlockFail,
): ChartData | null {
  const hasData = data !== undefined && !isEmptyValue(data);
  const hasX = x !== undefined && !isEmptyValue(x);
  const hasSeries = series !== undefined && !isEmptyValue(series);
  if (hasData && (hasX || hasSeries)) {
    fail('图表的 data 和 x、series 只能写一种', lineOf('data'), 'data', SHAPE_HINT);
    return null;
  }
  if (hasData) {
    if (data.kind !== 'map') {
      fail('图表的 data 要写成「名称: 数值」，每项一行，或者写成 { 名称: 数值, … }', data.line, 'data', SHAPE_HINT);
      return null;
    }
    if (data.entries.length === 0) {
      fail('图表的 data 是空的', data.line, 'data', SHAPE_HINT);
      return null;
    }
    const categories: string[] = [];
    const values: number[] = [];
    const lines: number[] = [];
    for (const e of data.entries) {
      const name = readText({ kind: 'scalar', value: e.key, text: e.key, line: e.line }, `图表 data 的名称「${shortText(e.key)}」`, 'data', CHART_LABEL_MAX, fail);
      if (name === null) fail('图表 data 里有一项没有名称', e.line, 'data', '写成「名称: 数值」');
      const n = readNumber(e.value, `「${shortText(e.key)}」的数值`, 'data', fail);
      if (name && n !== undefined) {
        categories.push(name);
        values.push(n);
      }
      lines.push(e.line);
    }
    return { categories, series: [{ name: '', values }], lines };
  }
  if (!hasX || !hasSeries) {
    fail(hasX ? '图表写了 x，缺少 series' : hasSeries ? '图表写了 series，缺少 x' : '图表缺少数据', hasX ? lineOf('x') : hasSeries ? lineOf('series') : fenceLine, hasX ? 'series' : hasSeries ? 'x' : 'data', SHAPE_HINT);
    return null;
  }
  if (x.kind !== 'seq' || x.items.length === 0) {
    fail('图表的 x 要写成列表，例如 x: [1月, 2月, 3月]', x.line, 'x', SHAPE_HINT);
    return null;
  }
  const categories: string[] = [];
  const lines: number[] = [];
  x.items.forEach((item, i) => {
    const label = readText(item, `图表 x 的第 ${i + 1} 项`, 'x', CHART_LABEL_MAX, fail);
    if (label === null) fail(`图表 x 的第 ${i + 1} 项是空的`, item.line, 'x', '每个类别都要有名称');
    if (label) categories.push(label);
    lines.push(item.line);
  });
  if (series.kind !== 'seq' || series.items.length === 0) {
    fail('图表的 series 要写成列表，每项 { name, data: [数值, …] }', series.line, 'series', SHAPE_HINT);
    return null;
  }
  const out: ChartSeries[] = [];
  const names = new Set<string>();
  const multi = series.items.length > 1;
  series.items.forEach((item, i) => {
    const nth = `图表的第 ${i + 1} 个系列`;
    if (item.kind !== 'map') {
      fail(`${nth}要写成 { name, data: [数值, …] }`, item.line, 'series', SHAPE_HINT);
      return;
    }
    const sf = entriesOf(item);
    for (const e of item.entries) {
      if (!SERIES_FIELDS.includes(e.key)) fail(`${nth}的字段 ${e.key} 不认识`, e.line, e.key, `每个系列只写 ${SERIES_FIELDS.join('、')}`);
    }
    const name = readText(sf.get('name')?.value, `${nth}的 name`, 'name', CHART_LABEL_MAX, fail);
    if (name === null && multi) fail(`${nth}缺少 name`, item.line, 'name', '有几个系列时每个都要写 name，图例里显示它');
    if (name && names.has(name)) fail(`系列名「${shortText(name)}」写了两次`, item.line, 'name', '每个系列的 name 不能重复');
    if (name) names.add(name);
    const d = sf.get('data')?.value;
    if (!d || d.kind !== 'seq') {
      fail(`${nth}的 data 要写成数值列表，例如 data: [12, 18, 9]`, d?.line ?? item.line, 'data', SHAPE_HINT);
      return;
    }
    if (d.items.length !== x.items.length) {
      fail(`${nth}有 ${d.items.length} 个数值，x 有 ${x.items.length} 个类别，要一样多`, d.line, 'data', '每个类别对应一个数值，按 x 的顺序写');
      return;
    }
    const values: number[] = [];
    d.items.forEach((n, k) => {
      const value = readNumber(n, `${nth}的第 ${k + 1} 个数值`, 'data', fail);
      if (value !== undefined) values.push(value);
    });
    out.push({ name: name ?? '', values });
  });
  return { categories, series: out, lines };
}

/** 数字（YAML 的数字，不是字符串），绝对值在 CHART_VALUE_MIN 到 CHART_VALUE_MAX 之间或者是 0。 */
function readNumber(value: YValue, what: string, field: string, fail: BlockFail): number | undefined {
  if (value.kind === 'scalar' && typeof value.value === 'number' && Number.isFinite(value.value)) {
    const a = Math.abs(value.value);
    if (a === 0 || (a >= CHART_VALUE_MIN && a <= CHART_VALUE_MAX)) return value.value;
    fail(`${what}是 ${shortText(value.text)}，${a > CHART_VALUE_MAX ? '太大了' : '太小了'}`, value.line, field, RANGE_HINT);
    return undefined;
  }
  const shown = value.kind === 'scalar' ? (value.value === null ? '空的' : `「${shortText(value.text)}」`) : '一个列表或字段';
  fail(`${what}要是数字，现在是${shown}`, value.line, field, '只写数字（例如 12、-3.5、1e6），单位写在 unit 里，不要写 12% 或 "12"');
  return undefined;
}
