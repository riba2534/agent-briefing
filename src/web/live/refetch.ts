/**
 * 活页阅读视图的刷新（回到前台、归档恢复移动之后重新取详情）的竞态保护：
 * 视图卸载后（切到别的版本、别的页面）回来的响应丢掉；几次刷新同时在途时，按「已经用上的是第几次」判断：
 * 比已经用上的那次更早发出的丢掉（先发后到），其余成功回来的照常用上（先发先到的先用，后发的成功回来再覆盖）。
 * 后发的那次失败了，先发、已经用上的结果留着（归档后的那次刷新不会被紧跟着失败的前台刷新吞掉）。
 * 请求地址按地址栏实际要看的版本拼（liveDetailPath），ReviewPage 收到结果时再核对一次页面 id 和版本（detailMatchesRoute）。
 */
import type { PageDetailResponse } from '../../shared/web-api';

/** 丢掉过期的响应。attach / detach 跟着组件挂载、卸载（开发模式下 effect 会跑两遍，所以能重新 attach）。 */
export class LatestOnly {
  private sent = 0;
  private applied = 0;
  private alive = true;

  attach(): void {
    this.alive = true;
  }

  detach(): void {
    this.alive = false;
  }

  /** 发出一次请求，返回它的序号。 */
  begin(): number {
    return ++this.sent;
  }

  /** 序号为 token 的请求成功回来了：组件还在、没有更晚发出的请求已经用上，就记下它并返回 true。 */
  accept(token: number): boolean {
    if (!this.alive || token < this.applied) return false;
    this.applied = token;
    return true;
  }
}

/** 发一次请求，成功回来、而且没有过期（见 LatestOnly.accept）才交给 apply。失败照常抛出，不影响已经用上的结果。 */
export async function loadLatest<T>(guard: LatestOnly, load: () => Promise<T>, apply: (value: T) => void): Promise<void> {
  const token = guard.begin();
  const value = await load();
  if (guard.accept(token)) apply(value);
}

/**
 * 取活页详情的地址：按地址栏实际要看的版本（?v=，没有为 null），和 ReviewPage 打开页面时一样。
 * 不按组件当时的「是不是最新版」拼：用 ?v=2 打开时第 2 版恰好是最新的，之后 Agent 发了第 3 版，刷新取的仍是第 2 版，和地址栏对得上。
 */
export function liveDetailPath(pageId: string, v: string | null): string {
  return `/api/web/pages/${encodeURIComponent(pageId)}${v ? `?version=${encodeURIComponent(v)}` : ''}`;
}

/**
 * 取回的详情是不是地址栏上的那一页、那一版：页面 id 相同；地址带 ?v= 时版本号相同，不带时是最新版。
 * 不是就丢掉（请求在途时机主已经换了版本、跳到了别的页面）。
 */
export function detailMatchesRoute(detail: Pick<PageDetailResponse, 'page' | 'version'>, route: { pageId: string; v: string | null }): boolean {
  if (detail.page.id !== route.pageId) return false;
  return route.v === null ? detail.version.isCurrent : String(detail.version.version) === route.v;
}
