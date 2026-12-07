// 生成 PWA 用的静态资源：应用图标（含 maskable、apple-touch-icon、快捷方式图标）、iOS 启动画面、安装界面截图、
// Web App Manifest，以及 index.html 里 PWA 相关的 <head> 标签（两个 pwa-assets 注释之间的一段）。
//
//   node scripts/pwa-assets/generate.mjs
//   SESSION=my-session node scripts/pwa-assets/generate.mjs   # 换 agent-browser 的会话名（默认 pwa-assets-<进程号>）
//
// 需要 agent-browser（用它启动的无头 Chrome 把 SVG 渲染成 PNG）和 ffmpeg（不透明的 PNG 转 256 色调色板），
// 和 scripts/readme-shots 用的是同一套工具。不加 npm 依赖：和 Chrome 之间直接用 Node 自带的 WebSocket 说 CDP。
//
// 输入都在仓库里：
// - 图标的几何取自 src/web/public/favicon.svg（色板渐变底 + 白纸 + 墨色对勾），改了 logo 重跑即可；
// - 背板色（Manifest 的 background_color、theme_color，启动画面的底色）取自 src/web/styles/base.css 的 --backboard，
//   在浏览器里把 oklch 实际渲染出来再取十六进制；
// - 安装界面截图从 docs/images 复制（scripts/readme-shots 生成的虚构数据截图），重跑 readme-shots 之后再跑一遍本脚本。
// 输出写进 src/web/public/（icons/、splash/、screenshots/、manifest.webmanifest）和 src/web/index.html，都提交到仓库。
// 同样的输入、同一台机器上重跑，输出的文件内容不变。
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WEB = path.join(ROOT, 'src/web');
const PUBLIC = path.join(WEB, 'public');
const SESSION = process.env.SESSION || `pwa-assets-${process.pid}`;

/* ---------------- 应用的名字和说明 ---------------- */

const NAME = 'Agent Briefing';
/** 主屏幕图标下显示的名字：iOS 大约 12 个字符就截断。 */
const SHORT_NAME = 'Briefing';
const DESCRIPTION = 'Agent 用网页向你汇报，你在页面上拍板。';

/* ---------------- iOS 启动画面的设备清单 ---------------- */

/**
 * iOS 只认 apple-touch-startup-image，图片尺寸要和屏幕像素完全一致，所以按设备的逻辑分辨率和像素比逐个列出。
 * 取的是 2026 年底在售、以及还在大量使用的 iPhone 和 iPad 的屏幕规格（同一规格的机型共用一张）；
 * 不在清单里的设备启动时显示 Manifest 的背景色，不影响使用。每个规格出竖屏、横屏各一张。
 */
const DEVICES = [
  // iPhone（像素比都是 3）
  { name: 'iPhone 12–14、16e', width: 390, height: 844, dpr: 3 },
  { name: 'iPhone 14 Pro、15、15 Pro、16', width: 393, height: 852, dpr: 3 },
  { name: 'iPhone 16 Pro、17、17 Pro', width: 402, height: 874, dpr: 3 },
  { name: 'iPhone Air', width: 420, height: 912, dpr: 3 },
  { name: 'iPhone 14 Pro Max、15 Plus、15 Pro Max、16 Plus', width: 430, height: 932, dpr: 3 },
  { name: 'iPhone 16 Pro Max、17 Pro Max', width: 440, height: 956, dpr: 3 },
  // iPad（像素比都是 2）
  { name: 'iPad mini（第 6、7 代）', width: 744, height: 1133, dpr: 2 },
  { name: 'iPad（第 10 代起）、iPad Air 11 英寸', width: 820, height: 1180, dpr: 2 },
  { name: 'iPad Pro 11 英寸（M4 起）', width: 834, height: 1210, dpr: 2 },
  { name: 'iPad Air 13 英寸、iPad Pro 12.9 英寸', width: 1024, height: 1366, dpr: 2 },
  { name: 'iPad Pro 13 英寸（M4 起）', width: 1032, height: 1376, dpr: 2 },
];

/** 启动画面上 logo 的边长（CSS 像素，乘像素比之后是图片里的像素）。 */
const SPLASH_LOGO = 112;

/* ---------------- 安装界面截图 ---------------- */

/**
 * Chrome 的安装界面：手机上显示 narrow（竖向）的，电脑上显示 wide（横向）的；同一类的截图宽高比要一致。
 * 来源是 scripts/readme-shots 生成的截图（虚构数据）。
 */
const SCREENSHOTS = [
  { from: 'docs/images/mobile-top.png', to: 'screenshots/narrow-overview.png', formFactor: 'narrow', label: '手机上的批阅视图：这是什么事、Agent 推荐什么、要你决定哪几件' },
  { from: 'docs/images/mobile-decision.png', to: 'screenshots/narrow-decision.png', formFactor: 'narrow', label: '手机上逐题作答，每题标出 Agent 的推荐' },
  { from: 'docs/images/review.png', to: 'screenshots/wide-review.png', formFactor: 'wide', label: '批阅视图：选择题标出推荐和理由，右侧是对原文写的批注' },
];

/* ---------------- 从 favicon.svg 取几何 ---------------- */

function readLogo() {
  const svg = readFileSync(path.join(PUBLIC, 'favicon.svg'), 'utf8');
  const defs = svg.match(/<defs>[\s\S]*?<\/defs>/)?.[0];
  // 色板：铺满 32×32 的圆角矩形，用渐变填充
  const plate = svg.match(/<rect width="32" height="32" rx="([\d.]+)" fill="url\(#p\)"\/>/);
  const body = plate ? svg.slice(svg.indexOf(plate[0]) + plate[0].length, svg.lastIndexOf('</svg>')) : '';
  // 色板上面的东西：白纸、纸上的两行字、墨色圆章，最后一个 path 是圆章里的对勾
  const check = [...body.matchAll(/<path [^>]*\/>/g)].pop()?.[0];
  if (!defs || !plate || !check || !body.includes('<circle')) {
    throw new Error('favicon.svg 的结构变了（找不到渐变、32×32 的色板、白纸或对勾），先更新本脚本的 readLogo()');
  }
  return { defs, radius: Number(plate[1]), mark: body, check };
}

/** 满版正方形色板（不带圆角，由系统裁形状）上放 logo 的白纸和圆章；scale < 1 时缩小并居中。 */
function fullBleed(logo, scale) {
  // 白纸和圆章合起来的外接框：x 7.5–29.3，y 6–29.3（圆章半径 6 加 0.8 的描边）
  const cx = (7.5 + 29.3) / 2;
  const cy = (6 + 29.3) / 2;
  const tx = 16 - cx * scale;
  const ty = 16 - cy * scale;
  const mark = scale === 1 ? logo.mark : `<g transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${scale})">${logo.mark}</g>`;
  return `${logo.defs}<rect width="32" height="32" fill="url(#p)"/>${mark}`;
}

function iconSvg(size, content) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32">${content}</svg>`;
}

/* ---------------- 和 Chrome 说 CDP ---------------- */

function agentBrowser(...args) {
  return execFileSync('agent-browser', ['--session', SESSION, ...args], { encoding: 'utf8' }).trim();
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error(`连不上 Chrome：${url}`)), { once: true });
  });
  let seq = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message}（${msg.error.code}）`));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const h of [...events]) h(msg);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const once = (method, sessionId) =>
    new Promise((resolve) => {
      const h = (msg) => {
        if (msg.method === method && msg.sessionId === sessionId) {
          events.splice(events.indexOf(h), 1);
          resolve(msg.params);
        }
      };
      events.push(h);
    });
  return { send, once, close: () => ws.close() };
}

/** 新开一个标签页，返回在里面渲染 HTML、截图、执行脚本的方法。 */
async function openPage(cdp) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  await send('Page.enable');
  // 背景透明：圆角图标的四角要透出去
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });

  const load = async (html) => {
    const loaded = cdp.once('Page.loadEventFired', sessionId);
    await send('Page.navigate', { url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}` });
    await loaded;
  };
  return {
    /** 在 width×height（CSS 像素）、像素比 dpr 的视口里渲染 html，截出 (width*dpr)×(height*dpr) 的 PNG。 */
    async render(html, width, height, dpr = 1) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });
      await load(html);
      const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
      return Buffer.from(data, 'base64');
    },
    async evaluate(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (exceptionDetails) throw new Error(`页面脚本出错：${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      return result.value;
    },
    close: () => cdp.send('Target.closeTarget', { targetId }),
  };
}

/* ---------------- 颜色 ---------------- */

/** base.css 里 --backboard 的值（带 var(--hue)、var(--chroma)），连同两个变量的值一起交给浏览器算。 */
function readBackboard() {
  const css = readFileSync(path.join(WEB, 'styles/base.css'), 'utf8');
  const decl = (name) => {
    const m = css.match(new RegExp(`${name}:([^;]+);`));
    if (!m) throw new Error(`base.css 里找不到 ${name}`);
    return m[1].trim();
  };
  return { hue: decl('--hue'), chroma: decl('--chroma'), backboard: decl('--backboard') };
}

/** 在浏览器里把背板色画到 1×1 的画布上，读出 sRGB 的十六进制。 */
async function backboardHex(page) {
  const v = readBackboard();
  await page.render('<!doctype html><body></body>', 8, 8);
  const hex = await page.evaluate(`(() => {
    const el = document.createElement('div');
    el.style.setProperty('--hue', ${JSON.stringify(v.hue)});
    el.style.setProperty('--chroma', ${JSON.stringify(v.chroma)});
    el.style.backgroundColor = ${JSON.stringify(v.backboard)};
    document.body.append(el);
    const color = getComputedStyle(el).backgroundColor;
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase();
  })()`);
  if (!/^#[0-9A-F]{6}$/.test(hex)) throw new Error(`背板色没算出来：${hex}`);
  return hex;
}

/* ---------------- PNG ---------------- */

/** PNG 的宽高（IHDR）。 */
function pngSize(buf) {
  if (buf.toString('latin1', 1, 4) !== 'PNG') throw new Error('不是 PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * 用 ffmpeg 重新压缩 PNG（最高压缩级别、逐行选最好的预测方式）。不透明的图同时转成 256 色调色板
 * （和 readme-shots 的做法一样），体积小很多，肉眼看不出差别；带透明的（圆角图标）保持 RGBA，四角的抗锯齿不丢。
 */
function compress(src, dst, palette) {
  const filter = palette ? ['-vf', 'split[a][b];[a]palettegen=max_colors=256:reserve_transparent=0:stats_mode=full[p];[b][p]paletteuse=dither=none'] : [];
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', src, ...filter, '-frames:v', '1', '-compression_level', '9', '-pred', 'mixed', dst]);
}

/* ---------------- 主流程 ---------------- */

async function main() {
  for (const cmd of ['agent-browser', 'ffmpeg']) {
    try {
      execFileSync('which', [cmd], { stdio: 'ignore' });
    } catch {
      throw new Error(`缺少命令：${cmd}（见本文件开头的说明）`);
    }
  }
  const logo = readLogo();
  const work = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'pwa-assets-'));
  let cdp = null;
  try {
    agentBrowser('open', 'about:blank');
    cdp = await connect(agentBrowser('get', 'cdp-url'));
    const page = await openPage(cdp);
    const backboard = await backboardHex(page);
    console.log(`背板色 ${backboard}`);

    const written = [];
    /** 渲染一张图。opaque 的转调色板；带透明的（圆角图标）保持 RGBA。 */
    const shot = async (rel, html, width, height, { dpr = 1, opaque = true } = {}) => {
      const raw = await page.render(html, width, height, dpr);
      const dst = path.join(PUBLIC, rel);
      mkdirSync(path.dirname(dst), { recursive: true });
      const tmp = path.join(work, rel.replaceAll('/', '_'));
      writeFileSync(tmp, raw);
      compress(tmp, dst, opaque);
      const size = pngSize(readFileSync(dst));
      if (size.width !== width * dpr || size.height !== height * dpr) {
        throw new Error(`${rel} 的尺寸是 ${size.width}×${size.height}，应为 ${width * dpr}×${height * dpr}`);
      }
      written.push(rel);
    };
    const page1 = (body) => `<!doctype html><html><head><style>html,body{margin:0;background:transparent}svg{display:block}</style></head><body>${body}</body></html>`;

    // 1. 应用图标
    const favicon = readFileSync(path.join(PUBLIC, 'favicon.svg'), 'utf8');
    for (const size of [192, 512]) {
      // 桌面用（purpose any）：就是 favicon，圆角之外透明
      await shot(`icons/icon-${size}.png`, page1(favicon.replace('<svg ', `<svg width="${size}" height="${size}" `)), size, size, { opaque: false });
      // 安卓用（maskable）：满版色板，白纸和圆章缩到中心 80% 的安全区以内（离中心最远的点约为边长的 36%）
      await shot(`icons/maskable-${size}.png`, page1(iconSvg(size, fullBleed(logo, 0.79))), size, size);
    }
    // iOS 主屏幕图标：满版不透明，系统自己裁圆角
    await shot('icons/apple-touch-icon.png', page1(iconSvg(180, fullBleed(logo, 1))), 180, 180);
    // 快捷方式「下一份待处理」：同一个 logo，圆章里的对勾换成向右的箭头
    const arrow = logo.check.replace(/ d="[^"]*"/, ' d="M19.6 22.5h5.2M22.6 20.2l2.3 2.3-2.3 2.3"');
    await shot('icons/shortcut-next-192.png', page1(favicon.replace(logo.check, arrow).replace('<svg ', '<svg width="192" height="192" ')), 192, 192, { opaque: false });

    // 2. iOS 启动画面：背板色底 + 居中 logo（和顶栏 logo 一样带一点投影）
    const startup = [];
    for (const d of DEVICES) {
      for (const orientation of ['portrait', 'landscape']) {
        const [w, h] = orientation === 'portrait' ? [d.width, d.height] : [d.height, d.width];
        const rel = `splash/${w * d.dpr}x${h * d.dpr}.png`;
        const html = `<!doctype html><html><head><style>
          html,body{margin:0;height:100%;background:${backboard}}
          body{display:grid;place-items:center}
          svg{display:block;width:${SPLASH_LOGO}px;height:${SPLASH_LOGO}px;filter:drop-shadow(0 6px 14px rgb(38 46 72 / .16))}
        </style></head><body>${favicon}</body></html>`;
        await shot(rel, html, w, h, { dpr: d.dpr });
        startup.push({ ...d, orientation, href: `/${rel}` });
      }
    }

    // 3. 安装界面截图
    const screenshots = [];
    for (const s of SCREENSHOTS) {
      const dst = path.join(PUBLIC, s.to);
      mkdirSync(path.dirname(dst), { recursive: true });
      copyFileSync(path.join(ROOT, s.from), dst);
      const { width, height } = pngSize(readFileSync(dst));
      screenshots.push({ src: `/${s.to}`, sizes: `${width}x${height}`, type: 'image/png', form_factor: s.formFactor, label: s.label });
      written.push(s.to);
    }

    // 4. Manifest
    const png = (src, size, purpose) => ({ src, sizes: `${size}x${size}`, type: 'image/png', ...(purpose ? { purpose } : {}) });
    const manifest = {
      id: '/',
      name: NAME,
      short_name: SHORT_NAME,
      description: DESCRIPTION,
      lang: 'zh-CN',
      dir: 'ltr',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: backboard,
      theme_color: backboard,
      categories: ['productivity', 'business'],
      icons: [
        png('/icons/icon-192.png', 192, 'any'),
        png('/icons/icon-512.png', 512, 'any'),
        png('/icons/maskable-192.png', 192, 'maskable'),
        png('/icons/maskable-512.png', 512, 'maskable'),
      ],
      shortcuts: [
        {
          name: '下一份待处理',
          short_name: '待处理',
          description: '打开最近更新的一份待处理（待批阅的方案或待阅的汇报）',
          url: '/next',
          icons: [png('/icons/shortcut-next-192.png', 192)],
        },
      ],
      screenshots,
    };
    writeFileSync(path.join(PUBLIC, 'manifest.webmanifest'), `${JSON.stringify(manifest, null, 2)}\n`);
    written.push('manifest.webmanifest');

    // 5. index.html 里两个 pwa-assets 注释之间的一段
    const indexPath = path.join(WEB, 'index.html');
    const html = readFileSync(indexPath, 'utf8');
    const begin = '<!-- pwa-assets:begin';
    const end = '<!-- pwa-assets:end -->';
    const i = html.indexOf(begin);
    const j = html.indexOf(end);
    if (i < 0 || j < i) throw new Error('index.html 里找不到 pwa-assets:begin / pwa-assets:end 两行注释');
    const indent = html.slice(html.lastIndexOf('\n', i) + 1, i);
    const lines = [
      `${begin}（scripts/pwa-assets/generate.mjs 生成，改脚本后重跑，不要手改） -->`,
      `<meta name="theme-color" content="${backboard}" />`,
      '<link rel="manifest" href="/manifest.webmanifest" />',
      '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />',
      `<meta name="apple-mobile-web-app-title" content="${SHORT_NAME}" />`,
      // default：内容排在状态栏下方，浅色界面上状态栏文字清楚
      '<meta name="apple-mobile-web-app-status-bar-style" content="default" />',
      // iOS 26 之前的系统要靠它才从主屏幕以独立窗口打开、显示启动画面；mobile-web-app-capable 是它的标准名字
      '<meta name="apple-mobile-web-app-capable" content="yes" />',
      '<meta name="mobile-web-app-capable" content="yes" />',
      ...startup.map(
        (s) =>
          `<link rel="apple-touch-startup-image" media="screen and (device-width: ${s.width}px) and (device-height: ${s.height}px) and (-webkit-device-pixel-ratio: ${s.dpr}) and (orientation: ${s.orientation})" href="${s.href}" />`,
      ),
    ];
    const block = lines.join(`\n${indent}`);
    writeFileSync(indexPath, html.slice(0, i) + block + `\n${indent}` + html.slice(j));

    await page.close();
    const total = written.reduce((n, rel) => n + readFileSync(path.join(PUBLIC, rel)).length, 0);
    console.log(`写了 ${written.length} 个文件（共 ${(total / 1024).toFixed(1)} KiB），并更新了 src/web/index.html`);
  } finally {
    cdp?.close();
    try {
      agentBrowser('close');
    } catch {
      /* 会话已经没了 */
    }
    rmSync(work, { recursive: true, force: true });
  }
}

await main();
