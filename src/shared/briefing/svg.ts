/**
 * SVG 图（```svg 代码块、data:image/svg+xml 内联图片）的校验。网站把它当图片显示（<img> + data 地址）：
 * 浏览器对当图片加载的 SVG 不执行脚本、不加载外部资源，SMIL 和 CSS 动画照常播放。
 *
 * 当图片加载的 SVG 必须是格式正确的 XML，有一处不对整张图就显示不出来，所以这里用字符串扫一遍（不引 XML 解析库）：
 * 标签配对、属性带引号、& 都是合法的实体、没有 DOCTYPE 和 ENTITY、名字空间前缀都声明过。纯函数，浏览器和 Node 都能运行。
 */
import type { Code } from 'mdast';
import { charCount, forbiddenChar, type IssueCollector } from './issues';
import type { SvgImage } from './types';

/** 单张 SVG 源码的上限：256 KB（UTF-8 字节）。 */
export const SVG_MAX_BYTES = 256 * 1024;
/** 宽高比上限：长边不超过短边的 20 倍。 */
export const SVG_MAX_RATIO = 20;
/** 图注最多几个字。 */
export const SVG_CAPTION_MAX = 120;

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/** lang 为 svg 的代码块（不区分大小写）。 */
export function isSvgCode(node: Code): boolean {
  return node.lang?.toLowerCase() === 'svg';
}

export type SvgCheck =
  | { ok: true; source: string; width: number; height: number }
  /** line：出错的地方在 SVG 源码里的第几行（从 1 开始）；说不清在哪时没有。 */
  | { ok: false; message: string; hint: string; line?: number };

const EXAMPLE_HEAD = '<svg viewBox="0 0 640 240" xmlns="http://www.w3.org/2000/svg">';

/**
 * 校验一段 SVG 源码。合格时 source 是拿去显示的源码：去掉了开头的 BOM、空白和 <?xml …?> 声明，根元素补上了缺的 xmlns；
 * width、height 是最大显示尺寸（见 SvgImage）。
 */
export function checkSvgSource(raw: string): SvgCheck {
  const bytes = new TextEncoder().encode(raw).byteLength;
  if (bytes > SVG_MAX_BYTES) {
    return {
      ok: false,
      message: `SVG 有 ${Math.ceil(bytes / 1024)} KB，超过了单张 256 KB 的上限`,
      hint: '删掉编辑器导出的元数据和注释、合并路径、坐标保留一两位小数；照片一类的图转成 webp 用内联图片（#images）',
    };
  }
  let text = raw.replace(/^\uFEFF/, '');
  let start = skipSpace(text, 0);
  if (text.startsWith('<?xml', start)) {
    const end = text.indexOf('?>', start);
    if (end < 0) return { ok: false, message: '开头的 <?xml …?> 声明没有写完', hint: '删掉这一行，直接以 <svg 开头', line: 1 };
    start = skipSpace(text, end + 2);
  }
  const dtd = /<!(DOCTYPE|ENTITY)/i.exec(text);
  if (dtd) {
    return {
      ok: false,
      message: `SVG 里不能有 <!${dtd[1]!.toUpperCase()}`,
      hint: '删掉 <!DOCTYPE …> 和 <!ENTITY …>：图片里用不到，实体直接写成字符或 &#数字;',
      line: lineAt(text, dtd.index),
    };
  }
  if (!/^<svg[\s/>]/.test(text.slice(start, start + 5))) {
    return {
      ok: false,
      message: '内容要以 <svg 开头（前面只能有空白和 <?xml …?> 声明）',
      hint: `整块写成一个 <svg> 元素，例如 ${EXAMPLE_HEAD} … </svg>；不要放进 HTML，也不要在前面写注释`,
      line: lineAt(text, start),
    };
  }
  text = text.slice(start).trimEnd();
  const offset = lineAt(raw.replace(/^\uFEFF/, ''), start) - 1;

  const scan = scanXml(text);
  if (!scan.ok) return { ok: false, message: scan.message, hint: scan.hint, line: scan.at === undefined ? undefined : offset + lineAt(text, scan.at) };
  const attrs = scan.rootAttrs;

  const ns = attrs.get('xmlns');
  if (ns !== undefined && ns !== SVG_NS) {
    return { ok: false, message: `根元素的 xmlns 写成了「${short(ns)}」`, hint: `写成 xmlns="${SVG_NS}"，或者干脆不写（网站会补上）`, line: offset + 1 };
  }
  const missing = [...scan.undeclared].filter((p) => p !== 'xlink');
  if (missing.length > 0) {
    return {
      ok: false,
      message: `用了没有声明的名字空间前缀 ${missing.map((p) => `${p}:`).join('、')}`,
      hint: '删掉编辑器专用的属性和元素（例如 inkscape:、sodipodi:），或者在根元素上用 xmlns:前缀="…" 声明',
    };
  }

  const size = sizeOf(attrs);
  if (typeof size === 'string') {
    return { ok: false, message: size, hint: `在根元素上写 viewBox="0 0 宽 高"，例如 ${EXAMPLE_HEAD}；需要限制显示宽度时再写数字的 width、height`, line: offset + 1 };
  }
  const ratio = Math.max(size.width / size.height, size.height / size.width);
  if (ratio > SVG_MAX_RATIO) {
    return {
      ok: false,
      message: `宽高比是 ${round(size.width)}:${round(size.height)}，长边超过了短边的 ${SVG_MAX_RATIO} 倍`,
      hint: '改一下 viewBox 的宽高；特别长的图拆成几张',
      line: offset + 1,
    };
  }

  // 根元素补上 xmlns（当图片加载的 SVG 必须有）；用了 xlink: 却没声明时也补上
  let extra = '';
  if (ns === undefined) extra += ` xmlns="${SVG_NS}"`;
  if (scan.undeclared.has('xlink')) extra += ` xmlns:xlink="${XLINK_NS}"`;
  const source = extra ? `<svg${extra}${text.slice(4)}` : text;
  return { ok: true, source, width: size.width, height: size.height };
}

/** UTF-8 源码 → data:image/svg+xml;base64,…（不用 Buffer）。 */
export function svgDataUrl(source: string): string {
  const bytes = new TextEncoder().encode(source);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}

/** 解析一个顶层的 ```svg 块；写错时给 invalid_svg 警告、返回 null（渲染端按普通代码块显示）。 */
export function parseSvgBlock(code: Code, issues: IssueCollector): SvgImage | null {
  const fenceLine = code.position?.start.line ?? 1;
  const warn = (message: string, line: number, hint: string, field?: string) =>
    issues.warn('invalid_svg', `${message}，按普通代码块显示`, 'svg', { line, hint, field });

  const caption = (code.meta ?? '').trim() || null;
  if (caption !== null) {
    const bad = forbiddenChar(caption, false);
    if (bad !== null) {
      warn(`SVG 的图注含有不允许的字符 ${bad}`, fenceLine, '图注写在 ```svg 同一行的后面，只能是一行可见文字', 'caption');
      return null;
    }
    const n = charCount(caption);
    if (n > SVG_CAPTION_MAX) {
      warn(`SVG 的图注有 ${n} 个字，超过了 ${SVG_CAPTION_MAX} 字`, fenceLine, '图注只写一句话说明这张图；长的说明写进正文', 'caption');
      return null;
    }
  }
  if (!code.value.trim()) {
    warn(`第 ${fenceLine} 行的 SVG 是空的`, fenceLine, `在 \`\`\`svg 和结尾的 \`\`\` 之间写一个完整的 <svg> 元素，例如 ${EXAMPLE_HEAD} … </svg>`);
    return null;
  }
  const r = checkSvgSource(code.value);
  if (!r.ok) {
    warn(r.message, r.line === undefined ? fenceLine : fenceLine + r.line, r.hint);
    return null;
  }
  return { src: svgDataUrl(r.source), width: r.width, height: r.height, caption };
}

/* ---------------- 尺寸 ---------------- */

const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const VIEWBOX_RE = new RegExp(`^\\s*(${NUM})(?:\\s*,\\s*|\\s+)(${NUM})(?:\\s*,\\s*|\\s+)(${NUM})(?:\\s*,\\s*|\\s+)(${NUM})\\s*$`);
const LENGTH_RE = new RegExp(`^\\s*(${NUM})\\s*(?:px)?\\s*$`);

/** 数字的 width、height（可以带 px）；百分比、其他单位、0 和负数都不算。 */
function lengthOf(v: string | undefined): number | null {
  const m = v === undefined ? null : LENGTH_RE.exec(v);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 最大显示尺寸；说不出来时返回错误信息。 */
function sizeOf(attrs: Map<string, string>): { width: number; height: number } | string {
  const w = lengthOf(attrs.get('width'));
  const h = lengthOf(attrs.get('height'));
  const vbRaw = attrs.get('viewBox');
  let vb: { width: number; height: number } | null = null;
  if (vbRaw !== undefined) {
    const m = VIEWBOX_RE.exec(vbRaw);
    const vw = m ? Number(m[3]) : NaN;
    const vh = m ? Number(m[4]) : NaN;
    if (!(Number.isFinite(vw) && Number.isFinite(vh) && vw > 0 && vh > 0)) {
      return `根元素的 viewBox="${short(vbRaw)}" 不对：要写 4 个数字「x y 宽 高」，宽和高大于 0`;
    }
    vb = { width: vw, height: vh };
  }
  if (w !== null && h !== null) return { width: w, height: h };
  if (vb && w !== null) return { width: w, height: (w * vb.height) / vb.width };
  if (vb && h !== null) return { width: (h * vb.width) / vb.height, height: h };
  if (vb) return vb;
  return '根元素既没有 viewBox，也没有数字的 width 和 height，算不出宽高比';
}

/* ---------------- XML 扫描 ---------------- */

type Scan =
  | { ok: true; rootAttrs: Map<string, string>; undeclared: Set<string> }
  | { ok: false; message: string; hint: string; at?: number };

const NAME_RE = /[A-Za-z_\u00C0-\uFFFF][\w.\-:\u00B7\u00C0-\uFFFF]*/y;
const SPACE_RE = /[ \t\r\n]*/y;
const ENTITY_RE = /&(?:#[0-9]{1,7}|#x[0-9a-fA-F]{1,6}|lt|gt|amp|quot|apos);/y;
const ESCAPE_HINT = '文字和属性值里的 & 写成 &amp;，< 写成 &lt;；只能用 &lt; &gt; &amp; &quot; &apos; 和 &#数字; 这几种实体';

/**
 * 从根元素开始扫一遍：元素、属性、文字、注释、CDATA、处理指令。只往前走，不回溯，256 KB 以内是线性时间。
 * 不检查元素和属性是不是 SVG 认识的（不认识的浏览器会忽略）。
 */
function scanXml(text: string): Scan {
  const stack: { name: string; at: number }[] = [];
  const declared = new Set<string>(['xml', 'xmlns']);
  const used = new Map<string, number>();
  let rootAttrs: Map<string, string> | null = null;
  let rootClosed = false;
  let i = 0;
  const fail = (message: string, hint: string, at?: number): Scan => ({ ok: false, message, hint, at });
  const usePrefix = (name: string, at: number) => {
    const c = name.indexOf(':');
    if (c > 0 && !used.has(name.slice(0, c))) used.set(name.slice(0, c), at);
  };

  while (i < text.length) {
    const lt = text.indexOf('<', i);
    const textEnd = lt < 0 ? text.length : lt;
    if (textEnd > i) {
      const chunk = text.slice(i, textEnd);
      if (rootClosed || stack.length === 0) {
        if (chunk.trim()) return fail('</svg> 后面还有内容', '一块里只写一个 <svg> 元素，结尾的 </svg> 后面不要再写东西', i);
      } else {
        const bad = badEntity(text, i, textEnd);
        if (bad >= 0) return fail(`有没有转义的 &：「${short(text.slice(bad, bad + 12))}」`, ESCAPE_HINT, bad);
      }
    }
    if (lt < 0) break;
    i = lt;
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      if (end < 0) return fail('注释 <!-- 没有用 --> 结束', '补上 -->，或者删掉这段注释', i);
      i = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      if (stack.length === 0) return fail('</svg> 后面还有内容', '一块里只写一个 <svg> 元素', i);
      const end = text.indexOf(']]>', i + 9);
      if (end < 0) return fail('<![CDATA[ 没有用 ]]> 结束', '补上 ]]>', i);
      i = end + 3;
      continue;
    }
    if (text.startsWith('<?', i)) {
      const end = text.indexOf('?>', i + 2);
      if (end < 0) return fail('<? 没有用 ?> 结束', '删掉这段 <? …', i);
      i = end + 2;
      continue;
    }
    if (text.startsWith('<!', i)) return fail('有不认识的 <! 写法', '删掉它；注释写成 <!-- … -->', i);
    if (text.startsWith('</', i)) {
      NAME_RE.lastIndex = i + 2;
      const m = NAME_RE.exec(text);
      if (!m) return fail('结束标签 </ 后面没有元素名', '写成 </元素名>', i);
      const name = m[0];
      SPACE_RE.lastIndex = NAME_RE.lastIndex;
      SPACE_RE.exec(text);
      if (text[SPACE_RE.lastIndex] !== '>') return fail(`结束标签 </${short(name)} 没有用 > 结束`, `写成 </${short(name)}>`, i);
      const open = stack.pop();
      if (!open) return fail(`多了一个 </${short(name)}>`, '删掉它，或者补上对应的开始标签', i);
      if (open.name !== name) {
        return fail(`</${short(name)}> 和第 ${lineAt(text, open.at)} 行的 <${short(open.name)}> 对不上`, `每个元素都要闭合：<${short(open.name)}> … </${short(open.name)}>，没有内容的写成 <${short(open.name)} … />`, i);
      }
      i = SPACE_RE.lastIndex + 1;
      if (stack.length === 0) rootClosed = true;
      continue;
    }
    // 开始标签
    if (rootClosed) return fail('</svg> 后面还有内容', '一块里只写一个 <svg> 元素，结尾的 </svg> 后面不要再写东西', i);
    NAME_RE.lastIndex = i + 1;
    const m = NAME_RE.exec(text);
    if (!m) return fail('有一个 < 后面不是元素名', ESCAPE_HINT, i);
    const name = m[0];
    const tagAt = i;
    usePrefix(name, i);
    const attrs = new Map<string, string>();
    let j = NAME_RE.lastIndex;
    for (;;) {
      SPACE_RE.lastIndex = j;
      SPACE_RE.exec(text);
      const spaced = SPACE_RE.lastIndex > j;
      j = SPACE_RE.lastIndex;
      if (text[j] === '>' || text.startsWith('/>', j)) break;
      if (j >= text.length) return fail(`<${short(name)}> 的开始标签没有写完`, '用 > 或 /> 结束标签', tagAt);
      NAME_RE.lastIndex = j;
      const a = NAME_RE.exec(text);
      if (!a || !spaced) return fail(`<${short(name)}> 的属性写法不对`, '属性之间用空格隔开，每个都写成 名字="值"', j);
      const attr = a[0];
      SPACE_RE.lastIndex = NAME_RE.lastIndex;
      SPACE_RE.exec(text);
      let k = SPACE_RE.lastIndex;
      if (text[k] !== '=') return fail(`<${short(name)}> 的属性 ${short(attr)} 没有写值`, `写成 ${short(attr)}="值"（XML 里属性都要有值和引号）`, j);
      SPACE_RE.lastIndex = k + 1;
      SPACE_RE.exec(text);
      k = SPACE_RE.lastIndex;
      const q = text[k];
      if (q !== '"' && q !== "'") return fail(`<${short(name)}> 的属性 ${short(attr)} 的值没有加引号`, `写成 ${short(attr)}="值"`, j);
      const end = text.indexOf(q, k + 1);
      if (end < 0) return fail(`<${short(name)}> 的属性 ${short(attr)} 的引号没有配对`, '补上结尾的引号', j);
      const lt2 = text.indexOf('<', k + 1);
      if (lt2 >= 0 && lt2 < end) return fail(`<${short(name)}> 的属性 ${short(attr)} 的值里有 <`, ESCAPE_HINT, lt2);
      const bad = badEntity(text, k + 1, end);
      if (bad >= 0) return fail(`<${short(name)}> 的属性 ${short(attr)} 的值里有没有转义的 &`, ESCAPE_HINT, bad);
      if (attrs.has(attr)) return fail(`<${short(name)}> 的属性 ${short(attr)} 写了两次`, '删掉一个', j);
      attrs.set(attr, text.slice(k + 1, end));
      if (attr.startsWith('xmlns:')) declared.add(attr.slice(6));
      else usePrefix(attr, j);
      j = end + 1;
    }
    if (!rootAttrs) {
      if (name !== 'svg') return fail(`根元素是 <${short(name)}>，要是 <svg>`, `整块写成一个 <svg> 元素`, tagAt);
      rootAttrs = attrs;
    }
    if (text[j] === '/') {
      i = j + 2;
      if (stack.length === 0) rootClosed = true;
    } else {
      stack.push({ name, at: tagAt });
      i = j + 1;
    }
  }
  const open = stack.at(-1);
  if (open) return fail(`第 ${lineAt(text, open.at)} 行的 <${short(open.name)}> 没有闭合`, `补上 </${short(open.name)}>；没有内容的元素写成 <${short(open.name)} … />；整块要以 </svg> 结束`, open.at);
  if (!rootAttrs) return fail('没有 <svg> 元素', `整块写成一个 <svg> 元素`);
  const undeclared = new Set([...used.keys()].filter((p) => !declared.has(p)));
  return { ok: true, rootAttrs, undeclared };
}

/** [from, to) 里第一个不合法的 &（不是那几种实体）的位置；都合法返回 -1。 */
function badEntity(text: string, from: number, to: number): number {
  for (let a = text.indexOf('&', from); a >= 0 && a < to; a = text.indexOf('&', a + 1)) {
    ENTITY_RE.lastIndex = a;
    if (!ENTITY_RE.exec(text) || ENTITY_RE.lastIndex > to) return a;
  }
  return -1;
}

function skipSpace(text: string, i: number): number {
  while (i < text.length && ' \t\r\n'.includes(text[i]!)) i++;
  return i;
}

/** offset 所在的行（从 1 开始）。只在出错时算一次。 */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let k = text.indexOf('\n'); k >= 0 && k < offset; k = text.indexOf('\n', k + 1)) line++;
  return line;
}

/** 错误信息里引用原文时最多 30 个字，换行等控制字符换成空格。 */
function short(s: string): string {
  const chars = [...s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')];
  return chars.length > 30 ? `${chars.slice(0, 30).join('')}…` : chars.join('');
}

function round(n: number): string {
  return String(Math.round(n * 100) / 100);
}
