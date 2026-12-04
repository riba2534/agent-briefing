/** 目录路径规范（方案 §1.2）：每段 1–64 字符，去首尾空格，合并连续的 /，禁止 . 和 ..、控制字符，最多 8 层。 */
export const FOLDER_MAX_DEPTH = 8;
export const FOLDER_SEGMENT_MAX = 64;

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export type FolderPathResult =
  | { ok: true; path: string; segments: string[] }
  | { ok: false; message: string; hint: string };

/** 校验单个目录名（界面上新建、重命名时用）。返回错误信息或 null。 */
export function checkFolderName(name: string): string | null {
  const n = name.trim();
  if (n.length === 0) return '目录名不能为空';
  if (n.length > FOLDER_SEGMENT_MAX) return `目录名最多 ${FOLDER_SEGMENT_MAX} 个字符`;
  if (n.includes('/')) return '目录名不能包含 /';
  if (n === '.' || n === '..') return '目录名不能是 . 或 ..';
  if (CONTROL_RE.test(n)) return '目录名不能包含控制字符';
  return null;
}

/** 规范化路径。根目录返回 { path: '/', segments: [] }。 */
export function normalizeFolderPath(input: string): FolderPathResult {
  const hint = '路径写成 /一级/二级 的形式，每段 1–64 字符，最多 8 层，例如 path: /基础设施/备份';
  if (typeof input !== 'string') return { ok: false, message: 'path 必须是字符串', hint };
  const segments = input
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const s of segments) {
    const err = checkFolderName(s);
    if (err) return { ok: false, message: `路径「${input}」不合法：${err}`, hint };
  }
  if (segments.length > FOLDER_MAX_DEPTH) {
    return { ok: false, message: `路径最多 ${FOLDER_MAX_DEPTH} 层`, hint };
  }
  return { ok: true, path: segments.length ? `/${segments.join('/')}` : '/', segments };
}
