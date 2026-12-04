import { charCount, forbiddenChar, type IssueCollector } from './issues';
import { SLUG_RE, SUMMARY_MAX_CHARS, TITLE_MAX_CHARS, type AnnotationReply, type FrontMatter, type StageInfo } from './types';
import { entriesOf, isEmptyValue, parseYaml, scalarString, type YEntry, type YValue } from './yaml';

const KNOWN_FIELDS = ['title', 'summary', 'stage', 'recommendation', 'path', 'slug', 'replies'];

/** 没有 front matter 时 hint 里给的完整写法。 */
export const FRONT_MATTER_EXAMPLE = [
  '---',
  'title: 数据库每日备份方案',
  'summary: 一句话说明这是什么事、需要用户决定什么（200 字以内）',
  '# 以下可选',
  'path: /基础设施/备份',
  'slug: db-daily-backup',
  'stage: { steps: [调研, 出方案, 实施, 验收], current: 出方案 }',
  'recommendation: 你推荐的做法',
  '---',
].join('\n');

const STAGE_EXAMPLE = 'stage: { steps: [调研, 出方案, 实施, 验收], current: 出方案 }';
const SLUG_HINT = 'slug 只能用小写字母、数字和连字符，1–80 位，不能以连字符开头或结尾，例如：slug: db-daily-backup';
const REPLIES_EXAMPLE = 'replies:\n  - { annotation: an_xxx, reply: 已按你的意见修改 }';

/** 文件里完全没有 front matter。 */
export function reportMissingFrontMatter(issues: IssueCollector, startsWithFence: boolean): void {
  const lead = startsWithFence
    ? '文件开头的 front matter 没有正确结束（要用单独一行 --- 收尾），按没有 front matter 处理'
    : '文件开头缺少 front matter';
  const hint = `在文件最开头写 front matter，例如：\n${FRONT_MATTER_EXAMPLE}`;
  issues.error('missing_field', `${lead}，缺少 title`, 'format', { line: 1, field: 'title', hint });
  issues.error('missing_field', `${lead}，缺少 summary`, 'format', { line: 1, field: 'summary', hint });
}

/**
 * 解析并校验 front matter。
 * @param value yaml 节点的内容（不含 --- 两行）
 * @param fenceLine 开头 --- 所在的行号
 * @returns YAML 无法解析或不是 key: value 形式时为 null，否则尽量给出各字段（不合法的字段为 null / 空）
 */
export function parseFrontMatter(value: string, fenceLine: number, issues: IssueCollector): FrontMatter | null {
  const parsed = parseYaml(value, fenceLine + 1);
  if (!parsed.ok) {
    issues.error('invalid_front_matter', `front matter 的 YAML 写法有误：${parsed.message}`, 'format', {
      line: parsed.line,
      hint: '检查缩进和冒号；值里含有「: 」「#」或以 [ { 开头时，把整个值用引号包起来',
    });
    return null;
  }

  const root = parsed.root;
  if (root === null) {
    reportMissingRequired(issues, fenceLine, ['title', 'summary']);
    return null;
  }
  if (root.kind !== 'map') {
    issues.error('invalid_front_matter', 'front matter 要写成「字段: 值」的形式', 'format', {
      line: root.line,
      hint: `例如：\n${FRONT_MATTER_EXAMPLE}`,
    });
    return null;
  }

  const fields = entriesOf(root);
  for (const entry of root.entries) {
    if (!KNOWN_FIELDS.includes(entry.key)) {
      issues.warn('unknown_field', `front matter 里的字段 ${entry.key} 不认识，已忽略`, 'format', {
        line: entry.line,
        field: entry.key,
        hint: `支持的字段：${KNOWN_FIELDS.join('、')}`,
      });
    }
  }

  const missing: string[] = [];
  const title = readText(fields.get('title'), 'title', TITLE_MAX_CHARS, false, issues, missing);
  const summary = readText(fields.get('summary'), 'summary', SUMMARY_MAX_CHARS, true, issues, missing);
  reportMissingRequired(issues, fenceLine, missing);

  return {
    title: title ?? '',
    summary: summary ?? '',
    stage: readStage(fields.get('stage'), issues),
    recommendation: readOptionalString(fields.get('recommendation'), 'recommendation', issues, true),
    path: readPath(fields.get('path'), issues),
    slug: readSlug(fields.get('slug'), issues),
    replies: readReplies(fields.get('replies'), issues),
  };
}

function reportMissingRequired(issues: IssueCollector, fenceLine: number, names: string[]): void {
  for (const name of names) {
    const hint =
      name === 'title'
        ? `在 front matter 里加一行 title: 页面标题（${TITLE_MAX_CHARS} 字以内）`
        : `在 front matter 里加一行 summary: 一句话说明这是什么事（${SUMMARY_MAX_CHARS} 字以内）`;
    issues.error('missing_field', `front matter 缺少 ${name}`, 'format', { line: fenceLine, field: name, hint });
  }
}

function typeError(issues: IssueCollector, entry: YEntry, field: string, message: string, hint: string): void {
  issues.error('invalid_front_matter', message, 'format', { line: entry.value.line, field, hint });
}

/** 有不允许的字符时报错并返回 true。multiline 为 true 时允许换行和制表符。 */
function rejectForbidden(issues: IssueCollector, entry: YEntry, field: string, text: string, multiline: boolean): boolean {
  const bad = forbiddenChar(text, multiline);
  if (bad === null) return false;
  typeError(
    issues,
    entry,
    field,
    `${field} 含有不允许的字符 ${bad}`,
    multiline ? `${field} 里只能有可见文字、换行和制表符，去掉其他控制字符` : `${field} 只能写一行可见文字，去掉换行和控制字符`,
  );
  return true;
}

/** 必填的文字（title 单行、summary 可多行）。没写或为空时记入 missing。 */
function readText(
  entry: YEntry | undefined,
  name: string,
  max: number,
  multiline: boolean,
  issues: IssueCollector,
  missing: string[],
): string | null {
  if (!entry || isEmptyValue(entry.value)) {
    missing.push(name);
    return null;
  }
  const text = scalarString(entry.value);
  if (text === undefined) {
    typeError(issues, entry, name, `${name} 要写成一段文字`, `例如：${name}: ${name === 'title' ? '页面标题' : '一句话说明'}`);
    return null;
  }
  if (text === '') {
    missing.push(name);
    return null;
  }
  if (charCount(text) > max) {
    typeError(issues, entry, name, `${name} 最多 ${max} 字，现在是 ${charCount(text)} 字`, `把 ${name} 缩短到 ${max} 字以内，细节写进正文`);
    return null;
  }
  if (rejectForbidden(issues, entry, name, text, multiline)) return null;
  return text;
}

/** 可选文字。multiline 不传时不检查字符（path、slug 另有规则）。 */
function readOptionalString(
  entry: YEntry | undefined,
  name: string,
  issues: IssueCollector,
  multiline?: boolean,
): string | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const text = scalarString(entry.value);
  if (text === undefined) {
    typeError(issues, entry, name, `${name} 要写成一段文字`, `例如：${name}: ...`);
    return null;
  }
  if (text === '') return null;
  if (multiline !== undefined && rejectForbidden(issues, entry, name, text, multiline)) return null;
  return text;
}

/** path 原样保留（不去空白），规范化交给服务端。 */
function readPath(entry: YEntry | undefined, issues: IssueCollector): string | null {
  if (readOptionalString(entry, 'path', issues) === null || !entry) return null;
  return entry.value.kind === 'scalar' ? entry.value.text : null;
}

function readSlug(entry: YEntry | undefined, issues: IssueCollector): string | null {
  const slug = readOptionalString(entry, 'slug', issues);
  if (slug === null || !entry) return null;
  if (slug.startsWith('pg_')) {
    typeError(issues, entry, 'slug', `slug「${slug}」不能以 pg_ 开头（这是页面 id 的前缀）`, SLUG_HINT);
    return null;
  }
  if (!SLUG_RE.test(slug)) {
    typeError(issues, entry, 'slug', `slug「${slug}」不合法`, SLUG_HINT);
    return null;
  }
  return slug;
}

function readStage(entry: YEntry | undefined, issues: IssueCollector): StageInfo | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const v = entry.value;
  if (v.kind !== 'map') {
    typeError(issues, entry, 'stage', 'stage 要写成 { steps: [...], current: ... }', `例如：${STAGE_EXAMPLE}`);
    return null;
  }
  const fields = entriesOf(v);
  for (const e of v.entries) {
    if (e.key !== 'steps' && e.key !== 'current') {
      issues.warn('unknown_field', `stage 里的字段 ${e.key} 不认识，已忽略`, 'format', {
        line: e.line,
        field: `stage.${e.key}`,
        hint: 'stage 只支持 steps 和 current',
      });
    }
  }

  const stepsEntry = fields.get('steps');
  const steps = stepsEntry ? readStringList(stepsEntry.value) : undefined;
  if (!stepsEntry || !steps || steps.length === 0) {
    issues.error('invalid_front_matter', 'stage.steps 要写成非空的步骤列表', 'format', {
      line: stepsEntry?.value.line ?? v.line,
      field: 'stage.steps',
      hint: `例如：${STAGE_EXAMPLE}`,
    });
    return null;
  }
  if (steps.some((step) => rejectForbidden(issues, stepsEntry, 'stage.steps', step, false))) return null;

  const currentEntry = fields.get('current');
  if (!currentEntry || isEmptyValue(currentEntry.value)) return { steps, current: null };
  const current = scalarString(currentEntry.value);
  if (current === undefined || !steps.includes(current)) {
    issues.error(
      'invalid_front_matter',
      current === undefined ? 'stage.current 要写成一个步骤名' : `stage.current「${current}」不在 steps 里`,
      'format',
      { line: currentEntry.value.line, field: 'stage.current', hint: `current 写 steps 里的一项：${steps.join('、')}` },
    );
    return null;
  }
  return { steps, current };
}

/** 每项都是非空标量的列表；否则 undefined。 */
function readStringList(v: YValue): string[] | undefined {
  if (v.kind !== 'seq') return undefined;
  const out: string[] = [];
  for (const item of v.items) {
    const s = scalarString(item);
    if (!s) return undefined;
    out.push(s);
  }
  return out;
}

function readReplies(entry: YEntry | undefined, issues: IssueCollector): AnnotationReply[] {
  if (!entry || isEmptyValue(entry.value)) return [];
  const v = entry.value;
  if (v.kind !== 'seq') {
    typeError(issues, entry, 'replies', 'replies 要写成列表', `例如：\n${REPLIES_EXAMPLE}`);
    return [];
  }
  const out: AnnotationReply[] = [];
  v.items.forEach((item, i) => {
    const field = `replies[${i}]`;
    if (item.kind !== 'map') {
      issues.error('invalid_front_matter', `replies 第 ${i + 1} 项要写成 { annotation, reply }`, 'format', {
        line: item.line,
        field,
        hint: `例如：\n${REPLIES_EXAMPLE}`,
      });
      return;
    }
    const fields = entriesOf(item);
    for (const e of item.entries) {
      if (e.key !== 'annotation' && e.key !== 'reply') {
        issues.warn('unknown_field', `replies 第 ${i + 1} 项的字段 ${e.key} 不认识，已忽略`, 'format', {
          line: e.line,
          field: `${field}.${e.key}`,
          hint: 'replies 的每一项只支持 annotation 和 reply',
        });
      }
    }
    const annotationEntry = fields.get('annotation');
    const replyEntry = fields.get('reply');
    const annotation = annotationEntry ? scalarString(annotationEntry.value) : undefined;
    const reply = replyEntry ? scalarString(replyEntry.value) : undefined;
    if (!annotation || !reply) {
      issues.error('invalid_front_matter', `replies 第 ${i + 1} 项要同时写 annotation（批注 id）和 reply（回复内容）`, 'format', {
        line: item.line,
        field: !annotation ? `${field}.annotation` : `${field}.reply`,
        hint: `例如：\n${REPLIES_EXAMPLE}`,
      });
      return;
    }
    out.push({ annotation, reply });
  });
  return out;
}
