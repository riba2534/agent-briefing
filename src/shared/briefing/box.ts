/**
 * 盒子：```html-box、```mermaid、```echarts 三种围栏块。服务器把内容包成一份独立的 HTML 文档，
 * 页面用 <iframe sandbox="allow-scripts"> 加载它（见 server/box/），盒子里的脚本拿不到登录身份、读不到页面、发不出网络请求。
 * 这里只做发布时的校验：围栏后面的 height=、图注，echarts 的内容是不是一个 JSON 对象，一页最多几个盒子。
 * 写错的不拒收：给警告（invalid_box、invalid_echarts），这一块按普通代码块显示。纯函数，浏览器和 Node 都能运行。
 */
import type { Code } from 'mdast';
import { charCount, forbiddenChar, type DocsAnchor, type IssueCollector } from './issues';
import type { BoxKind, BoxSpec } from './types';

/** 一页最多几个盒子（三种合计）。 */
export const BOX_MAX_PER_PAGE = 12;
/** 围栏后面写的 height=：像素，范围。 */
export const BOX_HEIGHT_MIN = 60;
export const BOX_HEIGHT_MAX = 1600;
/** 不写 height 时盒子跟着内容长高，最高到这里，再高就在盒子里滚动。 */
export const BOX_AUTO_HEIGHT_MAX = 1200;
/** 不写 height、盒子还没报高度之前的占位高度。 */
export const BOX_PLACEHOLDER_HEIGHT = 160;
/** ```echarts 不写 height 时图的高度。 */
export const ECHARTS_DEFAULT_HEIGHT = 360;
/** 图注最多几个字。 */
export const BOX_CAPTION_MAX = 120;

/** 围栏的语言名 → 盒子的种类。 */
const LANG_KIND: Record<string, BoxKind> = { 'html-box': 'html', mermaid: 'mermaid', echarts: 'echarts' };

/** 种类 → 围栏的语言名和说明文档的锚点（两者相同）。 */
export const BOX_LANG: Record<BoxKind, 'html-box' | 'mermaid' | 'echarts'> = { html: 'html-box', mermaid: 'mermaid', echarts: 'echarts' };

/** 种类的叫法（警告信息、读屏文字、批注引文里用）。 */
export const BOX_KIND_LABEL: Record<BoxKind, string> = { html: 'HTML Box', mermaid: 'Mermaid 图', echarts: 'ECharts 图' };

/** 是不是盒子的围栏块（语言名不区分大小写）。```html 仍是普通代码块。 */
export function boxKindOf(node: Code): BoxKind | null {
  return LANG_KIND[node.lang?.toLowerCase() ?? ''] ?? null;
}

const HEIGHT_RE = /^height=(.*)$/i;

/**
 * 校验一个盒子的围栏块。seen 是这一页前面已经认出的盒子数（不算写错的）。
 * 合格时返回 BoxSpec；写错的给警告并返回 null，这一块按普通代码块显示。
 */
export function parseBoxBlock(code: Code, kind: BoxKind, seen: number, issues: IssueCollector): BoxSpec | null {
  const line = code.position?.start.line ?? 1;
  const lang = BOX_LANG[kind];
  const label = BOX_KIND_LABEL[kind];
  const warn = (message: string, hint: string, opts: { field?: string; at?: number; code?: string; anchor?: DocsAnchor } = {}) =>
    issues.warn(opts.code ?? 'invalid_box', `${message}，按普通代码块显示`, opts.anchor ?? lang, { line: opts.at ?? line, field: opts.field, hint });

  if (seen >= BOX_MAX_PER_PAGE) {
    warn(
      `一页最多 ${BOX_MAX_PER_PAGE} 个盒子（html-box、mermaid、echarts 合计），第 ${line} 行的${label}是第 ${seen + 1} 个`,
      '把几张图合进一个盒子，或者换成 chart、flow、timeline、svg 这些不占盒子的图块，或者拆成几页',
      { anchor: 'html-box' },
    );
    return null;
  }

  // 围栏后面：可以有一个 height=数字，其余的文字是图注
  let height: number | null = null;
  const words: string[] = [];
  for (const word of (code.meta ?? '').trim().split(/\s+/).filter(Boolean)) {
    const m = HEIGHT_RE.exec(word);
    if (!m) {
      words.push(word);
      continue;
    }
    const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : NaN;
    if (height !== null || !Number.isInteger(n) || n < BOX_HEIGHT_MIN || n > BOX_HEIGHT_MAX) {
      warn(
        height !== null ? `${label}写了两个 height` : `${label}的 height 写成了「${short(m[1]!)}」`,
        `height 写成 ${BOX_HEIGHT_MIN}–${BOX_HEIGHT_MAX} 之间的整数（像素），例如 \`\`\`${lang} height=420；不写就跟着内容自动长高`,
        { field: 'height' },
      );
      return null;
    }
    height = n;
  }
  const caption = words.join(' ') || null;
  if (caption !== null) {
    const bad = forbiddenChar(caption, false);
    if (bad !== null) {
      warn(`${label}的图注含有不允许的字符 ${bad}`, `图注写在 \`\`\`${lang} 同一行的后面，只能是一行可见文字`, { field: 'caption' });
      return null;
    }
    const n = charCount(caption);
    if (n > BOX_CAPTION_MAX) {
      warn(`${label}的图注有 ${n} 个字，超过了 ${BOX_CAPTION_MAX} 字`, '图注只写一句话说明这张图；长的说明写进正文', { field: 'caption' });
      return null;
    }
  }

  if (!code.value.trim()) {
    warn(`第 ${line} 行的${label}是空的`, `在 \`\`\`${lang} 和结尾的 \`\`\` 之间写内容，写法见说明文档 #${lang}`);
    return null;
  }

  if (kind === 'echarts') {
    const problem = echartsProblem(code.value);
    if (problem) {
      warn(problem.message, problem.hint, { code: 'invalid_echarts', at: problem.line === undefined ? line : line + problem.line });
      return null;
    }
  }
  return { kind, height, caption };
}

/** ```echarts 的内容必须是一个 JSON 对象（ECharts 的 option）；不是时返回说明和改法。line 是内容里的第几行（从 1 开始）。 */
function echartsProblem(text: string): { message: string; hint: string; line?: number } | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    // 各家引擎的错误信息不同：V8 写「position 42 (line 3 column 5)」，Firefox 写「line 3 column 5」，Safari 不写位置
    const msg = err instanceof Error ? err.message : '';
    const byLine = /line (\d+)/.exec(msg);
    const byPos = /position (\d+)/.exec(msg);
    const line = byLine ? Number(byLine[1]) : byPos ? text.slice(0, Number(byPos[1])).split('\n').length : undefined;
    return {
      message: 'ECharts 的 option 不是合法的 JSON',
      hint: '写成标准 JSON：键名和字符串都用双引号、最后一项后面不加逗号、不写注释和函数（formatter 用字符串模板，例如 "{b}：{c}"）',
      line,
    };
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { message: 'ECharts 的 option 要是一个 JSON 对象（{ … }）', hint: '整块写成一个对象，例如 {"xAxis": {…}, "yAxis": {}, "series": [{…}]}' };
  }
  return null;
}

function short(s: string): string {
  const chars = [...s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')];
  return chars.length > 20 ? `${chars.slice(0, 20).join('')}…` : chars.join('');
}
