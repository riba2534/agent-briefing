import { isSafeWebUrl } from '../safe-url';
import { charCount, forbiddenChar, IssueCollector, type DocsAnchor } from './issues';
import {
  CHANGES_MAX_CHARS,
  ITEM_STATES,
  isLiveType,
  NEXT_MAX_CHARS,
  NOTE_TEXT_MAX_CHARS,
  RELATED_LINK_LABEL_MAX,
  RELATED_LINKS_MAX,
  PAGE_TYPE_NOUN,
  REPORT_OUTCOMES,
  SLUG_RE,
  SUMMARY_MAX_CHARS,
  TITLE_MAX_CHARS,
  APPROVAL_ACTIONS,
  APPROVAL_EXECUTORS,
  APPROVAL_RISKS,
  APPROVAL_TARGET_MAX_CHARS,
  AUTOMATION_LEVELS,
  PROJECT_LIST_MAX,
  PROJECT_SCOPE_MAX_CHARS,
  PROJECT_TEXT_MAX_CHARS,
  isHardBoundaryAction,
  type ApprovalInfo,
  type AnnotationReply,
  type CommentReply,
  type FrontMatter,
  type ItemState,
  type LivePageType,
  type ParsedBriefing,
  type PageType,
  type ProjectInfo,
  type RefreshSpec,
  type RelatedLink,
  type ReportOutcome,
  type StageInfo,
} from './types';
import { entriesOf, isEmptyValue, parseYaml, scalarString, type YEntry, type YValue } from './yaml';

const KNOWN_FIELDS = [
  'title',
  'summary',
  'type',
  'stage',
  'recommendation',
  'path',
  'slug',
  'replies',
  'outcome',
  'links',
  'changes',
  'state',
  'next',
  'due',
  'refresh',
  'item',
  'project',
  'approval',
];

/** 只用于汇报的字段：方案里写了只给警告、忽略。 */
const REPORT_ONLY_FIELDS = ['outcome', 'links'];

/** 只用于事项的字段：其他类型里写了只给警告、忽略（state 在事项里必填）。 */
const ITEM_ONLY_FIELDS = ['state', 'next', 'due'];
const ITEM_ONLY_HINT = '一件持续推进的事请发成事项（type: item），方案、汇报用 item: <事项的 slug> 挂到它上面；不是就删掉这个字段';

/** 活页不用的字段：写了只给警告、忽略。 */
const NOT_FOR_LIVE_FIELDS = ['recommendation', 'outcome', 'replies', 'item', 'approval'];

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
const TYPE_HINT =
  'type 写 plan（方案：需要用户拍板，默认值，可以不写）、report（汇报：做完的事，用户看完点「已阅」）、item（事项：一件持续推进的事，放在看板上）或 display（展示页：定时刷新的摘要）';
const STATE_HINT =
  'state 写 needs_you（等你）、working（Agent 在做）、waiting（等外部）、on_hold（先放着）、done（已完结）之一，例如：state: working';
const DUE_HINT = 'due 写成 YYYY-MM-DD，例如：due: 2026-12-31';
const REFRESH_HINT = 'refresh 写一个数加单位 m（分钟）、h（小时）、d（天），1 分钟到 30 天，例如：refresh: 4h';
const ITEM_REF_HINT = 'item 写事项的 slug（小写字母、数字和连字符），例如：item: db-backup';
const OUTCOME_HINT = 'outcome 写 done（完成）、partial（部分完成）、blocked（受阻）、failed（失败）之一，例如：outcome: done';
const LINKS_EXAMPLE = 'links:\n  - { label: "PR #13", url: https://github.com/owner/repo/pull/13 }\n  - https://example.com/docs';
const SLUG_HINT = 'slug 只能用小写字母、数字和连字符，1–80 位，不能以连字符开头或结尾，例如：slug: db-daily-backup';
const REPLIES_EXAMPLE = 'replies:\n  - { annotation: an_xxx, reply: 已按你的意见修改 }\n  - { comment: 2, reply: 已按你的总评改成每周一次 }';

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
  const type = readType(fields.get('type'), issues);

  if (isLiveType(type)) {
    return {
      title: title ?? '',
      summary: summary ?? '',
      type,
      ...readLiveFields(fields, type, fenceLine, issues),
      path: readPath(fields.get('path'), issues),
      slug: readSlug(fields.get('slug'), issues),
      replies: [],
      commentReplies: [],
      recommendation: null,
      outcome: null,
      changes: readChanges(fields.get('changes'), issues),
      item: null,
      project: type === 'item' ? readProject(fields.get('project'), issues) : null,
      approval: null,
    };
  }

  let recommendation: string | null = null;
  let outcome: ReportOutcome | null = null;
  let links: RelatedLink[] = [];
  if (type === 'report') {
    // 汇报不显示 recommendation，只给警告；值照样读出来：上线前旧程序存下的「type: report + 选择题」按方案显示时还要用它
    recommendation = readOptionalString(fields.get('recommendation'), 'recommendation', issues, true);
    const rec = fields.get('recommendation');
    if (rec && !isEmptyValue(rec.value)) {
      issues.warn('ignored_field', '汇报不显示 recommendation，已忽略', 'report', {
        line: rec.line,
        field: 'recommendation',
        hint: '接下来的打算写进正文的「## 下一步」；需要用户拍板的事请另发一份方案（不写 type: report）',
      });
    }
    outcome = readOutcome(fields.get('outcome'), issues);
    links = readLinks(fields.get('links'), issues);
    warnIgnored(fields, ['approval'], 'approval', issues, () => 'approval 只用于方案（要用户同意的事），汇报里已忽略', '要用户批准一个动作就另发一份方案，用 item: <事项的 slug> 挂到同一件事上；汇报只写结果');
  } else {
    recommendation = readOptionalString(fields.get('recommendation'), 'recommendation', issues, true);
    warnIgnored(fields, REPORT_ONLY_FIELDS, 'report', issues, (name) => `${name} 只用于汇报（type: report），方案里已忽略`, '这是一份汇报就在 front matter 里加 type: report；是方案就删掉这个字段');
  }

  const only = (name: string) => (name === 'refresh' ? '事项和展示页（type: item / display）' : '事项（type: item）');
  warnIgnored(fields, [...ITEM_ONLY_FIELDS, 'refresh', 'project'], 'item', issues, (name) => `${name} 只用于${only(name)}，${PAGE_TYPE_NOUN[type]}里已忽略`, ITEM_ONLY_HINT);

  const replies = readReplies(fields.get('replies'), issues);
  return {
    title: title ?? '',
    summary: summary ?? '',
    type,
    stage: readStage(fields.get('stage'), issues),
    recommendation,
    path: readPath(fields.get('path'), issues),
    slug: readSlug(fields.get('slug'), issues),
    replies: replies.annotations,
    commentReplies: replies.comments,
    outcome,
    links,
    changes: readChanges(fields.get('changes'), issues),
    state: null,
    next: null,
    due: null,
    refresh: null,
    item: readItemRef(fields.get('item'), issues),
    project: null,
    approval: type === 'plan' ? readApproval(fields.get('approval'), issues) : null,
  };
}

/** 活页（事项、展示页）专有的字段：stage、state、next、due 只用于事项，links、refresh 两种都能用；活页不用的字段给警告。 */
function readLiveFields(
  fields: Map<string, YEntry>,
  type: LivePageType,
  fenceLine: number,
  issues: IssueCollector,
): Pick<FrontMatter, 'stage' | 'state' | 'next' | 'due' | 'refresh' | 'links'> {
  const noun = PAGE_TYPE_NOUN[type];
  warnIgnored(fields, NOT_FOR_LIVE_FIELDS, type, issues, (name) => `${noun}不用 ${name}，已忽略`, (name) =>
    name === 'item' ? 'item 只用于方案和汇报，把它们挂到某件事项上' : `${noun}没有批阅和结论：需要用户拍板的事另发一份方案（用 item: <事项的 slug> 挂到事项上），做完的事另发汇报`,
  );
  const links = readLinks(fields.get('links'), issues, type);
  const refresh = readRefresh(fields.get('refresh'), type, issues);
  if (type === 'display') {
    warnIgnored(fields, [...ITEM_ONLY_FIELDS, 'stage', 'project'], 'display', issues, (name) => `${name} 只用于事项（type: item），展示页里已忽略`, '要放在看板上跟进的事请发成事项（type: item）；展示页只显示标题、摘要、更新时间和正文');
    return { stage: null, state: null, next: null, due: null, refresh, links };
  }
  return {
    stage: readStage(fields.get('stage'), issues),
    state: readState(fields.get('state'), fenceLine, issues),
    next: readCappedText(fields.get('next'), 'next', NEXT_MAX_CHARS, '只写下一步是什么、等谁做，例如：next: 等你确认备份保留 30 天还是 90 天；细节写进正文', issues, 'item'),
    due: readDue(fields.get('due'), issues),
    refresh,
    links,
  };
}

/** 事项的 state：必填，只能是 ITEM_STATES 之一。 */
function readState(entry: YEntry | undefined, fenceLine: number, issues: IssueCollector): ItemState | null {
  if (!entry || isEmptyValue(entry.value)) {
    issues.error('missing_field', 'front matter 缺少 state：事项要写现在的状态', 'item', { line: fenceLine, field: 'state', hint: STATE_HINT });
    return null;
  }
  return readEnum(entry, 'state', ITEM_STATES, STATE_HINT, issues, 'item');
}

/** 事项的 due：可选，YYYY-MM-DD，要是真实存在的日期。 */
function readDue(entry: YEntry | undefined, issues: IssueCollector): string | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const text = scalarString(entry.value)?.trim() ?? '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!date || date.toISOString().slice(0, 10) !== text) {
    typeError(issues, entry, 'due', text ? `due「${text}」不是合法的日期` : 'due 要写成一个日期', DUE_HINT, 'item');
    return null;
  }
  return text;
}

/*
 * 事项的 project 和方案的 approval：Agent 本地策略和审批请求的展示副本。写错的部分只给警告、忽略那一项，
 * 不拒收整页：这两段是后加的、只用来显示，不能因为它们让一次本来能发的更新失败（旧程序遇到它们也只给 unknown_field 警告）。
 */

/** project 支持的字段（front matter 里的写法）。 */
export const PROJECT_FIELDS = ['phase', 'env', 'automation', 'allowed', 'manual', 'scope', 'policy_rev'] as const;
const PROJECT_EXAMPLE = [
  'project:',
  '  phase: 测试环境联调',
  '  env: [test-lane, 开发机测试实例]',
  '  automation: full',
  '  allowed: [派 Worker, 改联调分支, 部署测试环境]',
  '  manual: [合入主干, 生产上线]',
  '  policy_rev: 7',
].join('\n');
const AUTOMATION_HINT = 'project.automation 写 manual（手动）、assist（半自动）、full（全自动）之一，例如：automation: assist';

/** approval 支持的字段。 */
export const APPROVAL_FIELDS = ['action', 'target', 'executor', 'risk'] as const;
const APPROVAL_EXAMPLE = 'approval: { action: test_deploy, target: 测试环境, executor: agent, risk: low }';
const APPROVAL_ACTION_HINT = `approval.action 写 ${APPROVAL_ACTIONS.join('、')} 之一；都不是就写 other`;
const EXECUTOR_HINT = 'approval.executor 写 agent（用户同意后由你去做）或 owner（由用户本人手动做，同意只表示确认）';
const RISK_HINT = 'approval.risk 写 low、medium、high 之一';

/** 展示用字段写错了：给警告、忽略这一项。 */
function softIgnore(issues: IssueCollector, line: number, field: string, message: string, hint: string, anchor: DocsAnchor): void {
  issues.warn('ignored_field', message, anchor, { line, field, hint });
}

/** 一行文字（project、approval 的子字段），写错时警告、返回 null。 */
function softText(entry: YEntry | undefined, field: string, max: number, issues: IssueCollector, anchor: DocsAnchor): string | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const text = scalarString(entry.value);
  const line = entry.value.line;
  if (text === undefined) {
    softIgnore(issues, line, field, `${field} 要写成一段文字，已忽略`, `例如：${field.split('.').pop()!}: 一句话`, anchor);
    return null;
  }
  return checkedText(text, line, field, max, issues, anchor);
}

function checkedText(text: string, line: number, field: string, max: number, issues: IssueCollector, anchor: DocsAnchor): string | null {
  if (!text) return null;
  const bad = forbiddenChar(text, false);
  if (bad !== null) {
    softIgnore(issues, line, field, `${field} 含有不允许的字符 ${bad}，已忽略`, `${field} 只能写一行可见文字`, anchor);
    return null;
  }
  const n = charCount(text);
  if (n > max) {
    softIgnore(issues, line, field, `${field} 最多 ${max} 字，现在是 ${n} 字，已忽略`, '缩短成一句话，细节写进正文', anchor);
    return null;
  }
  return text;
}

/** 短语列表（project.env、allowed、manual）：也接受只写一项的标量；写错的项给警告、跳过。 */
function softList(entry: YEntry | undefined, field: string, issues: IssueCollector, anchor: DocsAnchor): string[] {
  if (!entry || isEmptyValue(entry.value)) return [];
  const v = entry.value;
  const raw = v.kind === 'scalar' ? [v] : v.kind === 'seq' ? v.items : null;
  if (raw === null) {
    softIgnore(issues, v.line, field, `${field} 要写成列表，已忽略`, `例如：${field.split('.').pop()!}: [甲, 乙]`, anchor);
    return [];
  }
  if (raw.length > PROJECT_LIST_MAX) {
    softIgnore(issues, v.line, field, `${field} 最多 ${PROJECT_LIST_MAX} 项，现在是 ${raw.length} 项，已忽略`, '只留最重要的几项，其余写进正文', anchor);
    return [];
  }
  const out: string[] = [];
  raw.forEach((item, i) => {
    const text = scalarString(item);
    if (text === undefined) {
      softIgnore(issues, item.line, `${field}[${i}]`, `${field} 第 ${i + 1} 项要写成一段文字，已忽略`, '每一项写一个短语', anchor);
      return;
    }
    const ok = checkedText(text, item.line, `${field}[${i}]`, PROJECT_TEXT_MAX_CHARS, issues, anchor);
    if (ok !== null) out.push(ok);
  });
  return out;
}

/** 只能取几个固定值之一（project.automation、approval 的子字段）：写错给警告、返回 null。 */
function softEnum<T extends string>(
  entry: YEntry | undefined,
  field: string,
  allowed: readonly T[],
  hint: string,
  issues: IssueCollector,
  anchor: DocsAnchor,
): T | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const text = scalarString(entry.value);
  if (text && (allowed as readonly string[]).includes(text)) return text as T;
  softIgnore(issues, entry.value.line, field, text ? `${field}「${text}」不认识，已忽略` : `${field} 要写成一个单词，已忽略`, hint, anchor);
  return null;
}

/** 事项的 project：这件事作为项目的阶段、环境、自动化等级和授权范围。一项都没读出来时为 null。 */
function readProject(entry: YEntry | undefined, issues: IssueCollector): ProjectInfo | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const v = entry.value;
  if (v.kind !== 'map') {
    softIgnore(issues, v.line, 'project', 'project 要写成一组字段（phase、env、automation……），这一段已忽略', `例如：\n${PROJECT_EXAMPLE}`, 'project');
    return null;
  }
  for (const e of v.entries) {
    if (!(PROJECT_FIELDS as readonly string[]).includes(e.key)) {
      issues.warn('unknown_field', `project 里的字段 ${e.key} 不认识，已忽略`, 'project', {
        line: e.line,
        field: `project.${e.key}`,
        hint: `project 支持的字段：${PROJECT_FIELDS.join('、')}`,
      });
    }
  }
  const f = entriesOf(v);
  const project: ProjectInfo = {
    phase: softText(f.get('phase'), 'project.phase', PROJECT_TEXT_MAX_CHARS, issues, 'project'),
    env: softList(f.get('env'), 'project.env', issues, 'project'),
    automation: softEnum(f.get('automation'), 'project.automation', AUTOMATION_LEVELS, AUTOMATION_HINT, issues, 'project'),
    allowed: softList(f.get('allowed'), 'project.allowed', issues, 'project'),
    manual: softList(f.get('manual'), 'project.manual', issues, 'project'),
    scope: softText(f.get('scope'), 'project.scope', PROJECT_SCOPE_MAX_CHARS, issues, 'project'),
    policyRev: softText(f.get('policy_rev'), 'project.policy_rev', PROJECT_TEXT_MAX_CHARS, issues, 'project'),
  };
  const empty =
    project.phase === null &&
    project.env.length === 0 &&
    project.automation === null &&
    project.allowed.length === 0 &&
    project.manual.length === 0 &&
    project.scope === null &&
    project.policyRev === null;
  return empty ? null : project;
}

/**
 * 方案的 approval：要用户批准的是什么动作、对什么做、同意后谁去做、风险多大。
 * 硬边界动作（合入、正式发布、生产上线、生产写入、权限、新建 Agent、扩大范围、对外承诺）的 executor 一律是 owner；
 * 写了 agent 给警告 owner_only。action 不认识时按 other（同意后谁做没写时也按 owner：拿不准就留给用户）。
 */
function readApproval(entry: YEntry | undefined, issues: IssueCollector): ApprovalInfo | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const v = entry.value;
  if (v.kind !== 'map') {
    softIgnore(issues, v.line, 'approval', 'approval 要写成 { action, target, executor, risk }，这一段已忽略', `例如：${APPROVAL_EXAMPLE}`, 'approval');
    return null;
  }
  for (const e of v.entries) {
    if (!(APPROVAL_FIELDS as readonly string[]).includes(e.key)) {
      issues.warn('unknown_field', `approval 里的字段 ${e.key} 不认识，已忽略`, 'approval', {
        line: e.line,
        field: `approval.${e.key}`,
        hint: `approval 支持的字段：${APPROVAL_FIELDS.join('、')}`,
      });
    }
  }
  const f = entriesOf(v);
  const actionEntry = f.get('action');
  if (!actionEntry || isEmptyValue(actionEntry.value)) {
    softIgnore(issues, v.line, 'approval.action', 'approval 缺少 action，这一段已忽略', `${APPROVAL_ACTION_HINT}。例如：${APPROVAL_EXAMPLE}`, 'approval');
    return null;
  }
  const action = softEnum(actionEntry, 'approval.action', APPROVAL_ACTIONS, `${APPROVAL_ACTION_HINT}；这次按 other 显示`, issues, 'approval') ?? 'other';
  const hardBoundary = isHardBoundaryAction(action);
  const executorEntry = f.get('executor');
  const written = softEnum(executorEntry, 'approval.executor', APPROVAL_EXECUTORS, EXECUTOR_HINT, issues, 'approval');
  if (hardBoundary && written === 'agent' && executorEntry) {
    issues.warn('owner_only', `approval.action「${action}」是硬边界，只能由用户本人手动做，executor 按 owner 显示`, 'approval', {
      line: executorEntry.value.line,
      field: 'approval.executor',
      hint: '硬边界动作用户同意也只表示确认，你不能自己执行；把 executor 改成 owner 或删掉这一行',
    });
  }
  const executor = hardBoundary ? 'owner' : (written ?? (action === 'other' ? 'owner' : 'agent'));
  return {
    action,
    target: softText(f.get('target'), 'approval.target', APPROVAL_TARGET_MAX_CHARS, issues, 'approval'),
    executor,
    risk: softEnum(f.get('risk'), 'approval.risk', APPROVAL_RISKS, RISK_HINT, issues, 'approval'),
    hardBoundary,
  };
}

/** 预期多久更新一次的写法：数字加 m / h / d。 */
const REFRESH_RE = /^(\d{1,6})\s*([mhd])$/;
const REFRESH_UNIT_MINUTES: Record<string, number> = { m: 1, h: 60, d: 24 * 60 };
/** refresh 的上限：30 天。 */
const REFRESH_MAX_MINUTES = 30 * 24 * 60;

/** 把 refresh 的写法换算成分钟；不合法或超出 1 分钟到 30 天时返回 null。 */
export function refreshMinutes(text: string): number | null {
  const m = REFRESH_RE.exec(text.trim());
  if (!m) return null;
  const minutes = Number(m[1]) * REFRESH_UNIT_MINUTES[m[2]!]!;
  return minutes >= 1 && minutes <= REFRESH_MAX_MINUTES ? minutes : null;
}

function readRefresh(entry: YEntry | undefined, anchor: DocsAnchor, issues: IssueCollector): RefreshSpec | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const text = scalarString(entry.value)?.trim() ?? '';
  const minutes = text ? refreshMinutes(text) : null;
  if (minutes === null) {
    typeError(issues, entry, 'refresh', text ? `refresh「${text}」不认识，或者超出了 1 分钟到 30 天` : 'refresh 要写成一个时长', REFRESH_HINT, anchor);
    return null;
  }
  return { text: text.replace(/\s+/g, ''), minutes };
}

/** 方案、汇报的 item：挂到哪件事项上（事项的 slug）。找不到这件事项由服务端给警告。 */
function readItemRef(entry: YEntry | undefined, issues: IssueCollector): string | null {
  const text = readOptionalString(entry, 'item', issues);
  if (text === null || !entry) return null;
  const slug = text.trim();
  if (!SLUG_RE.test(slug) || slug.startsWith('pg_')) {
    typeError(issues, entry, 'item', `item「${slug}」不是合法的 slug`, ITEM_REF_HINT, 'item');
    return null;
  }
  return slug;
}

/** changes：这一版改了什么，可选，可多行，最多 CHANGES_MAX_CHARS 字。 */
function readChanges(entry: YEntry | undefined, issues: IssueCollector): string | null {
  return readCappedText(entry, 'changes', CHANGES_MAX_CHARS, 'changes 只写一两句话说明这一版改了什么，例如：changes: 按你的选择改用对象存储，补了「风险」一节；细节写进正文', issues);
}

/** 可选、可多行、有字数上限的文字（changes、事项的 next）：去掉首尾空白，空的为 null。 */
function readCappedText(
  entry: YEntry | undefined,
  field: string,
  max: number,
  hint: string,
  issues: IssueCollector,
  anchor: DocsAnchor = 'format',
): string | null {
  const text = readOptionalString(entry, field, issues, true);
  if (text === null || !entry) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (charCount(trimmed) > max) {
    typeError(issues, entry, field, `${field} 最多 ${max} 字，现在是 ${charCount(trimmed)} 字`, hint, anchor);
    return null;
  }
  return trimmed;
}

/** type 字段能写的值。 */
function isPageTypeName(text: string): text is PageType {
  return text === 'plan' || text === 'report' || text === 'item' || text === 'display';
}

/**
 * 解析好的一版是什么类型：front matter 的 type，但带选择题的一律按方案（上线前旧程序存下的、front matter 里恰好写了
 * type: report 的方案照旧当方案；服务端 src/server/pages/page-type.ts 按 decision_count 用同一条规则）。
 */
export function effectivePageType(parsed: Pick<ParsedBriefing, 'frontMatter' | 'decisions'>): PageType {
  return parsed.decisions.length > 0 ? 'plan' : (parsed.frontMatter?.type ?? 'plan');
}

/**
 * 只读出页面类型，不做其他校验：列表、计数这些地方要知道很多页面的类型，又不想整份解析。
 * 和 parseBriefing 的 frontMatter.type 一致（入库前服务端会核对）；front matter 缺失、写错时按 plan。
 */
export function pageTypeOf(source: string): PageType {
  const m = FRONT_MATTER_RE.exec(source);
  if (!m) return 'plan';
  const parsed = parseYaml(m[1]!, 2);
  if (!parsed.ok || parsed.root?.kind !== 'map') return 'plan';
  const entry = parsed.root.entries.find((e) => e.key === 'type');
  const text = entry && entry.value.kind === 'scalar' ? entry.value.text.trim() : '';
  return isPageTypeName(text) ? text : 'plan';
}

/**
 * 只解析原文开头的 front matter（不解析正文，不报问题）：列表、看板要知道很多页面的卡片字段（state、next、item……）。
 * 没有 front matter 或写错时为 null。
 */
export function frontMatterOf(source: string): FrontMatter | null {
  const m = FRONT_MATTER_RE.exec(source);
  if (!m) return null;
  return parseFrontMatter(m[1]!, 1, new IssueCollector(undefined));
}

/**
 * 只看原文开头一段（head）能不能读到完整的 front matter：能读到（或者开头就不是 front matter）返回 true，
 * 读不全（结束的 --- 不在 head 里，或者正好截在结束行上）返回 false，调用方再读整份。complete 为 true 表示 head 就是整份原文。
 */
export function frontMatterInHead(head: string, complete: boolean): boolean {
  if (complete) return true;
  const m = FRONT_MATTER_RE.exec(head);
  // 开头是 ---、但这一段里还没看到结束的 ---（包括第一行就长到这一段放不下）：要读整份
  if (!m) return !/^---[ \t]*(?:\r?\n|\r?$)/.test(head);
  // 匹配到 head 末尾（结束行后面没有换行）时，原文里这一行可能还没完，不能下结论
  return m[0].endsWith('\n');
}

/**
 * 只看原文开头一段（head）判断类型。complete 为 true 表示 head 就是整份原文。
 * head 里没有读到完整的 front matter（开头是 --- 但结束的 --- 不在 head 里，或者正好截在结束行上）时返回 null，调用方再读整份。
 */
export function pageTypeOfHead(head: string, complete: boolean): PageType | null {
  return frontMatterInHead(head, complete) ? pageTypeOf(head) : null;
}

/** 文件开头的 front matter（和 remark-frontmatter 的规则一致：第一行就是 ---，到单独一行 --- 结束）。 */
const FRONT_MATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** 只能取几个固定值之一的字段（outcome）：没写为 null，写错报错带行号和可选值。 */
function readEnum<T extends string>(
  entry: YEntry | undefined,
  field: string,
  allowed: readonly T[],
  hint: string,
  issues: IssueCollector,
  anchor: DocsAnchor = 'report',
): T | null {
  if (!entry || isEmptyValue(entry.value)) return null;
  const text = scalarString(entry.value)?.trim();
  if (text && (allowed as readonly string[]).includes(text)) return text as T;
  issues.error('invalid_front_matter', text ? `${field}「${text}」不认识` : `${field} 要写成一个单词`, anchor, {
    line: entry.value.line,
    field,
    hint,
  });
  return null;
}

/** type 写了不认识的值只给警告、按方案处理：以前 type 是「不认识的字段」，已经写了别的值的 Agent 不能因此发布失败。 */
function readType(entry: YEntry | undefined, issues: IssueCollector): PageType {
  if (!entry || isEmptyValue(entry.value)) return 'plan';
  const text = scalarString(entry.value)?.trim();
  if (text && isPageTypeName(text)) return text;
  issues.warn('ignored_field', text ? `type「${text}」不认识，按方案处理` : 'type 要写成一个单词，按方案处理', 'report', {
    line: entry.value.line,
    field: 'type',
    hint: TYPE_HINT,
  });
  return 'plan';
}

function readOutcome(entry: YEntry | undefined, issues: IssueCollector): ReportOutcome | null {
  return readEnum(entry, 'outcome', REPORT_OUTCOMES, OUTCOME_HINT, issues);
}

/** http(s) 地址，不带用户名密码；不合法返回 null。 */
/** 相关链接地址不能用时的说明（接在「links 第 N 项」后面）。front matter 的 links 和回复、进展的 links 共用。 */
export const LINK_URL_PROBLEM = '的地址不能用：只接受 http:// 或 https:// 开头的完整地址，不能带用户名密码';

/**
 * 相关链接的 label（已去掉首尾空白）有什么问题：超过 RELATED_LINK_LABEL_MAX 字、有换行或控制字符。
 * 返回接在「links 第 N 项的」后面的说明和改法；没问题为 null。front matter 的 links 和回复、进展的 links 共用。
 */
export function linkLabelProblem(label: string): { message: string; hint: string } | null {
  if (charCount(label) > RELATED_LINK_LABEL_MAX) return { message: `label 最多 ${RELATED_LINK_LABEL_MAX} 字`, hint: '把 label 缩短；不写 label 时显示域名' };
  const bad = forbiddenChar(label, false);
  return bad === null ? null : { message: `label 含有不允许的字符 ${bad}`, hint: 'label 只能写一行可见文字' };
}

/**
 * Agent 的回复和进展的文字（已去掉首尾空白，POST …/notes 的 text、replies 里回复总评的 reply）有什么问题：
 * 超过 NOTE_TEXT_MAX_CHARS 字、有换行和制表符以外的控制字符。name 是字段名，返回说明和改法；没问题为 null。
 */
export function noteTextProblem(text: string, name: string): { message: string; hint: string } | null {
  const n = charCount(text);
  if (n > NOTE_TEXT_MAX_CHARS) {
    return { message: `${name} 最多 ${NOTE_TEXT_MAX_CHARS} 字，现在是 ${n} 字`, hint: '只写结论和关键信息，细节放进链接或正文；内容多到要用户重新看一遍时，发新版本' };
  }
  const bad = forbiddenChar(text, true);
  return bad === null ? null : { message: `${name} 含有不允许的字符 ${bad}`, hint: `${name} 里只能有可见文字、换行和制表符，去掉其他控制字符` };
}

export function relatedLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  // 按规范化后的地址再查一次长度：非 ASCII 字符百分号编码后会变长，存进去的是 href
  return isSafeWebUrl(url) && url.href.length <= 2000 ? url.href : null;
}

function readLinks(entry: YEntry | undefined, issues: IssueCollector, anchor: DocsAnchor = 'report'): RelatedLink[] {
  if (!entry || isEmptyValue(entry.value)) return [];
  const v = entry.value;
  if (v.kind !== 'seq') {
    typeError(issues, entry, 'links', 'links 要写成列表', `例如：\n${LINKS_EXAMPLE}`, anchor);
    return [];
  }
  if (v.items.length > RELATED_LINKS_MAX) {
    typeError(issues, entry, 'links', `links 最多 ${RELATED_LINKS_MAX} 项，现在是 ${v.items.length} 项`, '只留最重要的几个，其余写进正文', anchor);
    return [];
  }
  const out: RelatedLink[] = [];
  v.items.forEach((item, i) => {
    const field = `links[${i}]`;
    const fail = (message: string, hint: string, line = item.line) =>
      issues.error('invalid_front_matter', message, anchor, { line, field, hint });
    let rawUrl: string | undefined;
    let label: string | null = null;
    if (item.kind === 'scalar') {
      rawUrl = scalarString(item);
    } else if (item.kind === 'map') {
      const fields = entriesOf(item);
      for (const e of item.entries) {
        if (e.key !== 'url' && e.key !== 'label') {
          issues.warn('unknown_field', `links 第 ${i + 1} 项的字段 ${e.key} 不认识，已忽略`, anchor, {
            line: e.line,
            field: `${field}.${e.key}`,
            hint: 'links 的每一项只支持 url 和 label',
          });
        }
      }
      const urlEntry = fields.get('url');
      rawUrl = urlEntry ? scalarString(urlEntry.value) : undefined;
      const labelEntry = fields.get('label');
      if (labelEntry && !isEmptyValue(labelEntry.value)) {
        const text = scalarString(labelEntry.value)?.trim();
        if (!text) {
          fail(`links 第 ${i + 1} 项的 label 要写成一段文字`, `例如：\n${LINKS_EXAMPLE}`, labelEntry.value.line);
          return;
        }
        const problem = linkLabelProblem(text);
        if (problem) {
          fail(`links 第 ${i + 1} 项的 ${problem.message}`, problem.hint, labelEntry.value.line);
          return;
        }
        label = text;
      }
    } else {
      fail(`links 第 ${i + 1} 项要写成地址，或 { label, url }`, `例如：\n${LINKS_EXAMPLE}`);
      return;
    }
    if (!rawUrl) {
      fail(`links 第 ${i + 1} 项缺少 url`, `例如：\n${LINKS_EXAMPLE}`);
      return;
    }
    const url = relatedLinkUrl(rawUrl);
    if (!url) {
      fail(`links 第 ${i + 1} 项${LINK_URL_PROBLEM}`, `例如：url: https://github.com/owner/repo/pull/13；label 里有 # 或冒号时用引号包起来`);
      return;
    }
    out.push({ url, label, line: item.line });
  });
  return out;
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

/** 这类页面不用的字段：写了（值不为空）给 ignored_field 警告、忽略。 */
function warnIgnored(
  fields: Map<string, YEntry>,
  names: readonly string[],
  anchor: DocsAnchor,
  issues: IssueCollector,
  message: (name: string) => string,
  hint: string | ((name: string) => string),
): void {
  for (const name of names) {
    const entry = fields.get(name);
    if (entry && !isEmptyValue(entry.value)) {
      issues.warn('ignored_field', message(name), anchor, { line: entry.line, field: name, hint: typeof hint === 'string' ? hint : hint(name) });
    }
  }
}

function typeError(issues: IssueCollector, entry: YEntry, field: string, message: string, hint: string, anchor: DocsAnchor = 'format'): void {
  issues.error('invalid_front_matter', message, anchor, { line: entry.value.line, field, hint });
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

function readReplies(entry: YEntry | undefined, issues: IssueCollector): { annotations: AnnotationReply[]; comments: CommentReply[] } {
  const annotations: AnnotationReply[] = [];
  const comments: CommentReply[] = [];
  if (!entry || isEmptyValue(entry.value)) return { annotations, comments };
  const v = entry.value;
  if (v.kind !== 'seq') {
    typeError(issues, entry, 'replies', 'replies 要写成列表', `例如：\n${REPLIES_EXAMPLE}`);
    return { annotations, comments };
  }
  v.items.forEach((item, i) => {
    const field = `replies[${i}]`;
    if (item.kind !== 'map') {
      issues.error('invalid_front_matter', `replies 第 ${i + 1} 项要写成 { annotation, reply } 或 { comment, reply }`, 'format', {
        line: item.line,
        field,
        hint: `例如：\n${REPLIES_EXAMPLE}`,
      });
      return;
    }
    const fields = entriesOf(item);
    for (const e of item.entries) {
      if (e.key !== 'annotation' && e.key !== 'comment' && e.key !== 'reply') {
        issues.warn('unknown_field', `replies 第 ${i + 1} 项的字段 ${e.key} 不认识，已忽略`, 'format', {
          line: e.line,
          field: `${field}.${e.key}`,
          hint: 'replies 的每一项只支持 annotation 和 reply（回复批注），或 comment 和 reply（回复总评）',
        });
      }
    }
    const annotationEntry = fields.get('annotation');
    const commentEntry = fields.get('comment');
    const replyEntry = fields.get('reply');
    if (annotationEntry && commentEntry) {
      issues.error('invalid_front_matter', `replies 第 ${i + 1} 项同时写了 annotation 和 comment，只能写一个`, 'replies', {
        line: item.line,
        field: `${field}.comment`,
        hint: '回复批注写 annotation（批注 id），回复总评写 comment（第几版的总评），分成两项写',
      });
      return;
    }
    if (commentEntry) {
      const reply = readCommentReply(item.line, i, commentEntry, replyEntry, issues);
      if (reply) comments.push(reply);
      return;
    }
    const annotation = annotationEntry ? scalarString(annotationEntry.value) : undefined;
    const reply = replyEntry ? scalarString(replyEntry.value) : undefined;
    if (!annotation || !reply) {
      issues.error(
        'invalid_front_matter',
        annotationEntry
          ? `replies 第 ${i + 1} 项要同时写 annotation（批注 id）和 reply（回复内容）`
          : `replies 第 ${i + 1} 项要写 annotation（批注 id）或 comment（回复第几版的总评），以及 reply（回复内容）`,
        'format',
        {
          line: item.line,
          field: !annotation ? `${field}.annotation` : `${field}.reply`,
          hint: `例如：\n${REPLIES_EXAMPLE}`,
        },
      );
      return;
    }
    annotations.push({ annotation, reply, index: i });
  });
  return { annotations, comments };
}

/** replies 里回复总评的一项：comment 是正整数（第几版），reply 去掉首尾空白后 1–NOTE_TEXT_MAX_CHARS 字，可多行。 */
function readCommentReply(
  line: number,
  i: number,
  commentEntry: YEntry,
  replyEntry: YEntry | undefined,
  issues: IssueCollector,
): CommentReply | null {
  const field = `replies[${i}]`;
  const fail = (message: string, sub: string, hint: string, at = line) =>
    issues.error('invalid_front_matter', message, 'replies', { line: at, field: `${field}.${sub}`, hint });
  const raw = scalarString(commentEntry.value);
  const version = raw !== undefined && /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
  if (version < 1) {
    fail(
      `replies 第 ${i + 1} 项的 comment 要写版本号（正整数），表示回复第几版的总评`,
      'comment',
      `例如：- { comment: 2, reply: 已按你的总评改成每周一次 }`,
      commentEntry.value.line,
    );
    return null;
  }
  const text = replyEntry ? scalarString(replyEntry.value) : undefined;
  if (!text) {
    fail(`replies 第 ${i + 1} 项要同时写 comment（第几版的总评）和 reply（回复内容）`, 'reply', `例如：\n${REPLIES_EXAMPLE}`);
    return null;
  }
  const problem = noteTextProblem(text, 'reply');
  if (problem) {
    fail(`replies 第 ${i + 1} 项的 ${problem.message}`, 'reply', problem.hint, replyEntry!.value.line);
    return null;
  }
  return { version, reply: text, index: i };
}
