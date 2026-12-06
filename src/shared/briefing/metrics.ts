import type { Code } from 'mdast';
import { charCount, forbiddenChar, type IssueCollector } from './issues';
import type { MetricItem } from './types';
import { entriesOf, isEmptyValue, parseYaml, type YEntry, type YValue } from './yaml';

/** 关键数字最多几项。 */
export const METRICS_MAX = 12;
/** label、value 最多几个字；detail 最多几个字。 */
export const METRIC_LABEL_MAX = 30;
export const METRIC_VALUE_MAX = 30;
export const METRIC_DETAIL_MAX = 60;

const ITEM_FIELDS = ['label', 'value', 'detail'];

const METRICS_EXAMPLE = ['```metrics', '改动文件: 42', '测试: 912 项通过', '首屏增长: +3.1 KB', '```'].join('\n');
const FULL_EXAMPLE = ['```metrics', '- { label: 测试, value: 912 项通过, detail: 新增 36 项 }', '- { label: 首屏增长, value: +3.1 KB }', '```'].join('\n');
const SHAPE_HINT = `每行写「名称: 数值」，例如：\n${METRICS_EXAMPLE}\n需要说明时用完整写法：\n${FULL_EXAMPLE}`;
const QUOTE_HINT = '值里有「: 」「#」，或以引号、[、{ 开头时，把整个值用引号包起来';

/** lang 为 metrics 的代码块（不区分大小写）。 */
export function isMetricsCode(node: Code): boolean {
  return node.lang?.toLowerCase() === 'metrics';
}

type Fail = (message: string, line: number, field?: string, hint?: string) => void;

/**
 * 解析一个顶层的 ```metrics 块。简写是 YAML map（名称: 数值，保持书写顺序），完整写法是列表，每项 { label, value, detail }。
 * 数值保留 YAML 标量的原文（0.50 不会变成 0.5）。写得不对时返回 null，渲染端按普通代码块显示：
 * 问题只记成警告、不拒收（以前 ```metrics 只是普通代码块，已经在用它放别的内容的 Agent 不能因此发布失败）。
 */
export function parseMetrics(code: Code, issues: IssueCollector): MetricItem[] | null {
  const fenceLine = code.position?.start.line ?? 1;
  let failed = false;
  const fail: Fail = (message, line, field, hint) => {
    failed = true;
    issues.warn('invalid_metrics', `${message}，按普通代码块显示`, 'metrics', { line, field, hint });
  };

  const parsed = parseYaml(code.value, fenceLine + 1);
  if (!parsed.ok) {
    fail(`关键数字的 YAML 写法有误：${parsed.message}`, parsed.line, undefined, `${QUOTE_HINT}。${SHAPE_HINT}`);
    return null;
  }
  const root = parsed.root;
  if (root === null) {
    fail(`第 ${fenceLine} 行的关键数字是空的`, fenceLine, undefined, SHAPE_HINT);
    return null;
  }

  const items: MetricItem[] = [];
  /** 每一项所在行，用来指出第 13 项在哪。 */
  const lines: number[] = [];
  if (root.kind === 'map') {
    for (const entry of root.entries) {
      const name = `「${shortName(entry.key)}」`;
      const label = readText(entry.key, entry.line, 'label', METRIC_LABEL_MAX, `${name}的名称`, fail);
      const value = readValue(entry, name, fail);
      if (label !== null && value !== null) items.push({ label, value, detail: null });
      lines.push(entry.line);
    }
  } else if (root.kind === 'seq') {
    root.items.forEach((item, i) => {
      const nth = `关键数字第 ${i + 1} 项`;
      lines.push(item.line);
      if (item.kind !== 'map') {
        fail(`${nth}要写成 { label, value, detail }`, item.line, undefined, SHAPE_HINT);
        return;
      }
      for (const e of item.entries) {
        if (!ITEM_FIELDS.includes(e.key)) {
          issues.warn('unknown_field', `${nth}的字段 ${e.key} 不认识，已忽略`, 'metrics', {
            line: e.line,
            field: e.key,
            hint: `完整写法每项只支持 ${ITEM_FIELDS.join('、')}；简写不用加「- 」，直接每行写「名称: 数值」`,
          });
        }
      }
      const f = entriesOf(item);
      const labelEntry = f.get('label');
      let label: string | null = null;
      if (!labelEntry || isEmptyValue(labelEntry.value)) {
        fail(`${nth}缺少 label`, item.line, 'label', SHAPE_HINT);
      } else if (labelEntry.value.kind !== 'scalar') {
        fail(`${nth}的 label 要写成一行文字`, labelEntry.value.line, 'label', SHAPE_HINT);
      } else {
        label = readText(labelEntry.value.text, labelEntry.value.line, 'label', METRIC_LABEL_MAX, `${nth}的 label `, fail);
      }
      const valueEntry = f.get('value');
      const value = valueEntry ? readValue(valueEntry, nth, fail) : null;
      if (!valueEntry) fail(`${nth}缺少 value`, item.line, 'value', SHAPE_HINT);
      let detail: string | null = null;
      const detailEntry = f.get('detail');
      if (detailEntry && !isEmptyValue(detailEntry.value)) {
        if (detailEntry.value.kind !== 'scalar') {
          fail(`${nth}的 detail 要写成一行文字`, detailEntry.value.line, 'detail', SHAPE_HINT);
        } else if (detailEntry.value.text.trim()) {
          detail = readText(detailEntry.value.text, detailEntry.value.line, 'detail', METRIC_DETAIL_MAX, `${nth}的 detail `, fail);
        }
      }
      if (label !== null && value !== null) items.push({ label, value, detail });
    });
  } else {
    fail('关键数字要写成「名称: 数值」，每行一项', root.line, undefined, SHAPE_HINT);
    return null;
  }

  const count = lines.length;
  if (count === 0) {
    fail(`第 ${fenceLine} 行的关键数字是空的`, fenceLine, undefined, SHAPE_HINT);
  } else if (count > METRICS_MAX) {
    fail(`关键数字最多 ${METRICS_MAX} 项，现在有 ${count} 项`, lines[METRICS_MAX]!, undefined, '只留最关键的几项，其余写进正文或表格');
  }
  return failed ? null : items;
}

/** 数值：一个非空的标量，保留原文写法。 */
function readValue(entry: YEntry, name: string, fail: Fail): string | null {
  const v: YValue = entry.value;
  if (isEmptyValue(v)) {
    fail(`${name}缺少数值`, v.line, 'value', `写成「名称: 数值」，例如：测试: 912 项通过。${QUOTE_HINT}`);
    return null;
  }
  if (v.kind !== 'scalar') {
    fail(`${name}的数值要写成一行文字`, v.line, 'value', QUOTE_HINT);
    return null;
  }
  return readText(v.text, v.line, 'value', METRIC_VALUE_MAX, `${name}的数值`, fail);
}

/** 错误信息里引用名称时最多 20 个字，控制字符换成空格。 */
function shortName(s: string): string {
  const chars = [...s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()];
  return chars.length > 20 ? `${chars.slice(0, 20).join('')}…` : chars.join('');
}

/** 单行纯文本：去掉首尾空白，非空、不超长、没有换行和控制字符；不合格时报错并返回 null。 */
function readText(raw: string, line: number, field: string, max: number, what: string, fail: Fail): string | null {
  const text = raw.trim();
  if (!text) {
    fail(`${what}是空的`, line, field, SHAPE_HINT);
    return null;
  }
  const bad = forbiddenChar(text, false);
  if (bad !== null) {
    fail(`${what}含有不允许的字符 ${bad}`, line, field, '只能写一行可见文字，去掉换行和控制字符');
    return null;
  }
  const n = charCount(text);
  if (n > max) {
    fail(`${what}有 ${n} 个字，超过了 ${max} 字`, line, field, `${field} 最多 ${max} 字；长的说明写进正文${field === 'detail' ? '' : '，或放到 detail 里'}`);
    return null;
  }
  return text;
}
