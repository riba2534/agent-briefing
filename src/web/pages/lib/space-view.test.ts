import { describe, expect, it } from 'vitest';
import {
  emptyListText,
  pageListPath,
  parseScope,
  parseStatus,
  parseType,
  pendingShort,
  pendingSplit,
  pendingSummary,
  reportsInView,
  spaceHref,
  statusTabs,
  statusWording,
  typeTabs,
  viewTitle,
} from './space-view';

describe('parseStatus / parseScope', () => {
  it('只认识已知状态', () => {
    expect(parseStatus('pending')).toBe('pending');
    expect(parseStatus('archived')).toBe('archived');
    expect(parseStatus('all')).toBe('all');
    expect(parseStatus(null)).toBe('all');
    expect(parseStatus('bogus')).toBe('all');
  });

  it('type 参数：plan、report，其他都按全部', () => {
    expect(parseType('plan')).toBe('plan');
    expect(parseType('report')).toBe('report');
    expect(parseType('all')).toBe('all');
    expect(parseType(null)).toBe('all');
    expect(parseType('Report')).toBe('all');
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

  it('类型筛选写进地址（全部不写）', () => {
    expect(spaceHref('sp_1', { kind: 'all' }, 'all', 'report')).toBe('/s/sp_1?type=report');
    expect(spaceHref('sp_1', { kind: 'all' }, 'pending', 'plan')).toBe('/s/sp_1?status=pending&type=plan');
    expect(spaceHref('sp_1', { kind: 'folder', id: 'fd_9' }, 'reviewed', 'report')).toBe('/s/sp_1?folder=fd_9&status=reviewed&type=report');
    expect(spaceHref('sp_1', { kind: 'all' }, 'pending', 'all')).toBe('/s/sp_1?status=pending');
  });

  it('拼接口地址（all 不传 status）', () => {
    expect(pageListPath('sp_1', { kind: 'all' }, 'all')).toBe('/api/web/spaces/sp_1/pages');
    expect(pageListPath('sp_1', { kind: 'root' }, 'all')).toBe('/api/web/spaces/sp_1/pages?folderId=root');
    expect(pageListPath('sp_1', { kind: 'folder', id: 'fd_9' }, 'archived')).toBe('/api/web/spaces/sp_1/pages?folderId=fd_9&status=archived');
    expect(pageListPath('sp/1', { kind: 'all' }, 'pending')).toBe('/api/web/spaces/sp%2F1/pages?status=pending');
  });

  it('请求列表时带 type=plan|report（全部不传）', () => {
    expect(pageListPath('sp_1', { kind: 'all' }, 'all', 'report')).toBe('/api/web/spaces/sp_1/pages?type=report');
    expect(pageListPath('sp_1', { kind: 'root' }, 'pending', 'plan')).toBe('/api/web/spaces/sp_1/pages?folderId=root&status=pending&type=plan');
    expect(pageListPath('sp_1', { kind: 'all' }, 'pending', 'all')).toBe('/api/web/spaces/sp_1/pages?status=pending');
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

  it('筛了汇报：待阅 / 已阅；方案和汇报混在一起：待处理 / 已处理；只有方案：和以前一样', () => {
    const labels = (w: Parameters<typeof statusTabs>[2]) => statusTabs(counts, 'all', w).map((t) => t.label);
    expect(labels('report')).toEqual(['全部', '待阅', '已阅', '已被取走']);
    expect(labels('mixed')).toEqual(['全部', '待处理', '已处理', '已被取走']);
    expect(labels('plan')).toEqual(['全部', '待批阅', '已批阅', '已被取走']);
    expect(statusWording('report', false)).toBe('report');
    expect(statusWording('report', true)).toBe('report');
    expect(statusWording('plan', true)).toBe('plan');
    expect(statusWording('all', true)).toBe('mixed');
    expect(statusWording('all', false)).toBe('plan');
  });
});

describe('typeTabs / reportsInView', () => {
  it('全部 / 方案 / 汇报带数量，全部是两者之和', () => {
    expect(typeTabs({ plan: 8, report: 4 })).toEqual([
      { key: 'all', label: '全部', count: 12 },
      { key: 'plan', label: '方案', count: 8 },
      { key: 'report', label: '汇报', count: 4 },
    ]);
  });

  it('有汇报、有待阅的汇报或者在筛汇报时才算用到了汇报；筛方案、事项、展示页不算', () => {
    const noReports = { typeCounts: { plan: 5, report: 0 } };
    expect(reportsInView(noReports, 'all', 0)).toBe(false);
    expect(reportsInView(noReports, 'all', undefined)).toBe(false);
    expect(reportsInView({ typeCounts: { plan: 5, report: 2 } }, 'all', 0)).toBe(true);
    expect(reportsInView(noReports, 'all', 1)).toBe(true);
    expect(reportsInView(noReports, 'report', 0)).toBe(true);
    for (const type of ['plan', 'item', 'display'] as const) expect(reportsInView(noReports, type, 0), type).toBe(false);
    // 旧服务端：没有 typeCounts、没有 pendingReports
    expect(reportsInView({}, 'all', undefined)).toBe(false);
    expect(reportsInView(null, 'all', undefined)).toBe(false);
  });
});

describe('待处理数分开写', () => {
  it('方案和汇报都有：完整「3 份待批阅 · 2 份待阅」，短「3 · 2 待阅」', () => {
    const c = { pending: 5, pendingReports: 2 };
    expect(pendingSplit(c)).toEqual({ plans: 3, reports: 2 });
    expect(pendingSummary(c)).toBe('3 份待批阅 · 2 份待阅');
    expect(pendingShort(c)).toBe('3 · 2 待阅');
  });

  it('只有一类时只写那一类', () => {
    expect(pendingSummary({ pending: 2, pendingReports: 2 })).toBe('2 份待阅');
    expect(pendingShort({ pending: 2, pendingReports: 2 })).toBe('2 待阅');
    expect(pendingSummary({ pending: 3, pendingReports: 0 })).toBe('3 份待批阅');
    expect(pendingShort({ pending: 3, pendingReports: 0 })).toBe('3');
    expect(pendingSummary({ pending: 0, pendingReports: 0 })).toBe('');
    expect(pendingShort({ pending: 0, pendingReports: 0 })).toBe('');
  });

  it('旧服务端没有 pendingReports：按方案写总数', () => {
    expect(pendingSplit({ pending: 4 })).toBeNull();
    expect(pendingSummary({ pending: 4 })).toBe('4 份待批阅');
    expect(pendingShort({ pending: 4 })).toBe('4');
  });

  it('汇报数比总数还大（数据不一致）时不出现负数', () => {
    expect(pendingSplit({ pending: 1, pendingReports: 3 })).toEqual({ plans: 0, reports: 1 });
  });
});

describe('viewTitle / emptyListText', () => {
  it('左侧视图的标题', () => {
    expect(viewTitle('all')).toBe('全部页面');
    expect(viewTitle('pending')).toBe('待批阅');
    expect(viewTitle('reviewed')).toBe('等 Agent 取走');
    expect(viewTitle('archived')).toBe('已归档');
    expect(viewTitle('pending', 'mixed')).toBe('待处理');
    expect(emptyListText('collected')).toBe('没有已被取走的页面。');
    expect(emptyListText('pending')).toBe('没有待批阅的页面。');
    expect(emptyListText('all')).toBe('这里还没有页面。');
  });

  it('筛了类型时说方案、汇报', () => {
    expect(emptyListText('pending', 'report', 'report')).toBe('没有待阅的汇报。');
    expect(emptyListText('pending', 'plan', 'plan')).toBe('没有待批阅的方案。');
    expect(emptyListText('pending', 'all', 'mixed')).toBe('没有待处理的页面。');
    expect(emptyListText('all', 'report', 'report')).toBe('这里还没有汇报。');
    expect(emptyListText('reviewed', 'report', 'report')).toBe('没有等 Agent 取走的汇报。');
  });
});
