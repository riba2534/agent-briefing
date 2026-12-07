/**
 * 批阅页回到前台、恢复联网时重新取到的详情，和页面手上的比一比，决定怎么更新（纯函数；取数和应用见 ReviewView 的 refreshDetail）。
 *
 * 原则：机主正在写的东西（题目答案、总评、批注编辑框、本机草稿）不能丢、不能被覆盖；数据没变时页面没有可见变化。
 * - Agent 发了新版本（正在看最新版时）：显示冲突横幅（和提交时收到 409 一样），写的东西都留着，「去第 N 版」时照旧带过去。
 * - 同一版、批阅状态没变：详情整体换成新的（不重新挂载），只读的部分跟着变（版本列表、页面状态、批注和 Agent 的回复，
 *   以及以后加进详情的只读字段）；草稿（答案、总评）不动，它只在载入时按详情初始化一次。
 * - 在别处归档、恢复了：同上原地更新，提示一句。归档后页面变成只读，已经打开的批注编辑框不收起（归档的页面照样能存批注）。
 * - 在别处提交、撤回、重新提交了：提示并用新详情重建批阅视图（和写操作收到 review_submitted 时一样，但不显示整页加载）。
 *   这里还有没保存的内容（打开的批注编辑框、还没存到服务端的草稿）时先不重建，只提示，免得把它们清掉。
 */
import type { PageDetailResponse, PageStatusDTO, ReviewDTO } from '../../shared/web-api';
import type { VersionConflict } from './versions';

/** 批阅视图手上的情况（取回详情时的最新值）。 */
export interface RefreshLocal {
  /** 正在看的版本。 */
  version: number;
  /** 载入时正在看的是最新版（只有最新版能批阅）。 */
  isCurrent: boolean;
  /** 已经发现了新版本（冲突横幅在显示）。 */
  conflict: VersionConflict | null;
  review: ReviewDTO | null;
  pageStatus: PageStatusDTO;
  /** 有打开的批注编辑框（选字、整段批注的浮层或底部面板，侧栏里正在改的）。 */
  editing: boolean;
  /** 草稿还有没存到服务端的改动（等防抖、在途、出错重试、被拒）。 */
  draftUnsaved: boolean;
  isReport: boolean;
}

export type RefreshPlan =
  /** Agent 发了新版本：显示冲突横幅。 */
  | { kind: 'newer'; conflict: VersionConflict }
  /**
   * 原地更新：详情换成新的，页面状态、批注跟着换。takeReview：换上新的批阅（两边是同一次提交，带上 Agent 取走的时间）；
   * 为 false 时批阅（草稿）不动。message：要提示的一句话（在别处归档、恢复了）。
   */
  | { kind: 'update'; takeReview: boolean; message: string | null }
  /** 批阅在别处提交、撤回、重新提交了：提示并用新详情重建。 */
  | { kind: 'rebuild'; message: string }
  /** 同上，但这里还有没保存的内容：先不重建，只提示一次（key 相同的不再提示）。 */
  | { kind: 'hold'; message: string; key: string }
  /** 对不上（版本不同、已经在显示冲突）：不处理。 */
  | { kind: 'skip' };

/** 正在看最新版时取最新版（没有 ?version），这样发了新版本能直接看出来；看旧版本时取那一版。 */
export function refreshPath(pageId: string, version: number, isCurrent: boolean): string {
  return `/api/web/pages/${encodeURIComponent(pageId)}${isCurrent ? '' : `?version=${version}`}`;
}

/** 一次提交的标识：没提交为 open，提交了用提交时间区分（撤回后重新提交是另一次）。 */
function submission(review: ReviewDTO | null): string {
  return review?.state === 'submitted' ? `submitted@${review.submittedAt ?? ''}` : 'open';
}

function sameConflict(a: VersionConflict | null, b: VersionConflict): boolean {
  return !!a && a.latest === b.latest && a.latestHasReview === b.latestHasReview && a.latestSubmitted === b.latestSubmitted;
}

export function planRefresh(local: RefreshLocal, fresh: PageDetailResponse): RefreshPlan {
  if (local.isCurrent && fresh.page.currentVersion > local.version) {
    // 取的是最新版的详情，它的批阅就是新版本上的批阅记录（和 detectConflict 一样）
    const latest = fresh.version.version === fresh.page.currentVersion;
    const conflict: VersionConflict = {
      latest: fresh.page.currentVersion,
      latestHasReview: latest && fresh.review !== null,
      latestSubmitted: latest && fresh.review?.state === 'submitted',
    };
    return sameConflict(local.conflict, conflict) ? { kind: 'skip' } : { kind: 'newer', conflict };
  }
  if (fresh.version.version !== local.version || local.conflict) return { kind: 'skip' };

  const report = local.isReport;
  const before = submission(local.review);
  const after = submission(fresh.review);
  const editableBefore = local.isCurrent && before === 'open' && local.pageStatus !== 'archived';
  if (before !== after) {
    let message: string;
    if (before === 'open') message = report ? '这份汇报已经在别处点了「已阅」，页面已刷新' : '这份批阅已经在别处提交，页面已刷新';
    else if (after === 'open') message = report ? '「已阅」在别处撤回了，页面已刷新' : '这份批阅在别处撤回了提交，页面已刷新';
    else message = report ? '这份汇报在别处重新点过「已阅」，页面已刷新' : '这份批阅在别处重新提交过，页面已刷新';
    if (editableBefore && (local.editing || local.draftUnsaved)) {
      return {
        kind: 'hold',
        key: `${after}|${fresh.page.status}`,
        message: report
          ? '这份汇报已经在别处点了「已阅」。这里还有没保存的内容，页面先不刷新，需要的话先复制下来'
          : '这份批阅已经在别处提交。这里还有没保存的内容，页面先不刷新，需要的话先复制下来',
      };
    }
    return { kind: 'rebuild', message };
  }

  const takeReview = after !== 'open';
  const wasArchived = local.pageStatus === 'archived';
  const nowArchived = fresh.page.status === 'archived';
  // 只在能不能批阅跟着变的时候提示（已提交的页面归档、恢复，只是状态标签变一下）
  if (local.isCurrent && after === 'open' && wasArchived !== nowArchived) {
    const message = nowArchived
      ? report
        ? '这个页面已经在别处归档，恢复后才能点「已阅」；写的批注和总评都还在'
        : '这个页面已经在别处归档，恢复后才能提交；填的内容都还在'
      : report
        ? '这个页面已经在别处恢复，可以接着看'
        : '这个页面已经在别处恢复，可以接着批阅';
    return { kind: 'update', takeReview, message };
  }
  return { kind: 'update', takeReview, message: null };
}
