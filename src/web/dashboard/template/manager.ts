/** 管理自定义视图用到的纯函数：接口地址、检查结果怎么说、换版本成没成、有没有没保存的内容。 */
import type { ApiErrorItem } from '../../../shared/api-error';
import type {
  CreateDashboardTemplateRequest,
  CreateDashboardTemplateResponse,
  DashboardTemplateDTO,
  PublishDashboardTemplateRequest,
} from '../../../shared/dashboard/web';
import { ApiRequestError, errorCode, errorMessage, errorStatus } from '../../api';

/** 备注最多几个字，和服务端一致。 */
export const NOTE_MAX = 200;

export function dashboardApi(spaceId: string, slug: string): string {
  return `/api/web/spaces/${encodeURIComponent(spaceId)}/dashboards/${encodeURIComponent(slug)}`;
}

/** 正在写的一版。 */
export type Draft = Required<CreateDashboardTemplateRequest>;

/** 三段源码和备注有没有和开始时不一样。 */
export function isDirty(draft: Draft, base: Draft): boolean {
  return (['html', 'css', 'js', 'note'] as const).some((k) => draft[k] !== base[k]);
}

export function sizeText(bytes: number): string {
  return bytes < 1024 ? `${bytes} 字节` : `${(bytes / 1024).toFixed(1)} KB`;
}

export function authorText(by: DashboardTemplateDTO['createdBy']): string {
  return by.kind === 'user' ? '你在网页上建的' : `${by.name} 建的`;
}

const FIELD_LABEL: Record<string, string> = { html: 'HTML', css: 'CSS', js: 'JS', note: '备注' };

/** 一条警告或错误：where 是哪一段（HTML、CSS、JS、备注），说不清是哪段为 null。 */
export interface CheckLine {
  field: string | null;
  where: string | null;
  text: string;
}

export interface CheckResult {
  /** errors：不改存不了；warnings：能存，但有的写法在沙箱里不起作用；clean：没有问题；failed：没连上或服务器出错，不是内容的问题。 */
  kind: 'clean' | 'warnings' | 'errors' | 'failed';
  lines: CheckLine[];
}

function line(i: Pick<ApiErrorItem, 'message' | 'field' | 'hint'>): CheckLine {
  const field = i.field !== undefined && Object.hasOwn(FIELD_LABEL, i.field) ? i.field : null;
  return { field, where: field && FIELD_LABEL[field]!, text: i.hint ? `${i.message}。${i.hint}` : i.message };
}

/** 检查或保存成功：把警告列出来。 */
export function checkPassed(r: Pick<CreateDashboardTemplateResponse, 'warnings'>): CheckResult {
  return { kind: r.warnings.length > 0 ? 'warnings' : 'clean', lines: r.warnings.map(line) };
}

/** 检查或保存失败：内容有问题时服务端一次给出全部错误，全部列出来；别的失败只有一句话。 */
export function checkFailed(err: unknown): CheckResult {
  const status = errorStatus(err);
  if (err instanceof ApiRequestError && (status === 400 || status === 413)) {
    return { kind: 'errors', lines: (err.body?.errors ?? [{ message: err.message }]).map(line) };
  }
  return { kind: 'failed', lines: [{ field: null, where: null, text: errorMessage(err) }] };
}

/** 保存后的一句话。known 是保存前已有的版本号：内容和最新一版一样时服务端不另存，返回的就是那一版。 */
export function savedText(version: number, known: readonly number[]): string {
  return known.includes(version) ? `内容和第 ${version} 版一样，没有另存一版。` : `已存为第 ${version} 版，还没有启用。`;
}

/**
 * 换在用的版本（version 为 null 是回到默认视图）。expected 是列表上写着在用的那一版：别处刚换过时服务端返回 409，
 * 这时不重试，刷新列表让人看清楚再选。refresh 要把列表和页面都重新取一遍。
 */
export async function switchVersion(
  io: { put: (body: PublishDashboardTemplateRequest) => Promise<unknown>; refresh: () => void },
  version: number | null,
  expected: number | null,
): Promise<{ done: boolean; text: string }> {
  try {
    await io.put({ version, expected });
  } catch (err) {
    if (errorStatus(err) === 409 && errorCode(err) === 'template_conflict') {
      io.refresh();
      return { done: false, text: '别处刚换过在用的版本，这次没有换。列表已经刷新，看一下再选。' };
    }
    if (errorCode(err) === 'template_not_found') io.refresh();
    return { done: false, text: errorMessage(err) };
  }
  io.refresh();
  return { done: true, text: version === null ? '已回到默认视图' : `已换成第 ${version} 版` };
}
