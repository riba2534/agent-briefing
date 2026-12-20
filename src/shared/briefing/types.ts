/**
 * Agent 提交的 Markdown（方案 §2）解析后的结构。服务端（校验、编号、组装批阅结果）
 * 和前端（渲染）都用 parseBriefing() 的同一份输出，块编号和行号因此一致。
 */
import type { RootContent } from 'mdast';
import type { ApiErrorItem } from '../api-error';

/** 解析时的错误 / 警告，格式同 API 错误项。line 是整份源文件里的行号（从 1 开始）。 */
export type BriefingIssue = ApiErrorItem;

/** 单个版本的 Markdown 上限：1 MiB（按 UTF-8 字节数）。 */
export const MAX_SOURCE_BYTES = 1024 * 1024;
export const SUMMARY_MAX_CHARS = 200;
export const TITLE_MAX_CHARS = 120;
/** front matter 的 changes（这一版改了什么）最多几个字。 */
export const CHANGES_MAX_CHARS = 300;

export interface StageInfo {
  steps: string[];
  /** 当前所在的步骤，必须是 steps 之一；没写为 null。 */
  current: string | null;
}

export interface AnnotationReply {
  /** 被回复的批注 id（an_...）。 */
  annotation: string;
  reply: string;
  /** 在 front matter 的 replies 列表里是第几项（从 0 开始），警告里的位置用它。 */
  index: number;
}

/** front matter 的 replies 里回复某一版总评的一项：{ comment: 2, reply: "…" }。 */
export interface CommentReply {
  /** 回复第几版的总评。 */
  version: number;
  /** 去掉首尾空白后的回复。 */
  reply: string;
  /** 这一项在 replies 列表里的位置（从 0 开始），警告里用来指出是第几项。 */
  index: number;
}

/** Agent 的一条回复或进展最多几个字（按码点，去掉首尾空白后）。front matter 里回复总评也按它限制。 */
export const NOTE_TEXT_MAX_CHARS = 1000;

/**
 * 页面类型：plan 方案（默认，用户作答、给结论）；report 汇报（用户看完点「已阅」，可以写批注）；
 * item 事项、display 展示页（合称活页：Agent 用同一个 slug 原地更新，不进待处理 / 已处理队列）。
 * 由 front matter 的 type 字段决定，按版本算：同一个页面的不同版本可以是不同类型（方案、汇报和活页之间不能互换，见服务端 publish.ts）。
 */
export type PageType = 'plan' | 'report' | 'item' | 'display';

/** 活页的两种类型。 */
export type LivePageType = Extract<PageType, 'item' | 'display'>;

/** 页面类型的叫法（警告、错误、Agent API 的 next 里用）。 */
export const PAGE_TYPE_NOUN: Record<PageType, string> = { plan: '方案', report: '汇报', item: '事项', display: '展示页' };

/** 是不是活页（事项、展示页）：不用批阅，没有结论，不进待处理 / 已处理队列。 */
export function isLiveType(type: PageType | null | undefined): type is LivePageType {
  return type === 'item' || type === 'display';
}

/** 事项的状态（看板按它分列）：等你 / Agent 在做 / 等外部 / 先放着 / 已完结。 */
export type ItemState = 'needs_you' | 'working' | 'waiting' | 'on_hold' | 'done';

export const ITEM_STATES: readonly ItemState[] = ['needs_you', 'working', 'waiting', 'on_hold', 'done'];

export const ITEM_STATE_LABEL: Record<ItemState, string> = {
  needs_you: '等你',
  working: 'Agent 在做',
  waiting: '等外部',
  on_hold: '先放着',
  done: '已完结',
};

/** 事项的 next（下一步是什么、等谁做）最多几个字。 */
export const NEXT_MAX_CHARS = 120;

/** front matter 的 refresh（预期多久更新一次）：原样的写法（30m、4h、1d）和换算成的分钟数（1 分钟到 30 天）。 */
export interface RefreshSpec {
  text: string;
  minutes: number;
}

/** 汇报的结果状态：完成 / 部分完成 / 受阻 / 失败。 */
export type ReportOutcome = 'done' | 'partial' | 'blocked' | 'failed';

export const REPORT_OUTCOMES: readonly ReportOutcome[] = ['done', 'partial', 'blocked', 'failed'];

export const REPORT_OUTCOME_LABEL: Record<ReportOutcome, string> = {
  done: '完成',
  partial: '部分完成',
  blocked: '受阻',
  failed: '失败',
};

/** 汇报页头的相关链接（PR、文档、部署地址）。url 只接受 http(s)，不带用户名密码。 */
export interface RelatedLink {
  url: string;
  /** 没写为 null，界面上用域名代替。 */
  label: string | null;
  /** links 列表里这一项所在行。 */
  line: number;
}

/** links 最多几项。 */
export const RELATED_LINKS_MAX = 10;
/** 相关链接的 label 最多几个字。 */
export const RELATED_LINK_LABEL_MAX = 60;

/**
 * 项目的自动化等级（事项 front matter 的 project.automation），只对当前阶段和环境生效：
 * manual 手动（只在被问时做只读准备）、assist 半自动（自动做可逆的准备，对外、生产、合入等由用户把关）、
 * full 全自动（在已授权的阶段内接管完整工作流）。网站只展示，授权和执行以 Agent 本地的策略为准。
 */
export type AutomationLevel = 'manual' | 'assist' | 'full';

export const AUTOMATION_LEVELS: readonly AutomationLevel[] = ['manual', 'assist', 'full'];

export const AUTOMATION_LABEL: Record<AutomationLevel, string> = {
  manual: '手动',
  assist: '半自动',
  full: '全自动',
};

/**
 * 事项的项目信息（front matter 的 project）：这件事作为一个项目当前在哪个阶段、哪个环境、自动化等级和授权范围。
 * 是 Agent 本地策略的展示副本：网站不执行、不改它，policyRev 用来核对显示的是本地哪一版策略。
 */
export interface ProjectInfo {
  /** 当前阶段，例如「PPE 联调」；没写为 null。 */
  phase: string | null;
  /** 当前环境（可以有几个）；没写为空数组。 */
  env: string[];
  automation: AutomationLevel | null;
  /** 当前阶段自动允许的动作（短语）。 */
  allowed: string[];
  /** 当前阶段始终由用户手动做的动作（短语）；硬边界动作（见 HARD_BOUNDARY_ACTIONS）不管写没写都由用户做。 */
  manual: string[];
  /** 授权范围的一句话说明；没写为 null。 */
  scope: string | null;
  /** 本地策略的版本号（原样的文字）；没写为 null。 */
  policyRev: string | null;
}

/** project 各字段的上限。 */
export const PROJECT_TEXT_MAX_CHARS = 60;
export const PROJECT_LIST_MAX = 20;
export const PROJECT_SCOPE_MAX_CHARS = 300;

/**
 * 审批动作（方案 front matter 的 approval.action）。前几种是硬边界：不管 executor 写什么，一律由用户本人手动做，
 * Agent 拿到「同意」也只表示用户已确认，不能自己执行。其余是 Agent 在用户同意后可以去做的事。
 */
export type ApprovalAction =
  | 'merge'
  | 'release'
  | 'prod_deploy'
  | 'prod_write'
  | 'permission'
  | 'new_agent'
  | 'scope_expand'
  | 'external_commitment'
  | 'phase_change'
  | 'test_deploy'
  | 'external_message'
  | 'other';

export const APPROVAL_ACTIONS: readonly ApprovalAction[] = [
  'merge',
  'release',
  'prod_deploy',
  'prod_write',
  'permission',
  'new_agent',
  'scope_expand',
  'external_commitment',
  'phase_change',
  'test_deploy',
  'external_message',
  'other',
];

/** 硬边界动作：合入、正式发布、生产上线、生产写入、权限密钥、新建 Agent、扩大范围、对外承诺。 */
export const HARD_BOUNDARY_ACTIONS: readonly ApprovalAction[] = [
  'merge',
  'release',
  'prod_deploy',
  'prod_write',
  'permission',
  'new_agent',
  'scope_expand',
  'external_commitment',
];

export const APPROVAL_ACTION_LABEL: Record<ApprovalAction, string> = {
  merge: '合入',
  release: '正式发布',
  prod_deploy: '生产上线',
  prod_write: '生产写入',
  permission: '权限变更',
  new_agent: '新建 Agent',
  scope_expand: '扩大范围',
  external_commitment: '对外承诺',
  phase_change: '调整阶段或自动化等级',
  test_deploy: '测试环境部署',
  external_message: '对外沟通',
  other: '其他',
};

export function isHardBoundaryAction(action: ApprovalAction): boolean {
  return HARD_BOUNDARY_ACTIONS.includes(action);
}

/** 同意之后谁去做：agent 由 Agent 执行；owner 由用户本人手动做（同意只表示确认）。 */
export type ApprovalExecutor = 'agent' | 'owner';

export const APPROVAL_EXECUTORS: readonly ApprovalExecutor[] = ['agent', 'owner'];

export const APPROVAL_EXECUTOR_LABEL: Record<ApprovalExecutor, string> = { agent: 'Agent 执行', owner: '你手动做' };

export type ApprovalRisk = 'low' | 'medium' | 'high';

export const APPROVAL_RISKS: readonly ApprovalRisk[] = ['low', 'medium', 'high'];

export const APPROVAL_RISK_LABEL: Record<ApprovalRisk, string> = { low: '低风险', medium: '中风险', high: '高风险' };

/** 方案的审批信息（front matter 的 approval）。executor 是生效后的：硬边界动作一律是 owner。 */
export interface ApprovalInfo {
  action: ApprovalAction;
  /** 对什么做：仓库和 MR、环境、群……；没写为 null。 */
  target: string | null;
  executor: ApprovalExecutor;
  risk: ApprovalRisk | null;
  /** action 是不是硬边界（见 HARD_BOUNDARY_ACTIONS）。 */
  hardBoundary: boolean;
}

/** approval.target 最多几个字。 */
export const APPROVAL_TARGET_MAX_CHARS = 200;

export interface FrontMatter {
  title: string;
  summary: string;
  /** 不写为 plan。 */
  type: PageType;
  stage: StageInfo | null;
  /** 只用于方案；汇报里写了会被忽略（警告）。 */
  recommendation: string | null;
  /** 原样保留 Agent 写的 path（未规范化）；规范化由服务端用 normalizeFolderPath 做。 */
  path: string | null;
  slug: string | null;
  /** replies 里回复批注的项。 */
  replies: AnnotationReply[];
  /** replies 里回复总评的项（{ comment: 版本号, reply }），按书写顺序。 */
  commentReplies: CommentReply[];
  /** 汇报的结果状态；没写或是方案时为 null。 */
  outcome: ReportOutcome | null;
  /** 汇报和活页的相关链接；没写或是方案时为空数组。 */
  links: RelatedLink[];
  /**
   * 这一版改了什么：Agent 发新版本时写的一句话（可多行），显示在页首，和自动标出的改动放在一起。
   * 方案和汇报都能用；没写为 null。第 1 版写了也照样显示（没有上一版可比）。
   */
  changes: string | null;
  /** 事项的状态（事项必填）；不是事项、没写或写错时为 null。 */
  state: ItemState | null;
  /** 事项的下一步：是什么、等谁做（最多 NEXT_MAX_CHARS 字）；不是事项或没写为 null。 */
  next: string | null;
  /** 事项的截止日期 YYYY-MM-DD；不是事项或没写为 null。 */
  due: string | null;
  /** 活页预期多久更新一次；不是活页或没写为 null。 */
  refresh: RefreshSpec | null;
  /** 方案、汇报挂在哪件事项上（事项的 slug）；活页或没写为 null。 */
  item: string | null;
  /** 事项的项目信息；不是事项、没写或整段写错时为 null。 */
  project: ProjectInfo | null;
  /** 方案的审批信息；不是方案、没写或 action 写错时为 null。 */
  approval: ApprovalInfo | null;
}

/** slug 规则：小写字母、数字、连字符，1–80 位，不能以连字符开头或结尾，不能以 pg_ 开头。 */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

export type DecisionType = 'single' | 'multi' | 'text';

export interface DecisionOption {
  /** 完整写法里的 id；简写时由解析器按顺序编号 o1、o2…… */
  id: string;
  label: string;
  detail: string | null;
}

/** 选「其他」时 selected 里出现的保留 id。Agent 不能用它做选项 id。 */
export const OTHER_OPTION_ID = '_other';

export interface Decision {
  id: string;
  question: string;
  type: DecisionType;
  /** type 为 text 时为空数组。 */
  options: DecisionOption[];
  /** 推荐项的选项 id（已把 label 写法解析成 id）。没有推荐为空数组；text 题始终为空。 */
  recommended: string[];
  reason: string | null;
  allowOther: boolean;
  /** 默认 true。细项（minor）一律为 false。 */
  required: boolean;
  /**
   * 细项（选择题里写 minor: true）：不要求作答，批阅页上默认收成一行，不展开就按推荐办。
   * 单选、多选的细项一定有推荐（没写推荐的按普通的可不答题处理，这里为 false）；填空题的细项不展开就是不答。
   * 解析器总是写上；手写的 Decision（旧数据、测试）没有这个字段时按 false。
   */
  minor?: boolean;
  /** 多选的数量下限 / 上限；没写为 null。 */
  min: number | null;
  max: number | null;
  placeholder: string | null;
  /** ```decision 围栏所在行（整份源文件的行号）。 */
  line: number;
  /** 所在顶层块的 id。 */
  blockId: string;
}

export type AlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

/**
 * 正文的顶层块。id 按文档顺序编号 b1、b2……（front matter 不算块，不占编号），
 * 只在同一版本内有效。批注锚点里的 block 就是它。
 */
export interface BriefingBlock {
  id: string;
  /** mdast 节点（含 position，行号相对于整份源文件）。原始 HTML 节点已被删除，不会出现在这里。 */
  node: RootContent;
  /** 所在章节：它前面最近的二级标题的纯文本；第一个二级标题之前为 null。二级标题本身的 section 是它自己的文本。 */
  section: string | null;
  /** 起始行号（整份源文件）。 */
  line: number;
  /** 这个块是选择题时，对应 Decision.id。node 此时是 lang 为 decision 的 code 节点，渲染时应改用题目卡片。 */
  decisionId?: string;
  /**
   * 这个块是 GFM 提示框（> [!NOTE] 等）时的类型。node 仍是 blockquote，
   * 但第一段开头的 [!NOTE] 标记已从 node 的子节点里删掉。
   */
  alert?: AlertKind;
  /**
   * 这个块是关键数字（```metrics 代码块）时的各项。node 仍是 lang 为 metrics 的 code 节点，渲染时改用数字卡片。
   * 写错的 metrics 块不设这个字段（发布时报错），渲染端按普通代码块显示。
   */
  metrics?: MetricItem[];
  /**
   * 这个块是折叠块（> [!DETAILS] 标题）时的标题。node 仍是 blockquote，
   * 第一段开头的 [!DETAILS] 标记和同一行的标题已从 node 的子节点里删掉，剩下的是折叠起来的内容。
   */
  details?: { title: string };
  /**
   * 下面四个是图块（```svg、```chart、```flow、```timeline）写对了时的内容，node 仍是对应语言的 code 节点，渲染时改用图。
   * 写错的不设这个字段（只给警告），渲染端按普通代码块显示。字段名和围栏的语言名相同（visual.ts 靠它判断算不算图）。
   */
  svg?: SvgImage;
  chart?: ChartSpec;
  flow?: FlowSpec;
  timeline?: TimelineItem[];
  /**
   * 盒子（```html-box、```mermaid、```echarts）写对了时的设置，node 仍是对应语言的 code 节点（内容就是 node.value）。
   * 页面用 iframe 加载服务器单独返回的这一块（GET /api/box/<令牌>/<块 id>），见 server/box/。写错的不设，按普通代码块显示。
   */
  box?: BoxSpec;
}

/** 盒子的种类：html（```html-box）、mermaid、echarts。 */
export type BoxKind = 'html' | 'mermaid' | 'echarts';

export interface BoxSpec {
  kind: BoxKind;
  /** 围栏后面写的 height=（像素）：盒子固定这么高；没写为 null，跟着内容自动长高（有上限，见 box.ts）。 */
  height: number | null;
  /** 图注：围栏后面除 height= 以外的文字；没写为 null。 */
  caption: string | null;
}

/**
 * 校验过的 SVG（```svg 代码块）。按图片显示（<img> + data 地址）：不执行脚本、不加载外部资源，SVG 自带的动画照常播放。
 */
export interface SvgImage {
  /** data:image/svg+xml;base64,<数据>，由解析器按校验过（补过 xmlns）的源码重新拼出。 */
  src: string;
  /**
   * 最大显示尺寸（像素）：根元素数字的 width、height；只写了一个或都没写时按 viewBox 的比例补出另一个，都没写时就是 viewBox 的宽高。
   * 显示宽度不超过 width，也不超过正文宽度；高度按比例。
   */
  width: number;
  height: number;
  /** 图注：围栏后面的文字；没写为 null。 */
  caption: string | null;
}

export type ChartType = 'bar' | 'line' | 'area' | 'pie' | 'donut';

export interface ChartSeries {
  /** 只有一个系列且没写名称时为空串（不显示图例）。 */
  name: string;
  /** 和 ChartSpec.categories 一一对应，都是有限数字。 */
  values: number[];
}

/** ```chart 代码块：网站自己画的图表。 */
export interface ChartSpec {
  type: ChartType;
  title: string | null;
  /** 数值后缀（例如 ms、%、次）。 */
  unit: string | null;
  /** 图下面的一行小字。 */
  note: string | null;
  /** 堆叠（只用于 bar、area）。 */
  stacked: boolean;
  /** 横向柱状图（只用于 bar）。 */
  horizontal: boolean;
  /** 类别（柱状图的每一组、折线的横轴、饼图的每一块）。 */
  categories: string[];
  /** 1–8 个系列；饼图、环形图只有一个。 */
  series: ChartSeries[];
}

/** 链路图节点和时间线条目的状态：完成 / 正在做 / 还没做 / 有问题。 */
export type FlowNodeState = 'done' | 'current' | 'todo' | 'problem';
/** 链路图连线的状态：正在流动 / 空闲 / 断了。 */
export type FlowEdgeState = 'active' | 'idle' | 'broken';

export interface FlowNode {
  id: string;
  label: string;
  note: string | null;
  state: FlowNodeState | null;
}

export interface FlowEdge {
  from: string;
  to: string;
  label: string | null;
  state: FlowEdgeState | null;
}

/** ```flow 代码块：节点和连线的链路图。 */
export interface FlowSpec {
  title: string | null;
  /** 默认 right；窄屏放不下时渲染端自动改成 down。 */
  direction: 'right' | 'down';
  /** active 的连线上有没有流动的点（默认 true；系统设了减少动态效果时不动）。 */
  animate: boolean;
  nodes: FlowNode[];
  /** 没写 edges 时由解析器按 nodes 的顺序串成一条链。 */
  edges: FlowEdge[];
}

/** ```timeline 代码块的一项。 */
export interface TimelineItem {
  time: string;
  title: string;
  detail: string | null;
  state: FlowNodeState | null;
}

/** 关键数字的一项：名称 + 数值（都是纯文本），detail 是数值下面的一行小字。 */
export interface MetricItem {
  label: string;
  value: string;
  detail: string | null;
}

/** 内联图片（data 地址）允许的类型。SVG 按 ```svg 代码块的规则校验，见 svg.ts。 */
export type InlineImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';

/**
 * 校验通过的内联图片。解析器把它挂在 mdast image 节点的 data.inlineImage 上（见 INLINE_IMAGE_KEY）；
 * 渲染端只认这个字段：有它才生成 <img>，src 用 src（按校验过的类型和 base64 重新拼的 data 地址），不用节点上的原始 url。
 */
export interface InlineImage {
  mime: InlineImageMime;
  /** data:<mime>;base64,<数据>，由解析器重新拼出。 */
  src: string;
  /** 解码后的字节数。 */
  bytes: number;
  width: number;
  height: number;
}

/** mdast image 节点 data 上存放 InlineImage 的键。 */
export const INLINE_IMAGE_KEY = 'inlineImage';

export interface TocEntry {
  blockId: string;
  text: string;
}

export interface ParsedBriefing {
  /** errors 为空时为 true。 */
  ok: boolean;
  /** front matter 缺失或无法解析时为 null。 */
  frontMatter: FrontMatter | null;
  blocks: BriefingBlock[];
  decisions: Decision[];
  /** 二级标题目录（界面右侧「本页」）。 */
  toc: TocEntry[];
  /** 一次列出全部错误，按行号排序。 */
  errors: BriefingIssue[];
  /** 不影响发布的问题：未知字段、原始 HTML 被丢弃、缺少推荐章节等。 */
  warnings: BriefingIssue[];
}

export interface ParseOptions {
  /** 错误项里 docs 链接的前缀，例如 https://briefing.example.com/agent-guide.md。不传时不带 docs。 */
  docsUrl?: string;
}

/* ---------------- 批阅答案（前端填写、服务端校验和组装结果共用） ---------------- */

export interface DecisionAnswer {
  /** 选中的选项 id；选了「其他」时包含 OTHER_OPTION_ID。single 最多 1 个。text 题为空数组。 */
  selected: string[];
  /** 「其他」的输入内容；没选其他为 null。 */
  other: string | null;
  /** text 题的回答；其他题型为 null。 */
  text: string | null;
  /** 这道题的备注（题目下的「+ 备注」）。 */
  note: string | null;
  /**
   * 答案是从第几版沿用过来的、在这一版还没改过（界面上标「沿用第 N 版」）。用户改过这道题就去掉。
   * 只用于草稿和界面，给 Agent 的批阅结果里不出现。没有沿用时不写或为 null。
   */
  carriedFrom?: number | null;
}

/** 键是 Decision.id。没作答的题可以不出现。 */
export type ReviewAnswers = Record<string, DecisionAnswer>;

/**
 * 方案的批阅结论：同意 / 要求修改 / 否决，以及后加的两种「点一下就交出去」的结论（不要求作答和总评）：
 * not_mine 不归我管，别跟了；on_hold 先放着。汇报只有「已阅」，见 shared/review.ts 的 ACKNOWLEDGED_LABEL。
 */
export type Verdict = 'approve' | 'revise' | 'reject' | 'not_mine' | 'on_hold';

/**
 * 加 not_mine / on_hold 之前就有的三种结论。库里 reviews.verdict 的 CHECK 约束只允许这三种（新的两种存成 reject，
 * 另在 answers 里记真实的结论，见 server/pages/verdict.ts）；网页接口 ReviewDTO.verdict 也只给这三种，缓存的旧前端认得。
 */
export type BaseVerdict = 'approve' | 'revise' | 'reject';

/** 点一下就交出去的两种结论：不检查必答题、总评和批注。 */
export type QuickVerdict = Extract<Verdict, 'not_mine' | 'on_hold'>;

export const QUICK_VERDICTS: readonly QuickVerdict[] = ['not_mine', 'on_hold'];

export function isQuickVerdict(v: unknown): v is QuickVerdict {
  return (QUICK_VERDICTS as readonly unknown[]).includes(v);
}

export type AnnotationKind = 'comment' | 'change_request' | 'question';

/** 批注锚点（方案 §2.4）。整页意见写在批阅的 comment（总评）里，不是批注；某道题的意见写在答案的 note 里。 */
export type AnnotationAnchor =
  | {
      type: 'text';
      block: string;
      section: string | null;
      /** 选中的原文，以及前后各最多 32 个字符的上下文，用于区分重复出现的文字。 */
      quote: { exact: string; prefix: string; suffix: string };
    }
  | { type: 'block'; block: string; section: string | null };
