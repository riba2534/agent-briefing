/**
 * 内联图片（![说明](data:image/png;base64,...)）的校验：类型、base64、文件头特征、宽高。
 * SVG（data:image/svg+xml;base64,...）解开后按 ```svg 代码块的规则校验（svg.ts），不合格给 invalid_svg 警告。
 * 纯函数，浏览器和 Node 都能运行（不用 Buffer）。错误信息里只写行号、类型、大小、宽高，绝不带 base64 数据。
 */
import type { Image, Nodes, RootContent } from 'mdast';
import type { IssueCollector } from './issues';
import { checkSvgSource, SVG_MAX_BYTES, svgDataUrl } from './svg';
import { INLINE_IMAGE_KEY, type InlineImage, type InlineImageMime } from './types';

/** 宽、高各自的上限（像素）。 */
export const INLINE_IMAGE_MAX_SIDE = 8192;
/** 总像素上限：4096×4096。 */
export const INLINE_IMAGE_MAX_PIXELS = 4096 * 4096;
/** 一页里所有内联图片加起来的像素上限（约 6700 万，4 张 4096×4096）：图很多时浏览器解码要占很多内存，手机上会崩。 */
export const INLINE_IMAGE_MAX_PAGE_PIXELS = 4 * INLINE_IMAGE_MAX_PIXELS;

/** 声明的类型 → 规范的类型（image/jpg 当作 image/jpeg）。 */
const ALLOWED = new Map<string, InlineImageMime>([
  ['image/png', 'image/png'],
  ['image/jpeg', 'image/jpeg'],
  ['image/jpg', 'image/jpeg'],
  ['image/webp', 'image/webp'],
  ['image/svg+xml', 'image/svg+xml'],
]);
const MIMES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

type Detected = 'png' | 'jpeg' | 'webp' | 'gif' | 'svg' | 'bmp';

const MIME_OF: Partial<Record<Detected, InlineImageMime>> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' };
const NAME_OF: Record<Detected, string> = { png: 'PNG', jpeg: 'JPEG', webp: 'WebP', gif: 'GIF', svg: 'SVG', bmp: 'BMP' };

const RESIZE_HINT = '缩小到宽 1600 像素以内再内联（例如 sips -Z 1600 shot.png，或 magick shot.png -resize 1600x shot.png）';
const SVG_HINT = 'SVG 写成 data:image/svg+xml;base64,<base64 数据>，或者更简单：把 SVG 源码直接写进 ```svg 代码块（#svg）';
const GIF_HINT = '不支持 GIF（动图）：换成一张 PNG 截图；图片在网上的话，正文里换成链接 [说明](https://…)';
const OTHER_TYPE_HINT = '只支持 PNG、JPEG、WebP 和 SVG：转成其中一种再内联；图片在网上的话，正文里换成链接 [说明](https://…)';
const BASE64_HINT = '写成 data:image/png;base64,<base64 数据>：只支持 base64 编码（例如 base64 -i shot.png | tr -d \'\\n\' 生成）';
const BROKEN_HINT = '重新生成 base64（例如 base64 -i shot.png | tr -d \'\\n\'），不要截断，也不要混进其他字符';

/** 校验正文里所有的 data 地址图片（包括列表、表格、引用、脚注里的），合格的挂上 data.inlineImage。 */
export function validateInlineImages(nodes: readonly RootContent[], issues: IssueCollector): void {
  const page = { pixels: 0 };
  const visit = (node: Nodes): void => {
    if (node.type === 'image') {
      if (/^\s*data:/i.test(node.url)) checkImage(node, issues, page);
      return;
    }
    // 链接里的图片渲染端只显示成文字（不生成 img），不校验、也不占整页的像素额度
    if (node.type === 'link' || node.type === 'linkReference') return;
    if ('children' in node) for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
}

/** 解析器挂在图片节点上的校验结果；没有（外链图片、不合格的 data 图片、旧解析器的数据）为 undefined。 */
export function inlineImageOf(node: Image): InlineImage | undefined {
  const v = (node.data as Record<string, unknown> | undefined)?.[INLINE_IMAGE_KEY] as InlineImage | undefined;
  if (!v || typeof v.src !== 'string' || !MIMES.includes(v.mime)) return undefined;
  return v.src.startsWith(`data:${v.mime};base64,`) ? v : undefined;
}

/** page.pixels：这一页前面已经显示的内联图片的像素合计。 */
function checkImage(node: Image, issues: IssueCollector, page: { pixels: number }): void {
  const line = node.position?.start.line;
  const where = line === undefined ? '内联图片' : `第 ${line} 行的内联图片`;
  // 只记警告、不拒收：以前 data 图片一律显示成「图片：说明」，已经这样写的 Agent 不能因此发布失败；不合格的照旧显示成说明文字
  const fail = (message: string, hint: string) => issues.warn('invalid_image', `${message}；这张图不显示，只显示成「图片：说明」`, 'images', { line, hint });

  const url = node.url.trim();
  const comma = url.indexOf(',');
  // data:[<类型>][;参数]*[;base64],<数据>
  const head = comma < 0 ? url.slice(5) : url.slice(5, comma);
  const params = head.split(';').map((s) => s.trim().toLowerCase());
  const declared = params[0] ?? '';
  const shown = /^[a-z0-9.+-]{1,40}\/[a-z0-9.+-]{1,40}$/.test(declared) ? declared : null;
  const mime = ALLOWED.get(declared);
  if (!mime) {
    const hint = declared.startsWith('image/svg') ? SVG_HINT : declared === 'image/gif' ? GIF_HINT : OTHER_TYPE_HINT;
    fail(
      shown ? `${where}类型是 ${shown}，只支持 PNG、JPEG、WebP、SVG` : `${where}没有写明类型（只支持 image/png、image/jpeg、image/webp、image/svg+xml）`,
      hint,
    );
    return;
  }
  if (comma < 0) {
    fail(`${where}（${mime}）缺少数据：data 地址里没有逗号`, BASE64_HINT);
    return;
  }
  if (params.at(-1) !== 'base64') {
    fail(`${where}（${mime}）没有用 base64 编码`, mime === 'image/svg+xml' ? SVG_HINT : BASE64_HINT);
    return;
  }

  const b64 = decodeBase64Text(url.slice(comma + 1));
  if (!b64) {
    fail(`${where}（${mime}）的 base64 数据解不开（${url.length - comma - 1} 个字符）`, BROKEN_HINT);
    return;
  }
  const size = formatBytes(b64.length);
  if (mime === 'image/svg+xml') {
    checkSvgImage(node, b64, where, size, issues);
    return;
  }
  const detected = detectType(b64);
  const actual = detected ? MIME_OF[detected] : undefined;
  if (!detected || actual !== mime) {
    // 内容和声明的类型对不上（或者根本不是图片）
    let hint: string;
    if (actual) hint = `把开头改成 data:${actual};base64,`;
    else if (detected === 'svg') hint = SVG_HINT;
    else if (detected === 'gif') hint = GIF_HINT;
    else hint = OTHER_TYPE_HINT;
    fail(`${where}声明的是 ${mime}，${detected ? `内容是 ${NAME_OF[detected]}` : '内容不是能识别的图片'}（${size}）`, hint);
    return;
  }

  const dims = readDimensions(detected, b64);
  if (!dims) {
    fail(`${where}（${mime}，${size}）读不出宽高，文件可能不完整或已损坏`, `重新导出一张 PNG、JPEG 或 WebP；${RESIZE_HINT}`);
    return;
  }
  if (dims === 'animated') {
    fail(`${where}（${mime}，${size}）是动图，只支持静态图片`, '换成一张静态截图（PNG、JPEG 或 WebP）；动画在网上的话，正文里换成链接 [说明](https://…)');
    return;
  }
  const { width, height } = dims;
  if (width > INLINE_IMAGE_MAX_SIDE || height > INLINE_IMAGE_MAX_SIDE || width * height > INLINE_IMAGE_MAX_PIXELS) {
    fail(
      `${where}太大：${width}×${height} 像素（${mime}，${size}）。宽、高都不能超过 ${INLINE_IMAGE_MAX_SIDE} 像素，总像素不能超过 4096×4096`,
      RESIZE_HINT,
    );
    return;
  }
  if (page.pixels + width * height > INLINE_IMAGE_MAX_PAGE_PIXELS) {
    fail(`${where}（${width}×${height} 像素）放不下了：一页里的内联图片加起来不能超过约 6700 万像素（4 张 4096×4096）`, `把图片缩小到宽 1600 像素以内，或者拆成几页；${RESIZE_HINT}`);
    return;
  }
  page.pixels += width * height;

  const image: InlineImage = { mime, src: `data:${mime};base64,${b64.text}`, bytes: b64.length, width, height };
  ((node.data ??= {}) as Record<string, unknown>)[INLINE_IMAGE_KEY] = image;
}

/**
 * data:image/svg+xml;base64 的图片：解开后按 ```svg 代码块的规则校验，合格的和代码块一样重新拼 data 地址、按图片显示。
 * 宽高是最大显示尺寸（见 SvgImage）；矢量图不占整页的像素额度。
 */
function checkSvgImage(node: Image, b64: Base64Bytes, where: string, size: string, issues: IssueCollector): void {
  const line = node.position?.start.line;
  const fail = (message: string, hint: string) => issues.warn('invalid_svg', `${where}（SVG，${size}）${message}；这张图不显示，只显示成「图片：说明」`, 'svg', { line, hint });
  if (b64.length > SVG_MAX_BYTES) {
    fail(`超过了单张 256 KB 的上限`, '删掉编辑器导出的元数据和注释、合并路径、坐标保留一两位小数');
    return;
  }
  const bytes = new Uint8Array(b64.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = b64.at(i);
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('不是 UTF-8 文本', '用 UTF-8 保存 SVG 再转 base64；也可以把 SVG 源码直接写进 ```svg 代码块');
    return;
  }
  const r = checkSvgSource(source);
  if (!r.ok) {
    fail(`不合格：${r.message}${r.line === undefined ? '' : `（SVG 第 ${r.line} 行）`}`, r.hint);
    return;
  }
  const image: InlineImage = { mime: 'image/svg+xml', src: svgDataUrl(r.source), bytes: b64.length, width: r.width, height: r.height };
  ((node.data ??= {}) as Record<string, unknown>)[INLINE_IMAGE_KEY] = image;
}

/* ---------------- base64 ---------------- */

const B64_VALUE = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64_VALUE['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.charCodeAt(i)] = i;

/**
 * 按需解码的 base64：只解读到的那几个字节（JPEG 要跳着找 SOF 段），不整份分配内存。
 * text 是规整后的 base64（去掉空白、补齐 =），length 是解码后的字节数。
 */
interface Base64Bytes {
  text: string;
  length: number;
  /** 第 i 个字节；越界返回 -1。 */
  at(i: number): number;
}

/** 和浏览器的 atob 规则一致（忽略 ASCII 空白，= 可以省略）；解不开返回 null。 */
function decodeBase64Text(raw: string): Base64Bytes | null {
  const cleaned = /[\t\n\f\r ]/.test(raw) ? raw.replace(/[\t\n\f\r ]+/g, '') : raw;
  const m = /^([A-Za-z0-9+/]*)(={0,2})$/.exec(cleaned);
  if (!m) return null;
  const body = m[1]!;
  if (body.length % 4 === 1 || (m[2] !== '' && cleaned.length % 4 !== 0)) return null;
  const length = Math.floor((body.length * 3) / 4);
  let group = -1;
  let bits = 0;
  return {
    text: body + '='.repeat((4 - (body.length % 4)) % 4),
    length,
    at(i: number): number {
      if (i < 0 || i >= length) return -1;
      const g = Math.floor(i / 3);
      if (g !== group) {
        group = g;
        bits = 0;
        for (let k = 0; k < 4; k++) {
          const c = body.charCodeAt(g * 4 + k);
          bits = (bits << 6) | (Number.isNaN(c) ? 0 : B64_VALUE[c]!);
        }
      }
      return (bits >> (16 - 8 * (i % 3))) & 0xff;
    },
  };
}

/* ---------------- 文件头和宽高 ---------------- */

function startsWith(b: Base64Bytes, offset: number, bytes: readonly number[]): boolean {
  return bytes.every((x, k) => b.at(offset + k) === x);
}

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = ascii('RIFF');
const WEBP = ascii('WEBP');
const GIF = ascii('GIF8');
const BMP = ascii('BM');
const IHDR = ascii('IHDR');
const VP8 = ascii('VP8 ');
const VP8L = ascii('VP8L');
const VP8X = ascii('VP8X');

function detectType(b: Base64Bytes): Detected | null {
  if (startsWith(b, 0, PNG_SIG)) return 'png';
  if (startsWith(b, 0, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(b, 0, RIFF) && startsWith(b, 8, WEBP)) return 'webp';
  if (startsWith(b, 0, GIF)) return 'gif';
  if (startsWith(b, 0, BMP)) return 'bmp';
  // SVG：文本，开头（跳过 BOM 和空白）是 <
  let i = startsWith(b, 0, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  while (i < 64 && [0x20, 0x09, 0x0a, 0x0d].includes(b.at(i))) i++;
  if (b.at(i) === 0x3c) {
    let head = '';
    for (let k = 0; k < 512 && b.at(i + k) >= 0; k++) head += String.fromCharCode(b.at(i + k));
    if (/<svg[\s>]/i.test(head)) return 'svg';
  }
  return null;
}

const be16 = (b: Base64Bytes, i: number) => (b.at(i) << 8) | b.at(i + 1);
const le16 = (b: Base64Bytes, i: number) => b.at(i) | (b.at(i + 1) << 8);
const le24 = (b: Base64Bytes, i: number) => b.at(i) | (b.at(i + 1) << 8) | (b.at(i + 2) << 16);
const be32 = (b: Base64Bytes, i: number) => ((b.at(i) << 24) >>> 0) + ((b.at(i + 1) << 16) | (b.at(i + 2) << 8) | b.at(i + 3));

/** 读出宽高；读不出（文件头不完整、宽或高为 0）返回 null，动图（APNG、动画 WebP）返回 'animated'。 */
function readDimensions(type: Detected, b: Base64Bytes): { width: number; height: number } | 'animated' | null {
  if ((type === 'png' && pngAnimated(b)) || (type === 'webp' && webpAnimated(b))) return 'animated';
  let dims: { width: number; height: number } | null = null;
  if (type === 'png') dims = pngSize(b);
  else if (type === 'jpeg') dims = jpegSize(b);
  else if (type === 'webp') dims = webpSize(b);
  return dims && dims.width > 0 && dims.height > 0 ? dims : null;
}

const ACTL = ascii('acTL');
const IDAT = ascii('IDAT');

/** APNG：图像数据（IDAT）之前有 acTL 块。块结构是 长度(4) 类型(4) 数据 CRC(4)，从签名后逐块往后走。 */
function pngAnimated(b: Base64Bytes): boolean {
  let i = 8;
  while (i + 8 <= b.length) {
    if (startsWith(b, i + 4, ACTL)) return true;
    if (startsWith(b, i + 4, IDAT)) return false;
    i += 12 + be32(b, i);
  }
  return false;
}

/** 动画 WebP：扩展格式（VP8X）的标志字节里动画位（0x02）是 1。 */
function webpAnimated(b: Base64Bytes): boolean {
  const flags = b.at(20);
  return startsWith(b, 12, VP8X) && flags >= 0 && (flags & 0x02) !== 0;
}

/** PNG：签名后第一个块必须是 IHDR，宽高是其中的两个 32 位大端整数。 */
function pngSize(b: Base64Bytes): { width: number; height: number } | null {
  if (b.length < 24 || !startsWith(b, 12, IHDR)) return null;
  return { width: be32(b, 16), height: be32(b, 20) };
}

/**
 * JPEG：从 SOI 后逐段跳过，一直走到图像数据（SOS）为止，读 SOFn 段（C0–CF，C4、C8、CC 除外）里的高和宽。
 * 和解码器对不上的写法一律当作读不出，免得声明一个小尺寸、实际解出一张大图：
 * - 段标记是 00 或 02–BF（不是合法的段，解码器会跳过去逐字节找下一个标记）；
 * - 有不止一个 SOF（不同的解码器取的不一样）；
 * - 到 SOS 之前没有 SOF。
 */
function jpegSize(b: Base64Bytes): { width: number; height: number } | null {
  let i = 2;
  let size: { width: number; height: number } | null = null;
  while (i < b.length) {
    if (b.at(i) !== 0xff) return null;
    while (b.at(i) === 0xff) i++; // 段前可以有多个填充的 FF
    const marker = b.at(i++);
    if (marker < 0 || marker === 0x00 || (marker >= 0x02 && marker <= 0xbf)) return null;
    // 没有长度的独立标记：TEM、RSTn、SOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    // 图像数据（SOS）：前面恰好有一个 SOF 才算读出；结尾（EOI）之前没有图像数据：读不出
    if (marker === 0xda) return size;
    if (marker === 0xd9) return null;
    const segment = be16(b, i);
    if (segment < 2 || b.at(i + 1) < 0) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (size || segment < 7 || b.at(i + 6) < 0) return null;
      size = { height: be16(b, i + 3), width: be16(b, i + 5) };
    }
    i += segment;
  }
  return null;
}

/** WebP：RIFF 里第一个块是 VP8（有损）、VP8L（无损）或 VP8X（扩展，画布大小）。 */
function webpSize(b: Base64Bytes): { width: number; height: number } | null {
  if (startsWith(b, 12, VP8)) {
    // 帧头 3 字节后是起始码 9D 01 2A，接着是 14 位的宽、高（高 2 位是缩放）
    if (b.length < 30 || !startsWith(b, 23, [0x9d, 0x01, 0x2a])) return null;
    return { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff };
  }
  if (startsWith(b, 12, VP8L)) {
    if (b.length < 25 || b.at(20) !== 0x2f) return null;
    const b1 = b.at(21);
    const b2 = b.at(22);
    const b3 = b.at(23);
    const b4 = b.at(24);
    return { width: 1 + (((b2 & 0x3f) << 8) | b1), height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)) };
  }
  if (startsWith(b, 12, VP8X)) {
    if (b.length < 30) return null;
    return { width: 1 + le24(b, 24), height: 1 + le24(b, 27) };
  }
  return null;
}

/* ---------------- 超过 1 MiB 时的统计 ---------------- */

export interface InlineImageStats {
  /** data:image/ 地址的个数。 */
  count: number;
  /** 这些地址在原文里一共占多少字节。 */
  bytes: number;
  /** 最大的一张：所在行和占的字节数；没有图片为 null。 */
  largest: { line: number; bytes: number } | null;
}

/** 一个地址里「data:image/」后面的类型和参数最多看多少个字符（到逗号为止）。 */
const STATS_HEAD_MAX = 256;
/** 最多统计多少张：再多也不影响「是不是图片占了地方」的判断。 */
const STATS_MAX_COUNT = 10_000;

/** 类型和参数里的字符：字母数字和 _ . + = ; - */
function isHeadChar(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f || c === 0x2e || c === 0x2b || c === 0x3d || c === 0x3b || c === 0x2d;
}

/** base64 数据里的字符：字母数字和 + / = */
function isBase64Char(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x2b || c === 0x2f || c === 0x3d;
}

/**
 * 不做 Markdown 解析，只扫一遍原文里的 data:image/ 地址，统计张数、合计大小和最大一张所在行。
 * 内容超过 1 MiB 时用来告诉 Agent 是不是图片占了地方（服务端读请求体时也可以用，最多 4 MiB）。
 * 整份只往前走一遍（行号随扫描累加，下一张从上一张的数据之后找起，不重叠），不用会回溯的正则：恶意输入也是线性时间。
 */
export function inlineImageStats(source: string): InlineImageStats {
  let count = 0;
  let bytes = 0;
  let largest: InlineImageStats['largest'] = null;
  let line = 1;
  let cursor = 0;
  const re = /data:image\//gi;
  for (let m = re.exec(source); m && count < STATS_MAX_COUNT; m = re.exec(source)) {
    let i = m.index + m[0].length;
    const headEnd = Math.min(source.length, i + STATS_HEAD_MAX);
    while (i < headEnd && isHeadChar(source.charCodeAt(i))) i++;
    if (source.charCodeAt(i) !== 0x2c) {
      // 不是 data:image/<类型>[;参数],<数据> 的写法：从这里接着找
      re.lastIndex = i;
      continue;
    }
    i++;
    while (i < source.length && isBase64Char(source.charCodeAt(i))) i++;
    for (; cursor < m.index; cursor++) if (source.charCodeAt(cursor) === 0x0a) line++;
    const size = i - m.index;
    count++;
    bytes += size;
    if (!largest || size > largest.bytes) largest = { line, bytes: size };
    re.lastIndex = i;
  }
  return { count, bytes, largest };
}

/**
 * 超过 1 MiB 时的说明：内联图片有几张、合计多大、最大的一张在哪一行（line），以及怎么办（hint）。没有内联图片时为 null。
 * 解析器和服务端读请求体时共用（服务端读到上限就报错，走不到解析器）。
 */
export function oversizeImageNote(source: string): { text: string; line: number; hint: string } | null {
  const images = inlineImageStats(source);
  if (!images.largest) return null;
  const { line, bytes } = images.largest;
  return {
    text: `其中内联图片 ${images.count} 张，合计 ${formatBytes(images.bytes)}，最大的一张在第 ${line} 行（${formatBytes(bytes)}）`,
    line,
    hint: '压缩图片（转成 WebP 或 JPEG，质量 80）、缩小到宽 1600 像素以内、只裁剪出关键区域，或者换成链接；正文本身太长就拆成多页',
  };
}

/** 给人看的大小：字节、KB（1024）、MB。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} 字节`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
