/**
 * 自定义视图的文档（GET /api/box/<令牌>/view）。模板由 Agent 或机主写，一律按不可信对待，隔离和盒子完全一样（见 document.ts）：
 * 页面的 iframe 只有 allow-scripts、响应的 CSP 带 sandbox、不能联网。文档里只有模板本身，没有快照数据、空间 id、用户和任何接口地址。
 *
 * 顺序：固定的 head（关 DNS 预解析、去掉 WebRTC、基础样式、报高度）→ 桥接脚本 → css → js → body 里的 html。
 * 三段各待在自己的位置里，谁也不能提前结束、吞掉别的段：
 * - css 直接放进 <style>。那里面只有「</style」能结束它，写成「<\/style」：在 CSS 的字符串和 url() 里 \/ 就是 /，意思不变。
 * - js 不直接写进 <script>：「</script」会提前结束它，「<!--<script」会让真正的结束标签失效，而照着改写（插反斜杠、换成 \x3c）
 *   会改坏正则、String.raw 和 a</script/ 这种写法。所以整段按 JSON 字符串放（「<」都转义），等 html 解析完、DOMContentLoaded 之前，
 *   由一小段脚本原样放进新建的 <script> 执行：和写在 body 末尾一样是全局脚本，html 里的 onclick 用得到它的函数。
 * - html 放在最后：没写完的注释、<template>、<textarea> 只会影响它自己后面，不会让 js 不执行。
 */
import type { DashboardTemplateSource } from '../../shared/dashboard/web';
import { DASHBOARD_BRIDGE_SCRIPT, OPEN_SELECTOR } from './dashboard-bridge';
import { head, REPORTER_SCRIPT, scriptJson } from './document';

/** 网站的设计变量里适合自定义视图用的一组，名字和值照抄 src/web/styles/base.css（测试核对两边一致）。 */
const DESIGN_VARS = `
--hue:256;--chroma:.05;
--backboard:oklch(.958 calc(var(--chroma) * .42) var(--hue));
--wash:oklch(.968 calc(var(--chroma) * .5) var(--hue));
--ink:oklch(.255 calc(var(--chroma) * 1.1) var(--hue));
--ink-2:oklch(.40 var(--chroma) var(--hue));
--ink-3:oklch(.515 calc(var(--chroma) * .85) var(--hue));
--fill:color-mix(in oklch, var(--ink) 6%, transparent);
--hair:color-mix(in oklch, var(--ink) 8%, transparent);
--edge:color-mix(in oklch, var(--ink) 15%, transparent);
--paper:#fff;
--accent:oklch(.53 calc(var(--chroma) * 2.4 + .05) var(--hue));
--accent-ink:oklch(.47 calc(var(--chroma) * 2.4 + .04) var(--hue));
--accent-weak:color-mix(in oklch, var(--accent) 10%, transparent);
--amber:oklch(.80 .15 74);--amber-ink:oklch(.50 .11 62);--amber-weak:oklch(.80 .15 74 / .16);
--green:oklch(.62 .14 152);--green-ink:oklch(.47 .11 152);--green-weak:oklch(.62 .14 152 / .12);
--orange:oklch(.66 .16 48);--orange-ink:oklch(.52 .15 45);--orange-weak:oklch(.66 .16 48 / .12);
--red:oklch(.60 .19 27);--red-ink:oklch(.50 .18 27);--red-weak:oklch(.60 .19 27 / .10);
--shadow-paper:0 0 0 .5px var(--edge), 0 1px 2px color-mix(in oklch, var(--ink) 5%, transparent), 0 10px 30px -14px color-mix(in oklch, var(--ink) 20%, transparent);
--r-xs:6px;--r-sm:9px;--r-md:12px;--r-lg:16px;--r-xl:22px;--r-pill:999px;
--s-1:4px;--s-2:8px;--s-3:12px;--s-4:16px;--s-5:20px;--s-6:24px;--s-8:32px;--s-10:40px;
--fs-xs:12px;--fs-sm:13px;--fs-base:14.5px;--fs-md:15.5px;--fs-lg:17px;--fs-xl:20px;--fs-2xl:26px;--fs-3xl:32px;
--lh-tight:1.15;--lh-ui:1.55;--lh-read:1.85;
--font:-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", system-ui, "Noto Sans CJK SC", sans-serif;
--mono:ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
`.replace(/\n/g, '');

/**
 * 接在盒子的基础样式后面，模板自己的 css 能覆盖它。能点开的元素要有 cursor:pointer：
 * iPhone、iPad 上点没有它的 div 不会产生冒泡到 document 的 click，data-open-* 就不起作用。
 */
const VIEW_STYLE =
  `:root{${DESIGN_VARS}}*,*::before,*::after{box-sizing:border-box}` +
  'body{font-family:var(--font);font-size:var(--fs-base);line-height:var(--lh-ui);color:var(--ink)}' +
  `:focus-visible{outline:2px solid var(--accent);outline-offset:2px}${OPEN_SELECTOR}{cursor:pointer}`;

/** 报高度的脚本每次报都现取 parent；包一层，把它固定成页面：模板顶层有叫 parent 的变量时高度照样报得出去。 */
const VIEW_REPORTER = `(function(parent){${REPORTER_SCRIPT}})(window.parent);`;

/** 在 html 解析完的那一刻（readyState 变成 interactive，早于 DOMContentLoaded）执行模板的 js。 */
function runner(js: string): string {
  return `(function(){var js=${scriptJson(js)};document.addEventListener('readystatechange',function(){var s=document.createElement('script');s.textContent=js;document.head.appendChild(s)},{once:true})})();`;
}

/** 一版模板的完整 HTML 文档。 */
export function dashboardDocument({ html, css, js }: DashboardTemplateSource): string {
  return (
    `<!doctype html><html lang="zh-CN"><head>${head(VIEW_STYLE, VIEW_REPORTER)}<script>${DASHBOARD_BRIDGE_SCRIPT}</script>` +
    `<style>${css.replace(/<\/(?=style)/gi, '<\\/')}</style>` +
    `${js.trim() ? `<script>${runner(js)}</script>` : ''}</head><body>${html}</body></html>`
  );
}
