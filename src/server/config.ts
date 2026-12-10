import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Config {
  /** 监听地址。容器里用 0.0.0.0，本机开发默认 127.0.0.1。 */
  host: string;
  port: number;
  /** 对外访问地址，不带结尾斜杠，例如 https://briefing.example.com。用于拼页面链接和说明文档。 */
  publicUrl: string;
  /** SQLite 等数据文件所在目录。 */
  dataDir: string;
  /** 数据库文件路径；测试里可以是 ':memory:'。 */
  dbPath: string;
  /** 会话 cookie 是否带 Secure。默认跟随 publicUrl 是否为 https。 */
  cookieSecure: boolean;
  /** 是否信任 X-Forwarded-For 的最右一段作为客户端 IP（只在前面有自己的反向代理时打开）。 */
  trustProxy: boolean;
  /** 当前运行的版本（构建时注入的提交号），/healthz 返回它。 */
  commit: string;
  /** 首次启动、库里没有用户时用它创建管理员。 */
  adminUsername: string | null;
  adminPassword: string | null;
  /** 前端构建产物目录。 */
  webDistDir: string;
  /**
   * 盒子（```html-box、```mermaid、```echarts）用的独立源，例如 https://box.example.net，不带路径和结尾斜杠。
   * 设了以后页面从这个源加载盒子和 /box-lib/；不设（null）时和本站同源，靠 iframe 的 sandbox 和响应头隔离，见 server/box/。
   */
  boxOrigin: string | null;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`PORT 不合法：${env.PORT}`);
  }
  const host = env.HOST ?? '127.0.0.1';
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
  try {
    new URL(publicUrl);
  } catch {
    throw new Error(`PUBLIC_URL 不是合法的 URL：${publicUrl}`);
  }
  const dataDir = path.resolve(env.DATA_DIR ?? './data');
  const boxOrigin = parseBoxOrigin(env.BOX_ORIGIN, publicUrl);
  return {
    host,
    port,
    publicUrl,
    dataDir,
    dbPath: env.DB_PATH ?? path.join(dataDir, 'agent-briefing.db'),
    cookieSecure: bool(env.COOKIE_SECURE, publicUrl.startsWith('https://')),
    trustProxy: bool(env.TRUST_PROXY, false),
    commit: env.APP_COMMIT || 'dev',
    adminUsername: env.ADMIN_USERNAME?.trim() || null,
    adminPassword: env.ADMIN_PASSWORD || null,
    webDistDir: env.WEB_DIST_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web'),
    boxOrigin,
  };
}

/** BOX_ORIGIN：只能是 http(s) 的源（协议 + 主机 + 端口），不能带路径、查询和用户名密码，也不能和本站同源。没设返回 null。 */
function parseBoxOrigin(value: string | undefined, publicUrl: string): string | null {
  const raw = value?.trim().replace(/\/+$/, '');
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`BOX_ORIGIN 不是合法的 URL：${raw}`);
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`BOX_ORIGIN 只写协议和域名（可以带端口），例如 https://box.example.net：${raw}`);
  }
  if (url.origin === new URL(publicUrl).origin) {
    throw new Error('BOX_ORIGIN 和 PUBLIC_URL 是同一个源：不需要独立域名时不要设 BOX_ORIGIN');
  }
  return url.origin;
}

/** 测试用的配置。 */
export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    host: '127.0.0.1',
    port: 0,
    publicUrl: 'https://briefing.example.com',
    dataDir: '/tmp/agent-briefing-test',
    dbPath: ':memory:',
    cookieSecure: true,
    trustProxy: false,
    commit: 'test',
    adminUsername: null,
    adminPassword: null,
    webDistDir: '/nonexistent',
    boxOrigin: null,
    ...overrides,
  };
}
