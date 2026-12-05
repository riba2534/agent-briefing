/**
 * 批阅时断网的说法（纯函数）。草稿每次修改都先写进本机，再发到服务端；断网时发不出去就退避重试，联网后立刻重发。
 * 批注和提交只在服务端保存，断网时不丢已经填的内容，但要说清楚还没保存、联网后再点一次。
 */
import type { DraftSaveStatus } from './draft-sync';

/** 离线时点提交。 */
export const OFFLINE_SUBMIT_MESSAGE = '没联网，暂时提交不了。填好的内容都在本机，联网后再提交';

/** 离线时保存批注失败：编辑框和文字都留着。 */
export const OFFLINE_ANNOTATION_MESSAGE = '没联网，批注还没保存。内容还在框里，联网后再点保存';

/** 离线时其他写操作（删除批注、撤回提交等）失败。 */
export const OFFLINE_ACTION_MESSAGE = '没联网，这次操作没有成功，联网后再试';

export type DraftSyncNote =
  /** 离线，改动只在本机：单独一行说清楚。 */
  | { kind: 'offline'; text: string }
  /** 在线但没存上（服务器出错、限速），会自动重试：进度旁边一个短标记。 */
  | { kind: 'unsynced'; text: string; title: string };

/** 提交栏里草稿同步状态的说明；不需要说的时候为 null。 */
export function draftSyncNote(status: DraftSaveStatus, online: boolean): DraftSyncNote | null {
  const unsaved = status === 'pending' || status === 'saving' || status === 'error';
  if (!online) return unsaved ? { kind: 'offline', text: '离线，已存在本机，联网后自动同步' } : null;
  if (status === 'error') return { kind: 'unsynced', text: '未同步', title: '草稿暂时没能存到服务器，已保存在这台设备上，会自动重试' };
  return null;
}
