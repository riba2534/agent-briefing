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

export interface StageInfo {
  steps: string[];
  /** 当前所在的步骤，必须是 steps 之一；没写为 null。 */
  current: string | null;
}

export interface AnnotationReply {
  /** 被回复的批注 id（an_...）。 */
  annotation: string;
  reply: string;
}

export interface FrontMatter {
  title: string;
  summary: string;
  stage: StageInfo | null;
  recommendation: string | null;
  /** 原样保留 Agent 写的 path（未规范化）；规范化由服务端用 normalizeFolderPath 做。 */
  path: string | null;
  slug: string | null;
  replies: AnnotationReply[];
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
  /** 默认 true。 */
  required: boolean;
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
}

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

export type Verdict = 'approve' | 'revise' | 'reject';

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
