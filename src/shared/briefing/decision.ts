import type { Code } from 'mdast';
import { forbiddenChar, type IssueCollector } from './issues';
import { OTHER_OPTION_ID, type Decision, type DecisionOption, type DecisionType } from './types';
import { entriesOf, isEmptyValue, parseYaml, scalarString, type YEntry, type YValue } from './yaml';

/** 选择题 id 和选项 id 的规则。 */
export const DECISION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const KNOWN_FIELDS = [
  'id',
  'question',
  'type',
  'options',
  'recommended',
  'reason',
  'allow_other',
  'required',
  'minor',
  'min',
  'max',
  'placeholder',
];
const OPTION_FIELDS = ['id', 'label', 'detail'];
/** 保留 id：_other 是「其他」；__proto__ 用作对象键时会改原型。 */
const RESERVED_IDS = new Set([OTHER_OPTION_ID, '__proto__']);

const DECISION_EXAMPLE = [
  '```decision',
  'id: retention',
  'question: 备份保留多久？',
  'type: single',
  'options: [7 天, 30 天, 90 天]',
  'recommended: 30 天',
  '```',
].join('\n');
const ID_HINT = 'id 只能用字母、数字、_ 和 -，1–64 位，页面内唯一，例如：id: storage';
const TYPE_HINT = 'type 写 single（单选）、multi（多选）或 text（自由填写）';
const OPTIONS_HINT =
  'options 简写成 [7 天, 30 天, 90 天]，或逐项写 - { id: s3, label: 对象存储, detail: 补充说明 }';

/** lang 为 decision 的代码块（不区分大小写）。 */
export function isDecisionCode(node: Code): boolean {
  return node.lang?.toLowerCase() === 'decision';
}

/**
 * 解析一个 ```decision 块。有任何错误时返回 null（错误已记入 issues），不进入 decisions。
 * @param seenIds 本页已出现的题目 id → 所在行，用来查重
 */
export function parseDecision(
  code: Code,
  blockId: string,
  seenIds: Map<string, number>,
  issues: IssueCollector,
): Decision | null {
  const fenceLine = code.position?.start.line ?? 1;
  const errorsBefore = issues.errors.length;
  const fail = (message: string, line: number, field?: string, hint?: string): void =>
    issues.error('invalid_decision', message, 'decision', { line, field, hint });
  const ignored = (name: string, field: string, line: number, why: string): void =>
    issues.warn('ignored_field', `${name} 的 ${field} ${why}，已忽略`, 'decision', { line, field });

  const parsed = parseYaml(code.value, fenceLine + 1);
  if (!parsed.ok) {
    fail(`选择题的 YAML 写法有误：${parsed.message}`, parsed.line, undefined, `检查缩进和冒号，例如：\n${DECISION_EXAMPLE}`);
    return null;
  }
  const root = parsed.root;
  if (root === null || root.kind !== 'map') {
    fail('选择题的内容要写成「字段: 值」的形式', root?.line ?? fenceLine, undefined, `例如：\n${DECISION_EXAMPLE}`);
    return null;
  }
  const f = entriesOf(root);

  // id
  let id: string | null = null;
  const idEntry = f.get('id');
  if (!idEntry || isEmptyValue(idEntry.value)) {
    fail(`第 ${fenceLine} 行的选择题缺少 id`, fenceLine, 'id', ID_HINT);
  } else {
    const s = scalarString(idEntry.value);
    const line = idEntry.value.line;
    if (s === undefined || !DECISION_ID_RE.test(s)) {
      fail(`选择题 id「${s ?? ''}」不合法`, line, 'id', ID_HINT);
    } else if (RESERVED_IDS.has(s)) {
      fail(`选择题 id 不能用保留字 ${s}`, line, 'id', ID_HINT);
    } else if (seenIds.has(s)) {
      fail(`选择题 id「${s}」和第 ${seenIds.get(s)} 行的选择题重复`, line, 'id', 'id 在页面内必须唯一，给这道题换一个 id');
    } else {
      id = s;
      seenIds.set(s, fenceLine);
    }
  }
  const name = id ? `选择题 ${id}` : `第 ${fenceLine} 行的选择题`;

  for (const entry of root.entries) {
    if (!KNOWN_FIELDS.includes(entry.key)) {
      issues.warn('unknown_field', `${name} 的字段 ${entry.key} 不认识，已忽略`, 'decision', {
        line: entry.line,
        field: entry.key,
        hint: `选择题支持的字段：${KNOWN_FIELDS.join('、')}`,
      });
    }
  }

  // question
  const questionEntry = f.get('question');
  const question = questionEntry ? scalarString(questionEntry.value) : undefined;
  if (!question) {
    fail(`${name} 缺少 question`, questionEntry?.value.line ?? fenceLine, 'question', '加一行 question: 要用户回答的问题');
  } else {
    rejectForbidden(question, false, `${name} 的 question `, questionEntry!.value.line, 'question', fail);
  }

  // options（先读，type 的默认值依赖它）
  const optionsEntry = f.get('options');
  const optionsWritten = optionsEntry !== undefined && !isEmptyValue(optionsEntry.value);
  const optionErrorsBefore = issues.errors.length;
  let options = optionsWritten ? readOptions(optionsEntry, name, fail, issues) : [];
  const optionsOk = issues.errors.length === optionErrorsBefore;

  // type
  let type: DecisionType;
  const typeEntry = f.get('type');
  if (!typeEntry || isEmptyValue(typeEntry.value)) {
    type = optionsWritten ? 'single' : 'text';
    issues.warn('missing_field', `${name} 没写 type，按 ${type} 处理`, 'decision', {
      line: fenceLine,
      field: 'type',
      hint: TYPE_HINT,
    });
  } else {
    const t = scalarString(typeEntry.value);
    if (t === 'single' || t === 'multi' || t === 'text') {
      type = t;
    } else {
      fail(`${name} 的 type「${t ?? ''}」不支持`, typeEntry.value.line, 'type', TYPE_HINT);
      type = optionsWritten ? 'single' : 'text';
    }
  }

  if (type === 'text') {
    if (optionsWritten) ignored(name, 'options', optionsEntry.value.line, '只对单选、多选题有效');
    options = [];
  } else if (!optionsWritten) {
    fail(`${name} 是${type === 'single' ? '单选' : '多选'}题，缺少 options`, fenceLine, 'options', OPTIONS_HINT);
  } else if (optionsOk && options.length < 2) {
    fail(`${name} 至少要 2 个选项，现在只有 ${options.length} 个`, optionsEntry.value.line, 'options', OPTIONS_HINT);
  }

  const allowOther = readBool(f.get('allow_other'), false, name, fail);
  let required = readBool(f.get('required'), true, name, fail);
  let minor = readBool(f.get('minor'), false, name, fail);
  if (type === 'text' && allowOther) ignored(name, 'allow_other', f.get('allow_other')!.line, '只对单选、多选题有效');

  // min / max
  let min = readCount(f.get('min'), name, fail);
  let max = readCount(f.get('max'), name, fail);
  if (type !== 'multi') {
    for (const key of ['min', 'max'] as const) {
      const entry = f.get(key);
      if (entry && !isEmptyValue(entry.value)) ignored(name, key, entry.line, '只对多选题有效');
    }
    min = null;
    max = null;
  } else {
    if (min !== null && max !== null && min > max) {
      fail(`${name} 的 min（${min}）大于 max（${max}）`, f.get('min')!.value.line, 'min', 'min 要小于或等于 max');
    }
    const choices = options.length + (allowOther ? 1 : 0);
    if (optionsOk && min !== null && min > choices) {
      fail(`${name} 的 min（${min}）超过了可选项的数量（${choices}）`, f.get('min')!.value.line, 'min', 'min 不能超过选项数');
    }
  }

  // recommended
  let recommended: string[] = [];
  const recEntry = f.get('recommended');
  if (recEntry && !isEmptyValue(recEntry.value)) {
    if (type === 'text') ignored(name, 'recommended', recEntry.line, '对自由填写题无效');
    else if (optionsOk) recommended = resolveRecommended(recEntry.value, type, options, name, fail);
  }
  // 推荐项要能直接作为答案提交，所以个数也要满足 min / max（min > max 时上面已报错，这里不重复）
  if (type === 'multi' && recommended.length > 0 && (min === null || max === null || min <= max)) {
    const tooMany = max !== null && recommended.length > max;
    const tooFew = min !== null && recommended.length < min;
    if (tooMany || tooFew) {
      const limits = [min !== null ? `至少 ${min} 项` : '', max !== null ? `最多 ${max} 项` : ''].filter(Boolean).join('、');
      fail(
        `${name} 推荐了 ${recommended.length} 项，${tooMany ? `超过了 max（${max}）` : `少于 min（${min}）`}`,
        recEntry!.value.line,
        'recommended',
        `多选题 recommended 的个数要符合 min / max 的限制（${limits}），或者调整 min / max`,
      );
    }
  }

  // 细项：一律不是必答；单选、多选的细项不展开就按推荐办，没有推荐时按普通的可不答题处理
  if (minor) {
    const requiredEntry = f.get('required');
    if (required && requiredEntry && !isEmptyValue(requiredEntry.value)) {
      issues.warn('ignored_field', `${name} 是细项（minor: true），细项不用必答，required: true 已忽略`, 'decision', {
        line: requiredEntry.line,
        field: 'required',
        hint: '细项收成一行、不展开就按推荐办，不要求作答；要机主一定作答的题去掉 minor',
      });
    }
    required = false;
    if (type !== 'text' && recommended.length === 0 && issues.errors.length === errorsBefore) {
      issues.warn('ignored_field', `${name} 标了 minor: true 却没写 recommended，已按普通的可不答题处理`, 'decision', {
        line: f.get('minor')!.line,
        field: 'minor',
        hint: '细项不展开就按推荐办，单选、多选的细项要写 recommended；没有合适的推荐就去掉 minor，让机主自己选',
      });
      minor = false;
    }
  }

  const reason = readOptionalText(f.get('reason'), name, fail);
  const placeholder = readOptionalText(f.get('placeholder'), name, fail);

  if (issues.errors.length > errorsBefore || id === null || !question) return null;
  return {
    id,
    question,
    type,
    options,
    recommended,
    reason,
    allowOther: type === 'text' ? false : allowOther,
    required,
    minor,
    min,
    max,
    placeholder,
    line: fenceLine,
    blockId,
  };
}

type Fail = (message: string, line: number, field?: string, hint?: string) => void;

function readOptions(entry: YEntry, name: string, fail: Fail, issues: IssueCollector): DecisionOption[] {
  const v = entry.value;
  if (v.kind !== 'seq') {
    fail(`${name} 的 options 要写成列表`, v.line, 'options', OPTIONS_HINT);
    return [];
  }
  const out: DecisionOption[] = [];
  const idLines = new Map<string, number>();
  const labelLines = new Map<string, number>();
  v.items.forEach((item, i) => {
    const nth = `第 ${i + 1} 个选项`;
    // 简写项和没写 id 的完整写法都按它在列表里的位置编号
    let id = `o${i + 1}`;
    let label: string | undefined;
    let labelLine = item.line;
    let detail: string | null = null;
    if (item.kind === 'scalar') {
      label = item.text.trim();
    } else if (item.kind === 'map') {
      const f = entriesOf(item);
      for (const e of item.entries) {
        if (!OPTION_FIELDS.includes(e.key)) {
          issues.warn('unknown_field', `${name} ${nth}的字段 ${e.key} 不认识，已忽略`, 'decision', {
            line: e.line,
            field: 'options',
            hint: '完整写法的选项只支持 id、label、detail',
          });
        }
      }
      const idEntry = f.get('id');
      if (idEntry && !isEmptyValue(idEntry.value)) {
        const s = scalarString(idEntry.value);
        if (s === undefined || !DECISION_ID_RE.test(s) || RESERVED_IDS.has(s)) {
          fail(`${name} ${nth}的 id「${s ?? ''}」不合法`, idEntry.value.line, 'options', `选项 ${ID_HINT}，不能用 ${OTHER_OPTION_ID}`);
          return;
        }
        id = s;
      }
      const labelEntry = f.get('label');
      label = labelEntry ? scalarString(labelEntry.value) : undefined;
      if (labelEntry) labelLine = labelEntry.value.line;
      const detailEntry = f.get('detail');
      if (detailEntry && !isEmptyValue(detailEntry.value)) {
        const d = scalarString(detailEntry.value);
        if (d === undefined) {
          fail(`${name} ${nth}的 detail 要写成一段文字`, detailEntry.value.line, 'options', OPTIONS_HINT);
          return;
        }
        if (rejectForbidden(d, true, `${name} ${nth}的 detail `, detailEntry.value.line, 'options', fail)) return;
        detail = d || null;
      }
    } else {
      fail(`${name} ${nth}的写法不对`, item.line, 'options', OPTIONS_HINT);
      return;
    }
    if (!label) {
      fail(`${name} ${nth}缺少 label`, item.line, 'options', OPTIONS_HINT);
      return;
    }
    if (rejectForbidden(label, false, `${name} ${nth}的 label `, labelLine, 'options', fail)) return;
    if (idLines.has(id)) {
      fail(`${name} ${nth}的 id「${id}」和第 ${idLines.get(id)} 行的选项重复`, item.line, 'options', '选项 id 在同一道题里必须唯一');
      return;
    }
    if (labelLines.has(label)) {
      fail(`${name} ${nth}「${label}」和第 ${labelLines.get(label)} 行的选项重复`, item.line, 'options', '同一道题的选项文字不能重复');
      return;
    }
    idLines.set(id, item.line);
    labelLines.set(label, item.line);
    out.push({ id, label, detail });
  });
  return out;
}

/** recommended 写 id 或 label（多选可以是列表），解析成选项 id。先按 id 找，再按 label 找。 */
function resolveRecommended(
  v: YValue,
  type: DecisionType,
  options: DecisionOption[],
  name: string,
  fail: Fail,
): string[] {
  const available = options.map((o) => (o.id === o.label ? o.id : `${o.label}（${o.id}）`)).join('、');
  const hint = `recommended 写选项的 id 或 label，例如：recommended: ${options[0]?.label ?? '选项'}。可选：${available}`;
  const values = v.kind === 'seq' ? v.items : [v];
  if (v.kind === 'map' || values.some((x) => x.kind !== 'scalar')) {
    fail(`${name} 的 recommended 写法不对`, v.line, 'recommended', hint);
    return [];
  }
  const out: string[] = [];
  for (const item of values) {
    const s = scalarString(item) ?? '';
    const option = options.find((o) => o.id === s) ?? options.find((o) => o.label === s);
    if (!option) {
      fail(`${name} 的 recommended「${s}」不是它的选项`, item.line, 'recommended', hint);
      return [];
    }
    if (!out.includes(option.id)) out.push(option.id);
  }
  if (type === 'single' && out.length > 1) {
    fail(`${name} 是单选题，recommended 只能写一个选项`, v.line, 'recommended', hint);
    return [];
  }
  return out;
}

function readBool(entry: YEntry | undefined, fallback: boolean, name: string, fail: Fail): boolean {
  if (!entry || isEmptyValue(entry.value)) return fallback;
  const v = entry.value;
  if (v.kind === 'scalar' && typeof v.value === 'boolean') return v.value;
  fail(`${name} 的 ${entry.key} 要写 true 或 false`, v.line, entry.key, `例如：${entry.key}: ${fallback ? 'false' : 'true'}`);
  return fallback;
}

/** min / max：非负整数，没写为 null。 */
function readCount(entry: YEntry | undefined, name: string, fail: Fail): number | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const v = entry.value;
  if (v.kind === 'scalar' && typeof v.value === 'number' && Number.isSafeInteger(v.value) && v.value >= 0) return v.value;
  fail(`${name} 的 ${entry.key} 要写非负整数`, v.line, entry.key, `例如：${entry.key}: ${entry.key === 'min' ? 1 : 2}`);
  return null;
}

function readOptionalText(entry: YEntry | undefined, name: string, fail: Fail): string | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const s = scalarString(entry.value);
  if (s === undefined) {
    fail(`${name} 的 ${entry.key} 要写成一段文字`, entry.value.line, entry.key);
    return null;
  }
  if (rejectForbidden(s, true, `${name} 的 ${entry.key} `, entry.value.line, entry.key, fail)) return null;
  return s || null;
}

/**
 * 有不允许的字符（控制字符、双向文本控制字符）时报错并返回 true。
 * multiline 为 true 时允许换行和制表符（reason、detail、placeholder）；单行（question、label）都不允许。
 */
function rejectForbidden(text: string, multiline: boolean, what: string, line: number, field: string, fail: Fail): boolean {
  const bad = forbiddenChar(text, multiline);
  if (bad === null) return false;
  fail(
    `${what}含有不允许的字符 ${bad}`,
    line,
    field,
    multiline ? '只能写可见文字、换行和制表符，去掉其他控制字符' : '只能写一行可见文字，去掉换行和控制字符',
  );
  return true;
}
