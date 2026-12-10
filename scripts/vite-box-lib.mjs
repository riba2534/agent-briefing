// 盒子内置库的构建插件（只在 vite build 时生效），由 vite.config.ts 引用：
// 把 echarts、mermaid 的单文件发行版（两个包在 devDependencies 里）作为产物写进 dist/web/box-lib/，
// 盒子里用 <script src="/box-lib/echarts.min.js"></script> 加载。运行时不需要 node_modules，镜像只拷 dist/。
// 文件名不带哈希、不在 assets/ 下，所以不进 Service Worker 的预缓存（precacheList 只收 assets/）；内容变了构建号照样变。
//
// 写成 .mjs、引用都带扩展名，原因同 vite-pwa.mjs。类型声明在 vite-box-lib.d.mts。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BOX_LIB_PREFIX, BOX_LIBS } from '../src/shared/box.ts';

const nodeModules = fileURLToPath(new URL('../node_modules/', import.meta.url));

/** 要写进 dist/web 的文件：{ fileName: 'box-lib/echarts.min.js', path: <node_modules 里的源文件> }。 */
export function boxLibFiles(root = nodeModules) {
  return BOX_LIBS.map((lib) => ({ fileName: `${BOX_LIB_PREFIX.slice(1)}${lib.file}`, path: `${root}${lib.pkg}/${lib.from}` }));
}

export function boxLib() {
  return {
    name: 'agent-briefing:box-lib',
    apply: 'build',
    generateBundle() {
      for (const f of boxLibFiles()) {
        if (!fs.existsSync(f.path)) this.error(`没有找到 ${f.path}：盒子的内置库要先 npm ci 装好（package.json 的 devDependencies）`);
        this.emitFile({ type: 'asset', fileName: f.fileName, source: fs.readFileSync(f.path) });
      }
    },
  };
}
