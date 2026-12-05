/**
 * 批阅页（ReviewPage）加载失败时显示什么（纯函数）：断网、这一版不存在、页面不存在或没有权限、其他错误。
 */
import { errorCode, errorMessage, errorStatus } from '../api';
import { isNetworkError } from '../ui/network';

export type LoadErrorKind = 'offline' | 'version-missing' | 'not-found' | 'error';

export interface LoadErrorView {
  kind: LoadErrorKind;
  title: string;
  sub?: string;
}

/**
 * version 是地址里的 ?v=。断网（请求在网络层失败）时说清楚没联网、联网后会自动重新加载（ReviewPage 用 useReconnect 重试）；
 * 只有连不上或服务端出错时才提示重试，403 之类重试也没用，只显示错误本身。
 */
export function loadErrorView(err: unknown, version: string | null): LoadErrorView {
  if (isNetworkError(err)) {
    return { kind: 'offline', title: '没联网，页面还没加载出来', sub: '联网后会自动重新加载。之前在这台设备上填的批阅草稿不会丢。' };
  }
  if (errorCode(err) === 'version_not_found') {
    return { kind: 'version-missing', title: `这个页面没有第 ${version ?? ''} 版。`, sub: '可能是链接里的版本号写错了，最新版还在。' };
  }
  const status = errorStatus(err);
  if (status === 404) {
    return { kind: 'not-found', title: '页面不存在，或者你没有权限查看。', sub: '检查链接是否完整，或者换成页面所属的账号登录。' };
  }
  return {
    kind: 'error',
    title: errorMessage(err),
    sub: status === null || status >= 500 ? '可能是网络不稳或服务暂时出错，稍后重试一次。' : undefined,
  };
}
