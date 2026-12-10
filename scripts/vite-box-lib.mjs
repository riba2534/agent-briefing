// 盒子内置库的构建插件（只在 vite build 时生效），由 vite.config.ts 引用：
// 把 echarts、mermaid 的单文件发行版（两个包在 devDependencies 里）写进 dist/web/box-lib/，文件名带内容哈希
// （echarts.<哈希>.min.js），另写一份清单 manifest.json（固定名 → 带哈希的文件名）。服务端读清单：盒子模板用带哈希的地址
// （缓存一年、immutable）；给 Agent 的固定地址 /box-lib/echarts.min.js 返回同样的内容（缓存一天），见 server/box/libs.ts。
// 运行时不需要 node_modules，镜像只拷 dist/。不在 assets/ 下，所以不进 Service Worker 的预缓存；内容变了构建号照样变。
//
// 写成 .mjs、引用都带扩展名，原因同 vite-pwa.mjs。类型声明在 vite-box-lib.d.mts。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BOX_LIB_MANIFEST, BOX_LIB_PREFIX, BOX_LIBS } from '../src/shared/box.ts';

const nodeModules = fileURLToPath(new URL('../node_modules/', import.meta.url));

/** 要拷的文件：固定名和 node_modules 里的源文件。 */
export function boxLibFiles(root = nodeModules) {
  return BOX_LIBS.map((lib) => ({ file: lib.file, path: `${root}${lib.pkg}/${lib.from}` }));
}

/** 带内容哈希的文件名：echarts.min.js → echarts.<sha256 前 12 位>.min.js。 */
export function hashedLibName(file, content) {
  const hash = createHash('sha256').update(content).digest('hex').slice(0, 12);
  return file.replace(/\.min\.js$/, `.${hash}.min.js`);
}

export function boxLib() {
  return {
    name: 'agent-briefing:box-lib',
    apply: 'build',
    generateBundle() {
      const dir = BOX_LIB_PREFIX.slice(1);
      const manifest = {};
      for (const f of boxLibFiles()) {
        if (!fs.existsSync(f.path)) this.error(`没有找到 ${f.path}：盒子的内置库要先 npm ci 装好（package.json 的 devDependencies）`);
        const source = fs.readFileSync(f.path);
        manifest[f.file] = hashedLibName(f.file, source);
        this.emitFile({ type: 'asset', fileName: `${dir}${manifest[f.file]}`, source });
      }
      this.emitFile({ type: 'asset', fileName: `${dir}${BOX_LIB_MANIFEST}`, source: `${JSON.stringify(manifest, null, 2)}\n` });
    },
  };
}
