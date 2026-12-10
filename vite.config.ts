import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { pwaBuild } from './scripts/vite-pwa.mjs';
import { boxLib } from './scripts/vite-box-lib.mjs';

// 开发时前端跑在 5173，接口转发到 `npm run dev:server` 起的后端（默认 8787）。
const backend = process.env.DEV_BACKEND ?? 'http://127.0.0.1:8787';

export default defineConfig({
  root: 'src/web',
  // pwaBuild：构建号、sw.js（PWA=off 时不生成），见 scripts/vite-pwa.mjs；boxLib：盒子的内置库，见 scripts/vite-box-lib.mjs
  plugins: [react(), boxLib(), pwaBuild()],
  resolve: {
    alias: [
      // micromark 在浏览器条件下会用 innerHTML 解码命名字符实体（&amp; 等），这在 Trusted Types 下会抛错；
      // 统一改用查表实现，前端和服务端解析结果也因此一致。
      {
        find: /^decode-named-character-reference$/,
        replacement: fileURLToPath(new URL('./node_modules/decode-named-character-reference/index.js', import.meta.url)),
      },
    ],
  },
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    // 不内联任何资源，配合 CSP（script-src 'self'、img-src 'self' data:）
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    proxy: {
      // 用正则只匹配 /api/ 开头的接口，不然源码文件 /api.ts 也会被转给后端，开发时页面空白
      '^/api/': backend,
      '/agent-guide.md': backend,
      '/llms.txt': backend,
      '/openapi.json': backend,
      '/healthz': backend,
      // 盒子的内置库在 dist/web/box-lib/（先 npm run build:web），由后端提供
      '/box-lib/': backend,
    },
  },
});
