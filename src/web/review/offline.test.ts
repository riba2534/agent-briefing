import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '../api';
import { loadErrorView } from './load-error';
import { draftSyncNote } from './offline';

const apiError = (status: number, code: string, message: string) => {
  const item = { code, message };
  return new ApiRequestError(status, { error: item, errors: [item] }, message);
};

describe('draftSyncNote：提交栏里草稿的同步状态', () => {
  it('离线且有没存上的改动：单独一行说清楚在本机、联网后自动同步', () => {
    for (const status of ['pending', 'saving', 'error'] as const) {
      expect(draftSyncNote(status, false)).toEqual({ kind: 'offline', text: '离线，已存在本机，联网后自动同步' });
    }
  });

  it('离线但没有改动、或已经存好：不说', () => {
    expect(draftSyncNote('idle', false)).toBeNull();
    expect(draftSyncNote('saved', false)).toBeNull();
  });

  it('服务端明确拒绝（不会自动重试）：在线、离线都单独一行说清楚，不说「自动重试」「联网后自动同步」', () => {
    for (const online of [true, false]) {
      const note = draftSyncNote('rejected', online);
      expect(note).toEqual({ kind: 'rejected', text: '服务器没有接受这份草稿，内容还在本机；再改一处会重新保存' });
      expect(JSON.stringify(note)).not.toMatch(/自动/);
    }
  });

  it('在线时只有保存失败（服务器出错、限速）才标「未同步」', () => {
    expect(draftSyncNote('error', true)).toMatchObject({ kind: 'unsynced', text: '未同步' });
    for (const status of ['idle', 'pending', 'saving', 'saved'] as const) expect(draftSyncNote(status, true)).toBeNull();
  });
});

describe('loadErrorView：批阅页加载失败', () => {
  it('断网（请求在网络层失败）：说没联网、联网后自动重新加载', () => {
    const v = loadErrorView(new TypeError('Failed to fetch'), null);
    expect(v.kind).toBe('offline');
    expect(v.title).toBe('没联网，页面还没加载出来');
    expect(v.sub).toContain('联网后会自动重新加载');
  });

  it('版本不存在、页面不存在：按「找不到」处理', () => {
    const missing = loadErrorView(apiError(404, 'version_not_found', 'x'), '7');
    expect(missing).toMatchObject({ kind: 'version-missing', title: '这个页面没有第 7 版。' });
    const gone = loadErrorView(apiError(404, 'not_found', 'x'), null);
    expect(gone).toMatchObject({ kind: 'not-found', title: '页面不存在，或者你没有权限查看。' });
  });

  it('服务端出错提示重试；403 之类只显示错误本身', () => {
    const server = loadErrorView(new ApiRequestError(502, null, '请求失败（HTTP 502）'), null);
    expect(server).toMatchObject({ kind: 'error', title: '请求失败（HTTP 502）', sub: '可能是网络不稳或服务暂时出错，稍后重试一次。' });
    const forbidden = loadErrorView(apiError(403, 'forbidden', '没有权限'), null);
    expect(forbidden).toEqual({ kind: 'error', title: '没有权限', sub: undefined });
  });
});
