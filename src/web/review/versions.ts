/**
 * 页头的版本下拉、Agent 发了新版本（版本冲突）时的说明文字。
 */
import type { PageDetailResponse, PageVersionInfoDTO } from '../../shared/web-api';
import { formatRelative } from '../ui/format';

/** 批阅中途发现 Agent 发了新版本：latest 是最新版本号（取不到时为 null），以及新版本上已有的批阅记录。 */
export interface VersionConflict {
  latest: number | null;
  /** 新版本上已经有批阅记录（草稿或已提交）。 */
  latestHasReview: boolean;
  /** 新版本的批阅已经提交了。 */
  latestSubmitted: boolean;
}

/** 从最新版的详情（不带 ?version 取的）看出的冲突：最新版本号，以及新版本上的批阅记录。写操作收到 409 和回到前台刷新共用。 */
export function conflictFromDetail(latest: PageDetailResponse): VersionConflict {
  const isLatest = latest.version.version === latest.page.currentVersion;
  return {
    latest: latest.page.currentVersion,
    latestHasReview: isLatest && latest.review !== null,
    latestSubmitted: isLatest && latest.review?.state === 'submitted',
  };
}

/** 批阅在别处提交了（写操作被拒、回到前台刷新时发现）的提示。 */
export function submittedElsewhereMessage(report: boolean): string {
  return report ? '这份汇报已经在别处点了「已阅」，页面已刷新' : '这份批阅已经在别处提交，页面已刷新';
}

/** 批阅在别处提交了、这里还有没保存的内容（先不刷新）时的提示。 */
export function heldMessage(report: boolean): string {
  return report
    ? '这份汇报已经在别处点了「已阅」。这里还有没保存的内容，页面先不刷新，需要的话先复制下来'
    : '这份批阅已经在别处提交。这里还有没保存的内容，页面先不刷新，需要的话先复制下来';
}

export interface VersionOption {
  value: number;
  label: string;
}

/**
 * 版本下拉的选项，新的在前。「（最新）」只挂在最新版上：载入后发现了新版本（conflict）时挂在 conflict.latest 上，
 * 新版本不在载入时的版本列表里就补一项；取不到最新版本号时谁也不挂。
 */
export function versionOptions(versions: PageVersionInfoDTO[], currentVersion: number, conflict: Pick<VersionConflict, 'latest'> | null): VersionOption[] {
  const latest = conflict ? conflict.latest : currentVersion;
  const list = [...versions]
    .sort((a, b) => b.version - a.version)
    .map((v) => ({ value: v.version, label: v.version === latest ? `v${v.version}（最新）` : `v${v.version} · ${formatRelative(v.createdAt)}` }));
  if (latest !== null && !versions.some((v) => v.version === latest)) list.unshift({ value: latest, label: `v${latest}（最新）` });
  return list;
}

/** 冲突横幅的第二行：这一版填的答案、总评和写的批注各自去哪。hasAnnotations：这一版有批注（含带进来的）。 */
export function conflictNote(conflict: VersionConflict, hasAnnotations: boolean): string {
  if (conflict.latestSubmitted) {
    return hasAnnotations
      ? '新版本的批阅已经提交了。你在这一版写的批注还没发给 Agent，Agent 发布下一版时会带过去，提交那一版时一起发出。'
      : '新版本的批阅已经提交了。';
  }
  const annos = hasAnnotations ? '你在这一版写的批注也会带到新版本，提交时一起发给 Agent。' : '';
  if (conflict.latestHasReview) return `新版本上已经有批阅草稿，去新版本继续即可。${annos}`;
  return hasAnnotations ? `你在这一版填的答案和总评会带到新版本（按题目预填）；${annos}` : '你在这一版填的答案和总评会带到新版本（按题目预填）。';
}

/** 发现新版本之后，还开着的批注编辑框点了保存：这一版存不进去了，文字留在框里。 */
export function conflictAnnotationMessage(conflict: Pick<VersionConflict, 'latest'>): string {
  return `Agent 已经发布了${conflict.latest ? `第 ${conflict.latest} 版` : '新版本'}，批注存不进这一版了。文字还在框里，可以复制下来到新版本重新写`;
}
