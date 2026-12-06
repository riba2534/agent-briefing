#!/usr/bin/env node
/**
 * 浏览器检查用的临时服务：用生产构建（默认 dist/，E2E_BUILD 可以指到别的构建目录）在 127.0.0.1 上起一个服务，
 * 数据放在新建的临时目录里，退出时删掉。由 playwright.config.ts 的 webServer 启动，不需要手动跑。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const build = path.resolve(process.env.E2E_BUILD ?? 'dist');
const port = process.env.E2E_PORT ?? '18930';
const entry = path.join(build, 'server/main.js');
if (!fs.existsSync(entry)) {
  console.error(`没有找到 ${entry}：先 npm run build，或者用 E2E_BUILD 指定构建目录`);
  process.exit(1);
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-e2e-'));
const server = spawn(process.execPath, [entry], {
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: port,
    DATA_DIR: dataDir,
    PUBLIC_URL: `http://127.0.0.1:${port}`,
    COOKIE_SECURE: 'false',
    // 测试里注册新账号时换 X-Forwarded-For，绕开「每个 IP 每小时注册 10 次」的限速（见 e2e/support/api.ts 的 registerUser）
    TRUST_PROXY: 'true',
    ADMIN_USERNAME: process.env.E2E_ADMIN_USERNAME,
    ADMIN_PASSWORD: process.env.E2E_ADMIN_PASSWORD,
    APP_COMMIT: process.env.E2E_COMMIT,
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  server.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(code);
}
server.on('exit', (code) => stop(code ?? 1));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => stop(0));
