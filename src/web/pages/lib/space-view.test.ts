import { describe, expect, it } from 'vitest';
import { emptyListText, pageListPath, parseScope, parseStatus, spaceHref, statusTabs, viewTitle } from './space-view';

describe('parseStatus / parseScope', () => {
  it('只认识已知状态', () => {
    expect(parseStatus('pending')).toBe('pending');
    expect(parseStatus('archived')).toBe('archived');
    expect(parseStatus('all')).toBe('all');
    expect(parseStatus(null)).toBe('all');
    expect(parseStatus('bogus')).toBe('all');
  });

  it('folder 参数：root、fd_ id，其他都按整个空间', () => {
    expect(parseScope('root')).toEqual({ kind: 'root' });
    expect(parseScope('fd_abc123')).toEqual({ kind: 'folder', id: 'fd_abc123' });
    expect(parseScope(null)).toEqual({ kind: 'all' });
    expect(parseScope('pg_1')).toEqual({ kind: 'all' });
    expect(parseScope('fd_../x')).toEqual({ kind: 'all' });
  });
});

describe('spaceHref / pageListPath', () => {
  it('拼网站地址', () => {
    expect(spaceHref('sp_1', { kind: 'all' })).toBe('/s/sp_1');
    expect(spaceHref('sp_1', { kind: 'all' }, 'pending')).toBe('/s/sp_1?status=pending');
    expect(spaceHref('sp_1', { kind: 'root' })).toBe('/s/sp_1?folder=root');
    expect(spaceHref('sp_1', { kind: 'folder', id: 'fd_9' }, 'collected')).toBe('/s/sp_1?folder=fd_9&status=collected');
  });

  it('拼接口地址（all 不传 status）', () => {
    expect(pageListPath('sp_1', { kind: 'all' }, 'all')).toBe('/api/web/spaces/sp_1/pages');
    expect(pageListPath('sp_1', { kind: 'root' }, 'all')).toBe('/api/web/spaces/sp_1/pages?folderId=root');
    expect(pageListPath('sp_1', { kind: 'folder', id: 'fd_9' }, 'archived')).toBe('/api/web/spaces/sp_1/pages?folderId=fd_9&status=archived');
    expect(pageListPath('sp/1', { kind: 'all' }, 'pending')).toBe('/api/web/spaces/sp%2F1/pages?status=pending');
  });
});

describe('statusTabs', () => {
  const counts = { all: 6, pending: 2, reviewed: 1, collected: 3, archived: 0 };

  it('四个标签带数量', () => {
    expect(statusTabs(counts, 'all')).toEqual([
      { key: 'all', label: '全部', count: 6 },
      { key: 'pending', label: '待批阅', count: 2 },
      { key: 'reviewed', label: '已批阅', count: 1 },
      { key: 'collected', label: '已被取走', count: 3 },
    ]);
  });

  it('有归档页面或正在看归档时多一个「已归档」', () => {
    expect(statusTabs({ ...counts, archived: 4 }, 'all').at(-1)).toEqual({ key: 'archived', label: '已归档', count: 4 });
    expect(statusTabs(counts, 'archived').at(-1)).toEqual({ key: 'archived', label: '已归档', count: 0 });
    expect(statusTabs(counts, 'pending')).toHaveLength(4);
  });
});

describe('viewTitle / emptyListText', () => {
  it('左侧视图的标题', () => {
    expect(viewTitle('all')).toBe('全部页面');
    expect(viewTitle('pending')).toBe('待批阅');
    expect(viewTitle('reviewed')).toBe('等 Agent 取走');
    expect(viewTitle('archived')).toBe('已归档');
    expect(emptyListText('collected')).toBe('没有已被取走的页面。');
  });
});
