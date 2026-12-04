import type { ParseOptions, ParsedBriefing } from './types';

/**
 * 解析 Agent 提交的 Markdown（front matter + 正文 + ```decision 选择题）。
 * 纯函数，服务端和浏览器都能运行。由子项 P 实现。
 */
export function parseBriefing(source: string, options: ParseOptions = {}): ParsedBriefing {
  void source;
  void options;
  throw new Error('parseBriefing: 尚未实现（子项 P）');
}
