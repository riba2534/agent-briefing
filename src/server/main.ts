import { serve } from '@hono/node-server';
import { loadConfig } from './config';
import { openDb } from './db/db';
import { createApp, createDeps } from './app';
import { ensureAdmin } from './auth/users';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = openDb(config.dbPath);
  const deps = createDeps({ db, config });
  await ensureAdmin(deps);
  const app = createApp(deps);
  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
    console.log(`Agent Briefing ${config.commit} 已启动：http://${info.address}:${info.port}（对外地址 ${config.publicUrl}）`);
  });
  // wait 长轮询最多 50 秒，留足余量
  const s = server as unknown as { requestTimeout?: number; headersTimeout?: number; keepAliveTimeout?: number };
  s.requestTimeout = 120_000;
  const shutdown = (signal: string) => {
    console.log(`收到 ${signal}，正在关闭`);
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
