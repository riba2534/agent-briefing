/**
 * 活页阅读视图的刷新（回到前台、归档恢复移动之后重新取详情）的竞态保护，和批阅视图（ReviewView 的 aliveRef、refreshSeqRef）同一个规则：
 * 视图卸载后（切到别的版本、别的页面）回来的响应丢掉；几次刷新同时在途时只认最后发出的那次。
 * ReviewPage 收到刷新结果时再核对一次页面 id 和版本还是不是地址栏上的（detailMatchesRoute）。
 */
import type { PageDetailResponse } from '../../shared/web-api';

/** 只认最新一次请求、卸载后一律丢弃。attach / detach 跟着组件挂载、卸载（开发模式下 effect 会跑两遍，所以能重新 attach）。 */
export class LatestOnly {
  private seq = 0;
  private alive = true;

  attach(): void {
    this.alive = true;
  }

  detach(): void {
    this.alive = false;
  }

  /** 发出一次请求，返回它的序号。 */
  begin(): number {
    return ++this.seq;
  }

  /** 序号为 token 的请求回来时还该不该用：组件还在，并且之后没有发出更新的请求。 */
  isLatest(token: number): boolean {
    return this.alive && token === this.seq;
  }
}

/** 发一次请求，回来时仍是最新的一次、组件也还在，才交给 apply。 */
export async function loadLatest<T>(guard: LatestOnly, load: () => Promise<T>, apply: (value: T) => void): Promise<void> {
  const token = guard.begin();
  const value = await load();
  if (guard.isLatest(token)) apply(value);
}

/**
 * 取回的详情是不是地址栏上的那一页、那一版：页面 id 相同；地址带 ?v= 时版本号相同，不带时是最新版。
 * 不是就丢掉（请求在途时机主已经换了版本、跳到了别的页面）。
 */
export function detailMatchesRoute(detail: Pick<PageDetailResponse, 'page' | 'version'>, route: { pageId: string; v: string | null }): boolean {
  if (detail.page.id !== route.pageId) return false;
  return route.v === null ? detail.version.isCurrent : String(detail.version.version) === route.v;
}
