import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 开发时前端跑在 5173，接口转发到 `npm run dev:server` 起的后端（默认 8787）。
const backend = process.env.DEV_BACKEND ?? 'http://127.0.0.1:8787';

export default defineConfig({
  root: 'src/web',
  plugins: [react()],
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    // 不内联任何资源，配合 CSP（script-src 'self'、img-src 'self' data:）
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': backend,
      '/agent-guide.md': backend,
      '/llms.txt': backend,
      '/openapi.json': backend,
      '/healthz': backend,
    },
  },
});
