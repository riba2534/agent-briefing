import { EventEmitter } from 'node:events';
import type { Config } from './config';
import type { Db } from './db/db';
import type { SessionRow, UserRow } from './auth/rows';

/** 进程内事件：用户提交 / 修改批阅时通知正在 wait 的 Agent 请求。 */
export class AppEvents {
  private readonly emitter = new EventEmitter();
  constructor() {
    this.emitter.setMaxListeners(0);
  }
  /** 某页面的批阅状态变了（提交、修改批阅、发布新版本）。 */
  emitReviewChanged(pageId: string): void {
    this.emitter.emit(`review:${pageId}`);
  }
  /** 订阅，返回取消订阅的函数。 */
  onReviewChanged(pageId: string, listener: () => void): () => void {
    const name = `review:${pageId}`;
    this.emitter.on(name, listener);
    return () => this.emitter.off(name, listener);
  }
}

export interface AppDeps {
  db: Db;
  config: Config;
  /** 当前时间。测试里可以替换。 */
  now: () => Date;
  events: AppEvents;
  /** 盒子令牌（server/box/token.ts）的 HMAC 密钥：进程启动时随机生成，只在内存里，重启后旧令牌全部失效。 */
  boxKey: Uint8Array;
}

/** Agent API 请求里，Bearer key 对应的身份。 */
export interface ApiKeyContext {
  id: string;
  name: string;
  publicId: string;
  spaceId: string;
}

export type AppVariables = {
  /** 网页接口：sessionMiddleware 设置；未登录为 null。 */
  user: UserRow | null;
  session: SessionRow | null;
  /** Agent API：requireApiKey 设置。 */
  apiKey: ApiKeyContext;
  /** 客户端 IP（考虑 TRUST_PROXY）。 */
  clientIp: string;
};

export type AppEnv = { Variables: AppVariables };

/** 说明文档地址，可带小节锚点，例如 guideUrl(deps, 'auth')。 */
export function guideUrl(deps: Pick<AppDeps, 'config'>, anchor?: string): string {
  const base = `${deps.config.publicUrl}/agent-guide.md`;
  return anchor ? `${base}#${anchor}` : base;
}
