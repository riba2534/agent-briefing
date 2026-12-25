/**
 * 盒子的文档和响应头。盒子里的内容（Agent 写的 HTML、Mermaid 源码、ECharts 的 option）一律按不可信对待，
 * 三层互相独立的保护，缺一层盒内脚本也跑不进本站的源：
 * 1. 页面用 <iframe sandbox="allow-scripts"> 加载（web/review/blocks/Box.tsx），没有 allow-same-origin；
 * 2. 响应自己的 CSP 带 sandbox allow-scripts：直接打开这个地址，文档也是不透明源；
 * 3. 请求头 Sec-Fetch-Dest 存在且不是 iframe 时返回 403，不给 HTML（routes/box.ts）。
 * CSP 以 default-src 'none' 起步，盒子里不能联网、不能提交表单、不能嵌套框架、不能起 Worker，只有本站能嵌入它
 * （PUBLIC_URL 的源；没设 BOX_ORIGIN 时再加 'self'）。
 * 跳到外站由父页面 CSP 的 frame-src 挡住（浏览器按父页面的 frame-src 检查子框架的每次导航）。
 *
 * 盒子和页面之间只有一种消息：盒子用 postMessage 报自己的内容高度（BOX_MESSAGE_TYPE）。页面不往盒子里发带数据的消息。
 */
import type { Config } from '../config';
import { ECHARTS_DEFAULT_HEIGHT } from '../../shared/briefing/box';
import type { BoxKind } from '../../shared/briefing/types';
import { BOX_LIB_PREFIX, BOX_MESSAGE_TYPE } from '../../shared/box';
import type { BoxLibFiles } from './libs';

/** 本站的源（PUBLIC_URL 的协议 + 主机 + 端口）。 */
export function siteOrigin(config: Pick<Config, 'publicUrl'>): string {
  return new URL(config.publicUrl).origin;
}

/** 盒子所在的源：设了 BOX_ORIGIN 用它，否则和本站同源。 */
export function boxOriginOf(config: Pick<Config, 'publicUrl' | 'boxOrigin'>): string {
  return config.boxOrigin ?? siteOrigin(config);
}

/** 盒子响应的内容安全策略。 */
export function boxContentSecurityPolicy(config: Pick<Config, 'publicUrl' | 'boxOrigin'>): string {
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src 'unsafe-inline' ${boxOriginOf(config)}${BOX_LIB_PREFIX}`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    'media-src data: blob:',
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    // 不认识这条指令的浏览器会忽略它（WebRTC 另外在文档开头的脚本里去掉，见 NO_WEBRTC_SCRIPT）
    "webrtc 'block'",
    // 没设 BOX_ORIGIN 时盒子和页面同源，写明的本站源之外再加 'self'：开发时、或者用 127.0.0.1 和 localhost 混着访问时，
    // 页面的源和 PUBLIC_URL 不一样。设了 BOX_ORIGIN 时 'self' 指的是盒子源自己，没有意义，不加
    `frame-ancestors ${config.boxOrigin ? '' : "'self' "}${siteOrigin(config)}`,
  ].join('; ');
}

/** 系统字体，和网站一致（不加载网络字体）。 */
const FONT = '-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif';

/** 每个盒子都注入的基础样式：浅色、去掉默认外边距、系统字体。写在最前面，盒子里自己的样式能覆盖它。 */
const BASE_STYLE = `:root{color-scheme:light}html,body{margin:0;padding:0}body{font:14.5px/1.6 ${FONT};color:#1b2130;background:transparent;-webkit-text-size-adjust:100%;overflow-wrap:break-word}`;

/**
 * 报高度的脚本：一开始先报一次「加载到了」（height 为 null），页面据此区分盒子加载成功和失败（403、断网时没有这条）；
 * 之后内容高度一变就报一次。高度按 <html> 的实际高度和 <body> 的滚动高度取大的：不用 documentElement.scrollHeight，
 * 它不会小于 iframe 本身的高度，盒子就只会长高、不会变矮。
 * 目标源写 '*'：消息里只有一个数字，页面按来源窗口核对；写成 PUBLIC_URL 的源时，页面的源和它不一样（开发时、
 * 用 127.0.0.1 和 localhost 混着访问）消息就被丢掉，盒子一律显示成加载失败。
 */
export const REPORTER_SCRIPT = `(function(){var t=${scriptJson(BOX_MESSAGE_TYPE)},last=-1;
function post(h){try{parent.postMessage({type:t,height:h},'*')}catch(e){}}
function send(){var d=document.documentElement,b=document.body;var h=Math.ceil(Math.max(d.getBoundingClientRect().height,b?b.scrollHeight:0));if(h!==last){last=h;post(h)}}
post(null);
document.addEventListener('DOMContentLoaded',function(){send();if(window.ResizeObserver){var r=new ResizeObserver(send);r.observe(document.documentElement);if(document.body)r.observe(document.body)}});
addEventListener('load',send);})();`;

/** 放进 <script> 里的 JSON：转义 <（防止 </script> 提前结束脚本）和 JavaScript 里不能直接出现的两个换行符。 */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** 放进 HTML 属性值和文本里的字符串。 */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

/**
 * CSP 管不到 WebRTC：建一个 RTCPeerConnection 就能向任意 STUN/TURN 服务器发包，把盒子里的内容带出去。
 * 盒子文档最前面的脚本先把这几个构造函数换成不能再改回来的 undefined（在 Agent 的任何脚本之前运行）。
 * 这只是能挡的尽量挡：浏览器对 WebRTC 和 DNS 预解析的限制并不完整，说明文档里写明了。
 */
export const WEBRTC_GLOBALS = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection', 'RTCDataChannel'] as const;
const NO_WEBRTC_SCRIPT = `(function(){var w=window;${scriptJson(WEBRTC_GLOBALS)}.forEach(function(n){try{Object.defineProperty(w,n,{value:undefined,writable:false,configurable:false,enumerable:false})}catch(e){}})})();`;

/**
 * 每个盒子文档开头的固定部分。顺序要紧：关掉 DNS 预解析的 meta、去掉 WebRTC 的脚本排在最前面，
 * 完整文档写法的 html-box 也是先放这一段、再放 Agent 自己的内容（见 boxDocument）。
 * 工作台的自定义视图也用它（dashboard-document.ts），只把报高度的脚本换成包过一层的。
 */
export function head(extraStyle = '', reporter = REPORTER_SCRIPT): string {
  return (
    '<meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off">' +
    `<script>${NO_WEBRTC_SCRIPT}</script>` +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<style>${BASE_STYLE}${extraStyle}</style><script>${reporter}</script>`
  );
}

function page(body: string, extraStyle = ''): string {
  return `<!doctype html><html lang="zh-CN"><head>${head(extraStyle)}</head><body>${body}</body></html>`;
}

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);

/**
 * 内容是不是完整的 HTML 文档：跳过开头的空白和注释之后，以 <!doctype（后面跟空白）或 <html（后面跟空白或 >）开头。
 * 是的话返回它自己的内容从哪里接着放：有 doctype 时在 doctype 之后（开头的注释和 doctype 一起去掉），没有时是 0；不是返回 -1。
 * 逐个字符往前扫，用 indexOf 找注释的结尾，耗时和长度成正比。不能写成 (?:<!--[\s\S]*?-->\s*)* 这种带嵌套量词的正则：
 * 一串 <!----> 后面跟一个对不上的字符会让它指数级回溯，几百字节的盒子就能把单线程的服务卡住几个小时。
 */
export function fullDocumentStart(s: string): number {
  let i = 0;
  for (;;) {
    while (isSpace(s[i])) i++;
    if (!s.startsWith('<!--', i)) break;
    const end = s.indexOf('-->', i + 4);
    if (end < 0) return -1;
    i = end + 3;
  }
  const lead = s.slice(i, i + 10).toLowerCase();
  if (lead.startsWith('<!doctype') && isSpace(lead[9])) {
    const end = s.indexOf('>', i);
    return end < 0 ? 0 : end + 1;
  }
  return lead.startsWith('<html') && (isSpace(lead[5]) || lead[5] === '>') ? 0 : -1;
}

/** 出错时在盒子里显示的样式和函数（Mermaid、ECharts 共用）：一段纯文本，不插 HTML。 */
const FAIL_STYLE = '.ab-fail{margin:0;padding:10px 12px;border-radius:9px;background:#f4f5f8;color:#5a6070;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap}';
const FAIL_FN = `function fail(el,what,e){var p=document.createElement('pre');p.className='ab-fail';p.textContent=what+'：'+(e&&e.message?e.message:String(e));el.replaceChildren(p)}`;

export interface BoxDocumentInput {
  kind: BoxKind;
  /** 内置库的实际文件名（固定名 → 带哈希的文件名，见 libs.ts）；不传时用固定名。 */
  libs?: BoxLibFiles;
  /** 围栏块的内容（code 节点的 value）。echarts 的已经校验过是 JSON 对象。 */
  content: string;
  /** 围栏后面写的 height=；没写为 null。 */
  height: number | null;
}

/** 盒子的完整 HTML 文档。 */
export function boxDocument(input: BoxDocumentInput): string {
  const { kind, content } = input;
  if (kind === 'html') {
    const start = fullDocumentStart(content);
    if (start < 0) return page(content);
    // 完整文档：基础样式和报高度的脚本放在它自己的内容前面（解析器会把它们放进 <head>，它的 <html>、<head> 标签照常合并）
    return `<!doctype html>${head()}${content.slice(start)}`;
  }
  if (kind === 'mermaid') {
    const body =
      '<div id="ab-m" class="ab-m"></div>' +
      `<script type="application/json" id="ab-src">${scriptJson(content)}</script>` +
      `<script src="${BOX_LIB_PREFIX}${input.libs?.['mermaid.min.js'] ?? 'mermaid.min.js'}"></script>` +
      `<script>(function(){${FAIL_FN}var el=document.getElementById('ab-m');var src=JSON.parse(document.getElementById('ab-src').textContent);
if(!window.mermaid){fail(el,'没有加载到 Mermaid',new Error('/box-lib/mermaid.min.js'));return}
var m=window.mermaid;m.initialize({startOnLoad:false,securityLevel:'strict',theme:'neutral',fontFamily:${scriptJson(FONT)}});
Promise.resolve().then(function(){return m.parse(src)}).then(function(){return m.render('ab-mermaid-svg',src)}).then(function(r){el.innerHTML=r.svg},function(e){
var stray=document.getElementById('dab-mermaid-svg');if(stray)stray.remove();fail(el,'Mermaid 图画不出来',e)});})();</script>`;
    return page(body, `body{padding:8px 0}.ab-m{text-align:center}.ab-m svg{max-width:100%;height:auto}${FAIL_STYLE}`);
  }
  // echarts：内容已在发布时校验过是 JSON 对象，这里重新序列化一遍再放进页面
  const option = JSON.parse(content) as unknown;
  const height = input.height ?? ECHARTS_DEFAULT_HEIGHT;
  const body =
    `<div id="ab-c" class="ab-c" role="img" aria-label="${escapeHtml('ECharts 图')}"></div>` +
    `<script type="application/json" id="ab-opt">${scriptJson(option)}</script>` +
    `<script src="${BOX_LIB_PREFIX}${input.libs?.['echarts.min.js'] ?? 'echarts.min.js'}"></script>` +
    `<script>(function(){${FAIL_FN}var el=document.getElementById('ab-c');
if(!window.echarts){fail(el,'没有加载到 ECharts',new Error('/box-lib/echarts.min.js'));return}
try{var opt=JSON.parse(document.getElementById('ab-opt').textContent);var chart=window.echarts.init(el,null,{renderer:'svg'});
chart.setOption({textStyle:{fontFamily:${scriptJson(FONT)}},animation:!matchMedia('(prefers-reduced-motion: reduce)').matches});
chart.setOption(opt);addEventListener('resize',function(){chart.resize()})}catch(e){fail(el,'ECharts 图画不出来',e)}})();</script>`;
  return page(body, `.ab-c{width:100%;height:${height}px}${FAIL_STYLE}`);
}
