/**
 * SVG 图（```svg 代码块、data:image/svg+xml 内联图片）的校验。网站把它当图片显示（<img> + data 地址）：
 * 浏览器对当图片加载的 SVG 不执行脚本、不加载外部资源，SMIL 和 CSS 动画照常播放。
 *
 * 当图片加载的 SVG 必须是格式正确的 XML，有一处不对整张图就显示不出来，所以这里用字符串扫一遍（不引 XML 解析库）：
 * 标签配对、属性带引号、& 都是合法的实体（数字引用指向 XML 允许的字符）、没有 DOCTYPE 和 ENTITY、注释里没有 --、
 * 名字空间前缀在用到的地方都声明过（按元素的作用域算）。
 *
 * 纵深防御：脚本（<script>、on… 事件属性、javascript: 地址）和指向外部的引用（href、src 不是 # 或 data: 开头的，
 * CSS 里的 url(http…)、@import，处理指令）在 <img> 里本来就不执行、不加载，但留着会让图缺一块，
 * 机主把图另存下来单独打开时也不安全，所以一律拒收。<foreignObject> 允许。纯函数，浏览器和 Node 都能运行。
 */
import type { Code } from 'mdast';
import { blockFailer } from './block-fields';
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
  const ctrl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.exec(text);
  if (ctrl) {
    const code = `U+${ctrl[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    return { ok: false, message: `SVG 里有 XML 不允许的控制字符 ${code}`, hint: '删掉它：XML 里除了制表符、换行、回车，别的控制字符都不能出现', line: lineAt(text, ctrl.index) };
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
  if (scan.needXlink) extra += ` xmlns:xlink="${XLINK_NS}"`;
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
  const { fail: warn } = blockFailer(issues, 'invalid_svg', 'svg');

  const caption = (code.meta ?? '').trim() || null;
  if (caption !== null) {
    const bad = forbiddenChar(caption, false);
    if (bad !== null) {
      warn(`SVG 的图注含有不允许的字符 ${bad}`, fenceLine, 'caption', '图注写在 ```svg 同一行的后面，只能是一行可见文字');
      return null;
    }
    const n = charCount(caption);
    if (n > SVG_CAPTION_MAX) {
      warn(`SVG 的图注有 ${n} 个字，超过了 ${SVG_CAPTION_MAX} 字`, fenceLine, 'caption', '图注只写一句话说明这张图；长的说明写进正文');
      return null;
    }
  }
  if (!code.value.trim()) {
    warn(`第 ${fenceLine} 行的 SVG 是空的`, fenceLine, undefined, `在 \`\`\`svg 和结尾的 \`\`\` 之间写一个完整的 <svg> 元素，例如 ${EXAMPLE_HEAD} … </svg>`);
    return null;
  }
  const r = checkSvgSource(code.value);
  if (!r.ok) {
    warn(r.message, r.line === undefined ? fenceLine : fenceLine + r.line, undefined, r.hint);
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
    const [vx, vy, vw, vh] = m ? [m[1], m[2], m[3], m[4]].map(Number) : [NaN, NaN, NaN, NaN];
    // 四个数都要是有限的（1e999 这种写法解出来是 Infinity，浏览器认不出这个 viewBox）
    if (![vx, vy, vw, vh].every(Number.isFinite) || !(vw! > 0 && vh! > 0)) {
      return `根元素的 viewBox="${short(vbRaw)}" 不对：要写 4 个数字「x y 宽 高」，都是正常大小的数，宽和高大于 0`;
    }
    vb = { width: vw!, height: vh! };
  }
  if (w !== null && h !== null) return { width: w, height: h };
  if (vb && w !== null) return { width: w, height: (w * vb.height) / vb.width };
  if (vb && h !== null) return { width: (h * vb.width) / vb.height, height: h };
  if (vb) return vb;
  return '根元素既没有 viewBox，也没有数字的 width 和 height，算不出宽高比';
}

/* ---------------- XML 扫描 ---------------- */

type Scan =
  /** needXlink：用了 xlink: 却没有声明（网站在根元素上补上声明）。 */
  | { ok: true; rootAttrs: Map<string, string>; needXlink: boolean }
  | { ok: false; message: string; hint: string; at?: number };

const NAME_RE = /[A-Za-z_\u00C0-\uFFFF][\w.\-:\u00B7\u00C0-\uFFFF]*/y;
const SPACE_RE = /[ \t\r\n]*/y;
const ENTITY_RE = /&(?:#([0-9]{1,7})|#x([0-9a-fA-F]{1,6})|lt|gt|amp|quot|apos);/y;
const ESCAPE_HINT = '文字和属性值里的 & 写成 &amp;，< 写成 &lt;；只能用 &lt; &gt; &amp; &quot; &apos; 和 &#数字; 这几种实体';
const SCRIPT_HINT = '图片里的脚本不会执行，删掉它：动画用 SVG 自带的 <animate>、<animateMotion>，或者 <style> 里的 CSS @keyframes';
const EXTERNAL_HINT = '当图片显示的 SVG 不加载外部资源，删掉它：外部图片换成 data: 地址内联，样式写进 <style>，字体用系统字体，引用图里的元素写 href="#id"';
const PREFIX_HINT = '删掉编辑器专用的属性和元素（例如 inkscape:、sodipodi:），或者在用到它的元素或外层元素上用 xmlns:前缀="…" 声明';

/** 不允许的元素：脚本，以及会嵌入别的文档的 HTML 元素（在 <foreignObject> 里）。 */
const DENIED_ELEMENTS = new Set(['script', 'handler', 'iframe', 'frame', 'frameset', 'embed', 'object', 'applet', 'base']);

/** 名字去掉名字空间前缀、转小写（svg:script → script）。 */
const localName = (name: string) => name.slice(name.indexOf(':') + 1).toLowerCase();

/** 属性值里的实体还原成字符（检查 javascript: 这类写法时用：&#106;avascript: 也算）。 */
function decodeEntities(v: string): string {
  return v.replace(/&(?:#([0-9]{1,7})|#x([0-9a-fA-F]{1,6})|(lt|gt|amp|quot|apos));/g, (_, dec: string, hex: string, named: string) => {
    if (named) return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[named as 'lt']!;
    const cp = dec ? Number(dec) : parseInt(hex, 16);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
  });
}

/** 引用的是图里的东西或者内联的数据：空的、# 开头、data: 开头。 */
function isLocalRef(v: string): boolean {
  const t = v.trim();
  return t === '' || t.startsWith('#') || /^data:/i.test(t);
}

/** 写地址的属性（链接、图片、表单提交）：只能指向图里（#…）或者内联的数据（data:）。 */
const URL_ATTRS = new Set(['href', 'src', 'srcset', 'action', 'formaction', 'poster']);
/** 能写 url() 的呈现属性：填充、描边、裁剪、遮罩、滤镜、箭头、光标。 */
const URL_PRESENTATION_ATTRS = new Set(['fill', 'stroke', 'clip-path', 'mask', 'filter', 'marker', 'marker-start', 'marker-mid', 'marker-end', 'cursor']);
/** 动画元素：from、to、by、values 会被赋给 attributeName 指的属性，按那个属性检查。 */
const ANIMATION_ELEMENTS = new Set(['set', 'animate', 'animatecolor', 'animatetransform', 'animatemotion']);
const ANIMATION_VALUES = ['from', 'to', 'by', 'values'];

/** 事件属性：没有前缀、on 后面跟字母（onload、onclick）。xmlns:on、foo:onload 这类带前缀的不是。 */
const isEventAttr = (attr: string) => /^on[a-z]/i.test(attr);

/** 一个地址（javascript: 是脚本，别的不是 # 或 data: 开头的是外部引用）；没问题返回 null。 */
function urlProblem(value: string): { message: string; hint: string } | null {
  const compact = value.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
  if (compact.includes('javascript:') || compact.includes('vbscript:')) return { message: '里有 javascript: 地址', hint: SCRIPT_HINT };
  if (!isLocalRef(value)) return { message: `指向外部的「${short(value.trim())}」`, hint: EXTERNAL_HINT };
  return null;
}

/** srcset 是「地址 说明, 地址 说明」的列表：每一项的地址都要是图里的或内联的。 */
function srcsetProblem(value: string): { message: string; hint: string } | null {
  for (const item of value.split(/,\s+/)) {
    const bad = urlProblem(item.trim().split(/\s+/)[0] ?? '');
    if (bad) return bad;
  }
  return null;
}

/** CSS 转义还原成字符：\75rl( 就是 url(，@\69mport 就是 @import。 */
function decodeCssEscapes(css: string): string {
  return css.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n\r\f0-9a-fA-F])/g, (_, hex: string | undefined, ch: string | undefined) => {
    if (ch !== undefined) return ch;
    const cp = parseInt(hex!, 16);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\uFFFD';
  });
}

/** 一段 CSS 里指向外部的东西（@import、不是图里也不是内联数据的 url() 和 image-set()）；没有返回 null。 */
function cssRefProblem(css: string, withImport: boolean): string | null {
  if (withImport && /@import/i.test(css)) return '有 @import';
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)?/gi)) {
    if (!isLocalRef(m[2]!)) return `的 url(${short(m[2]!.trim())}) 指向外部`;
  }
  for (const m of css.matchAll(/image-set\(([^)]*)\)/gi)) {
    for (const q of m[1]!.matchAll(/(['"])(.*?)\1/g)) if (!isLocalRef(q[2]!)) return `的 image-set(${short(q[2]!)}) 指向外部`;
  }
  return null;
}

/**
 * CSS（<style> 的全部内容、style 属性、fill="url(…)" 这类属性）里指向外部的东西；没有返回 null。
 * 先把 CSS 转义还原再查。CSS 注释在真正的 CSS 里拆不开关键字（u/**\/rl( 不是 url(），不用去掉；
 * 夹在 url( 和地址之间的注释会被当成地址的一部分，照样查得出来。withImport：只在 <style> 和 style 属性里查 @import。
 */
function cssProblem(css: string, withImport = true): string | null {
  return cssRefProblem(decodeCssEscapes(css), withImport);
}

/** 属性上的脚本和外部引用；没问题返回 null。value 是还原过实体的值。只查事件属性、写地址的属性、style 和能写 url() 的呈现属性。 */
function attrProblem(attr: string, value: string): { message: string; hint: string } | null {
  if (attr === 'xmlns' || attr.startsWith('xmlns:')) return null;
  if (isEventAttr(attr)) return { message: '是事件处理（on…），图片里不能写脚本', hint: SCRIPT_HINT };
  const local = localName(attr);
  if (local === 'srcset') return srcsetProblem(value);
  if (URL_ATTRS.has(local)) return urlProblem(value);
  if (local === 'style' || URL_PRESENTATION_ATTRS.has(local)) {
    const css = cssProblem(value, local === 'style');
    return css ? { message: css, hint: EXTERNAL_HINT } : null;
  }
  return null;
}

/**
 * 从根元素开始扫一遍：元素、属性、文字、注释、CDATA、处理指令。只往前走，不回溯，256 KB 以内是线性时间。
 * 不检查元素和属性是不是 SVG 认识的（不认识的浏览器会忽略）。
 * 名字空间前缀按作用域算：一个元素上的 xmlns:p 只管它自己和它里面的元素（inScope 记每个前缀现在被声明了几层）。
 */
function scanXml(text: string): Scan {
  const stack: { name: string; at: number; decls: string[] }[] = [];
  const inScope = new Map<string, number>();
  let needXlink = false;
  let rootAttrs: Map<string, string> | null = null;
  let rootClosed = false;
  let i = 0;
  const fail = (message: string, hint: string, at?: number): Scan => ({ ok: false, message, hint, at });
  // 正在读的 <style>：它在栈里的位置（-1 表示不在 <style> 里）、开始标签的位置，以及攒下来的全部文字（含 CDATA，不含注释）。
  // 注释能把 @import、url( 拆成几段，所以不逐段查，</style> 时拼起来一起查
  let styleDepth = -1;
  let styleAt = 0;
  let styleText = '';
  /** name 的前缀在这里没有声明：返回前缀；声明过（或者没有前缀）返回 null。 */
  const undeclaredPrefix = (name: string, own: readonly string[]): string | null => {
    const c = name.indexOf(':');
    if (c <= 0) return null;
    const p = name.slice(0, c);
    if (p === 'xml' || p === 'xmlns' || own.includes(p) || (inScope.get(p) ?? 0) > 0) return null;
    // xlink 没声明时网站在根元素上补上
    if (p === 'xlink') {
      needXlink = true;
      return null;
    }
    return p;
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
        if (bad) return fail(bad.message, ESCAPE_HINT, bad.at);
        if (styleDepth >= 0) styleText += decodeEntities(chunk);
      }
    }
    if (lt < 0) break;
    i = lt;
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      if (end < 0) return fail('注释 <!-- 没有用 --> 结束', '补上 -->，或者删掉这段注释', i);
      // XML 的注释里不能有 --，也不能以 - 结尾（<!-- a --->）
      const body = text.slice(i + 4, end);
      if (body.includes('--') || body.endsWith('-')) return fail('注释里有 --', '注释里不要写连续两个减号（例如 -- 或 --->），改成别的写法或者删掉这段注释', i);
      i = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      if (stack.length === 0) return fail('</svg> 后面还有内容', '一块里只写一个 <svg> 元素', i);
      const end = text.indexOf(']]>', i + 9);
      if (end < 0) return fail('<![CDATA[ 没有用 ]]> 结束', '补上 ]]>', i);
      if (styleDepth >= 0) styleText += text.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    // 开头的 <?xml …?> 声明已经去掉了；里面的处理指令（例如 <?xml-stylesheet href="…"?>）会引外部样式表
    if (text.startsWith('<?', i)) return fail('SVG 里不能有 <?…?> 处理指令（例如 xml-stylesheet）', `${EXTERNAL_HINT}；开头的 <?xml …?> 声明可以留着`, i);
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
      for (const p of open.decls) inScope.set(p, inScope.get(p)! - 1);
      if (stack.length === styleDepth) {
        styleDepth = -1;
        const css = cssProblem(styleText);
        if (css) return fail(`<style> 里${css}`, EXTERNAL_HINT, styleAt);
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
    if (DENIED_ELEMENTS.has(localName(name))) {
      return fail(`SVG 里不能有 <${short(name)}>`, localName(name) === 'script' || localName(name) === 'handler' ? SCRIPT_HINT : EXTERNAL_HINT, tagAt);
    }
    const attrs = new Map<string, string>();
    const attrAt = new Map<string, number>();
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
      if (bad) return fail(`<${short(name)}> 的属性 ${short(attr)} 的值里${bad.message}`, ESCAPE_HINT, bad.at);
      if (attrs.has(attr)) return fail(`<${short(name)}> 的属性 ${short(attr)} 写了两次`, '删掉一个', j);
      attrs.set(attr, text.slice(k + 1, end));
      attrAt.set(attr, j);
      j = end + 1;
    }
    // 这个元素自己声明的前缀，它自己的名字和属性就能用
    const decls = [...attrs.keys()].filter((a) => a.startsWith('xmlns:')).map((a) => a.slice(6));
    const badPrefix = undeclaredPrefix(name, decls);
    if (badPrefix) return fail(`<${short(name)}> 用了没有声明的名字空间前缀 ${short(badPrefix)}:`, PREFIX_HINT, tagAt);
    for (const [attr, raw] of attrs) {
      const at = attrAt.get(attr)!;
      const where = `<${short(name)}> 的属性 ${short(attr)}`;
      if (!attr.startsWith('xmlns')) {
        const p = undeclaredPrefix(attr, decls);
        if (p) return fail(`${where}用了没有声明的名字空间前缀 ${short(p)}:`, PREFIX_HINT, at);
      }
      const problem = attrProblem(attr, decodeEntities(raw));
      if (problem) return fail(`${where}${problem.message}`, problem.hint, at);
    }
    // 动画元素把 from、to、by、values 赋给 attributeName 指的属性：<set attributeName="href" to="https://…"/> 和直接写 href 一样
    if (ANIMATION_ELEMENTS.has(localName(name))) {
      const target = (attrs.get('attributeName') ?? '').trim();
      for (const key of ANIMATION_VALUES) {
        const raw = attrs.get(key);
        if (raw === undefined || !target) continue;
        const items = key === 'values' ? decodeEntities(raw).split(';') : [decodeEntities(raw)];
        for (const item of items) {
          const problem = attrProblem(target, item);
          if (problem) return fail(`<${short(name)}> 把 ${short(target)} 改成的值${problem.message}`, problem.hint, attrAt.get(key));
        }
      }
    }
    if (!rootAttrs) {
      if (name !== 'svg') return fail(`根元素是 <${short(name)}>，要是 <svg>`, `整块写成一个 <svg> 元素`, tagAt);
      rootAttrs = attrs;
    }
    if (text[j] === '/') {
      i = j + 2;
      if (stack.length === 0) rootClosed = true;
    } else {
      if (styleDepth < 0 && localName(name) === 'style') {
        styleDepth = stack.length;
        styleAt = tagAt;
        styleText = '';
      }
      stack.push({ name, at: tagAt, decls });
      for (const p of decls) inScope.set(p, (inScope.get(p) ?? 0) + 1);
      i = j + 1;
    }
  }
  const open = stack.at(-1);
  if (open) return fail(`第 ${lineAt(text, open.at)} 行的 <${short(open.name)}> 没有闭合`, `补上 </${short(open.name)}>；没有内容的元素写成 <${short(open.name)} … />；整块要以 </svg> 结束`, open.at);
  if (!rootAttrs) return fail('没有 <svg> 元素', `整块写成一个 <svg> 元素`);
  return { ok: true, rootAttrs, needXlink };
}

/** XML 1.0 允许的字符（数字引用 &#…; 只能指向它们）。 */
function isXmlChar(cp: number): boolean {
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
}

/** [from, to) 里第一处不合法的 &：不是那几种实体，或者数字引用指向 XML 不允许的字符（&#0;）。都合法返回 null。 */
function badEntity(text: string, from: number, to: number): { at: number; message: string } | null {
  for (let a = text.indexOf('&', from); a >= 0 && a < to; a = text.indexOf('&', a + 1)) {
    ENTITY_RE.lastIndex = a;
    const m = ENTITY_RE.exec(text);
    if (!m || ENTITY_RE.lastIndex > to) return { at: a, message: `有没有转义的 &：「${short(text.slice(a, a + 12))}」` };
    if (m[1] !== undefined || m[2] !== undefined) {
      const cp = m[1] !== undefined ? Number(m[1]) : parseInt(m[2]!, 16);
      if (!isXmlChar(cp)) return { at: a, message: `有 XML 不允许的字符引用「${short(m[0])}」` };
    }
  }
  return null;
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
