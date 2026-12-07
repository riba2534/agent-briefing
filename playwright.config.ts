/**
 * 浏览器检查（e2e/）：生产构建 + 临时数据目录，三种引擎 × 机主实际用的 7 个尺寸。用法见 README「开发与测试」。
 *
 *   npm run e2e:docker                           # macOS 本机：在 Docker 容器里构建并跑 Chromium、Firefox（scripts/e2e-docker.sh）
 *   npm run e2e                                  # Linux 和 CI：构建后跑全部
 *   npx playwright test --project='chromium-*'   # 只跑一种引擎（已经构建过）
 *   E2E_BUILD=/path/to/dist npx playwright test  # 拿别的构建跑（例如旧提交）
 */
import net from 'node:net';
import { defineConfig, type Project } from '@playwright/test';
import type { Options } from './e2e/support/test';

// macOS 本机直接起浏览器跑检查，两次把系统的窗口服务（WindowServer）搞崩、整个登录会话被登出。
// 本机只在容器里跑（npm run e2e:docker）；CI（GitHub 的 macOS 机器跑 WebKit）不受影响
if (process.platform === 'darwin' && !process.env.CI && process.env.E2E_ALLOW_MACOS !== '1') {
  throw new Error(
    '不要在 macOS 本机直接跑浏览器检查：会把系统的窗口服务搞崩。用 npm run e2e:docker 在容器里跑（参数和 playwright test 一样），' +
      'WebKit 看 GitHub CI 的 macOS 任务。确实要在本机跑时设 E2E_ALLOW_MACOS=1。',
  );
}

/** 找一个空闲端口：同一台机器上可能有别的会话也在跑检查。 */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

// 配置文件在主进程和每个 worker 里都会执行一次；端口和账号只在主进程定下来，worker 从环境变量继承
process.env.E2E_PORT ??= String(await freePort());
process.env.E2E_BASE_URL = `http://127.0.0.1:${process.env.E2E_PORT}`;
process.env.E2E_ADMIN_USERNAME ??= 'e2e';
process.env.E2E_ADMIN_PASSWORD ??= 'e2e-local-only';
process.env.E2E_COMMIT ??= 'e2e';

const SIZES: { name: string; width: number; height: number; dpr: number; touch: boolean }[] = [
  { name: 'phone', width: 390, height: 844, dpr: 3, touch: true },
  { name: 'ipad-mini', width: 744, height: 1133, dpr: 2, touch: true },
  { name: 'tablet-portrait', width: 820, height: 1180, dpr: 2, touch: true },
  { name: 'ipad-pro', width: 1024, height: 1366, dpr: 2, touch: true },
  { name: 'tablet-landscape', width: 1180, height: 820, dpr: 2, touch: true },
  { name: 'desktop', width: 1440, height: 900, dpr: 2, touch: false },
  // 机主的电脑窗口
  { name: 'wide', width: 2050, height: 1100, dpr: 2, touch: false },
];
const ENGINES = ['chromium', 'webkit', 'firefox'] as const;

const projects: Project<Options>[] = ENGINES.flatMap((engine) =>
  SIZES.map((s) => ({
    name: `${engine}-${s.name}`,
    use: {
      browserName: engine,
      viewport: { width: s.width, height: s.height },
      deviceScaleFactor: s.dpr,
      hasTouch: s.touch,
      // Firefox 不支持 isMobile（手机的布局视口和缩放），只开触摸
      isMobile: s.touch && engine !== 'firefox',
      touch: s.touch,
      size: s.name,
    },
  })),
);

export default defineConfig<Options>({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // 不自动重试：不稳的检查要修，不能靠重试盖住
  retries: 0,
  // CI 上每个 CPU 核一个 worker（Linux 4 核、macOS 3 核）；本机默认用一半的核
  workers: process.env.CI ? '100%' : undefined,
  timeout: 90_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: process.env.E2E_BASE_URL,
    reducedMotion: 'no-preference',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node e2e/serve.mjs',
    url: `${process.env.E2E_BASE_URL}/healthz`,
    reuseExistingServer: false,
    timeout: 30_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
  projects,
});
