// PWA 构建插件（只在 vite build 时生效），由 vite.config.ts 引用。打包写盘之后：
// 1. 按全部产物和 public 下的文件算构建号；
// 2. 把构建号写进 dist/web/index.html 的 <head>（<meta name="ab-build">），页面和 Service Worker 靠它判断是不是同一次构建；
// 3. 用 esbuild 把 src/web/sw/sw.ts 打成 dist/web/sw.js，注入构建号和预缓存清单。
//
// 环境变量 PWA=off 时什么都不做（应急）：没有 sw.js 的构建部署上去，服务端会发「自毁」脚本，所有设备注销 Service Worker。
//
// 写成 .mjs、引用都带扩展名：Vite 加载配置时会检查依赖链，没有扩展名的 TS 引用在它以后默认的原生加载方式下跑不了。
// 类型声明在 vite-pwa.d.mts，纯函数的测试在 src/web/sw/build.test.ts。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { build as esbuild } from 'esbuild';
import { BUILD_META_NAME } from '../src/shared/pwa.ts';

const sha256 = (content) => createHash('sha256').update(content).digest('hex');

/**
 * 构建号：每个文件的「路径 + 内容哈希」排序后再取 sha256 的前 16 位。
 * 内容不变构建号就不变（sw.js 也就不变，浏览器不会装一个一样的新版本）；任何一个产物或 public 文件变了，构建号就变。
 * source map 不影响页面运行，不算在内。
 */
export function computeBuildId(files) {
  const lines = files
    .filter((f) => !f.name.endsWith('.map'))
    .map((f) => `${f.name}\0${sha256(f.content)}`)
    .sort();
  return sha256(lines.join('\n')).slice(0, 16);
}

/**
 * 预缓存清单：入口 /、assets/ 下的全部产物、/favicon.svg（有的话）。
 * Manifest、图标、截图、启动图不预缓存：它们只在安装到主屏幕时用，由浏览器自己取。
 */
export function precacheList(outputNames, publicNames) {
  const assets = outputNames.filter((n) => n.startsWith('assets/') && !n.endsWith('.map')).map((n) => `/${n}`);
  const list = ['/', ...[...new Set(assets)].sort()];
  if (publicNames.includes('favicon.svg')) list.push('/favicon.svg');
  return list;
}

/** 往入口 HTML 的 <head> 里写构建号。找不到 </head> 时报错：不能悄悄产出一个带 sw.js、页面却没有构建号的构建。 */
export function injectBuildMeta(html, build) {
  if (!html.includes('</head>')) throw new Error('index.html 里没有 </head>，写不进构建号');
  return html.replace('</head>', `  <meta name="${BUILD_META_NAME}" content="${build}">\n  </head>`);
}

function listFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return listFiles(full, base);
    return e.isFile() ? [{ name: path.relative(base, full).split(path.sep).join('/'), content: fs.readFileSync(full) }] : [];
  });
}

export function pwaBuild() {
  let config;
  return {
    name: 'agent-briefing:pwa',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    async writeBundle(output, bundle) {
      if (process.env.PWA === 'off') {
        config.logger.warn('PWA=off：不生成 sw.js、不写构建号，部署后所有设备会注销 Service Worker');
        return;
      }
      const outDir = output.dir ?? path.resolve(config.root, config.build.outDir);
      const outputs = Object.values(bundle).map((f) => ({ name: f.fileName, content: f.type === 'chunk' ? f.code : f.source }));
      const publicFiles = config.publicDir ? listFiles(config.publicDir) : [];
      const build = computeBuildId([...outputs, ...publicFiles.map((f) => ({ ...f, name: `public/${f.name}` }))]);

      const indexPath = path.join(outDir, 'index.html');
      fs.writeFileSync(indexPath, injectBuildMeta(fs.readFileSync(indexPath, 'utf8'), build));

      const precache = precacheList(
        outputs.map((f) => f.name),
        publicFiles.map((f) => f.name),
      );
      const result = await esbuild({
        entryPoints: [path.join(config.root, 'sw/sw.ts')],
        bundle: true,
        write: false,
        format: 'iife',
        target: 'es2022',
        minify: true,
        legalComments: 'none',
        define: { __AB_BUILD__: JSON.stringify(build), __AB_PRECACHE__: JSON.stringify(precache) },
        logLevel: 'silent',
      });
      fs.writeFileSync(path.join(outDir, 'sw.js'), result.outputFiles[0].contents);
      config.logger.info(`PWA：构建号 ${build}，sw.js 预缓存 ${precache.length} 个文件`);
    },
  };
}
