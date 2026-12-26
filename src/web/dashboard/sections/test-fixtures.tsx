/** 各块测试共用：拼一份工作台数据（和页面取回来的一样），静态渲染。全部是虚构内容。 */
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { FULL_SNAPSHOT } from '../../../shared/dashboard/fixture';
import { buildModel, isDashboardStale } from '../../../shared/dashboard/model';
import type { DashboardData } from '../../../shared/dashboard/types';
import { normalizeSnapshot, validateSnapshot } from '../../../shared/dashboard/validate';
import { DashboardProvider, type DashboardContextValue, type DashboardState } from '../context';
import { dashboardHref, parseDashboardQuery } from '../url';

export const NOW = new Date('2026-01-15T10:00:00+08:00');

type Raw = Record<string, unknown>;

/** 校验过的快照；写错了直接报出来，免得测的是残缺的数据。 */
export function snapshot(over: Raw = {}): DashboardData {
  const raw = { ...FULL_SNAPSHOT, ...over };
  const r = validateSnapshot(raw);
  if (!r.ok) throw new Error(r.issues.map((i) => i.message).join('\n'));
  return normalizeSnapshot(raw);
}

export const EMPTY = { projects: [], tasks: [], events: [], decisions: [], commitments: [], agenda: [], actions: [], verifications: [], health: { state: 'ok', issues: [] } };

/** 12 个项目、80 个任务、200 条动态，标题有长有短，各种状态都有。 */
export function bigSnapshot(): DashboardData {
  const pad = (n: number) => String(n).padStart(2, '0');
  const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
  const names = ['家庭照片归档', '博客改版', '阳台传感器', '旅行手册', '读书笔记整理', '旧电脑清理', '菜谱收集', '跑步计划', '相册网站的多语言版本和离线下载', '客厅灯光', 'Home inventory spreadsheet migration', '字体收藏'];
  const states = ['running', 'reviewing', 'discovered', 'waiting', 'done', 'needs_you', 'rework', 'delivered', 'verifying', 'paused', 'preparing', 'canceled'];
  const owners = ['整理助手', '前端助手', '资料助手', null];
  const titles = [
    '搬照片',
    '把 2016 到 2019 年散在三个旧硬盘里的照片按拍摄日期重新归到新目录，并且去掉重复的',
    '核对总数',
    'Rename every exported file to the YYYY-MM-DD_place_sequence pattern before the second pass starts',
    '写一份给家人看的使用说明',
    '修目录遮挡',
  ];
  return snapshot({
    projects: names.map((name, i) => ({
      id: `p${i}`,
      name,
      stage: ['迁移', '试用', '等配件', null][i % 4],
      summary: i % 5 === 4 ? null : `第 ${i + 1} 个项目现在做到一半，前面几步已经核对过，剩下的主要是整理和复查。`,
      next: i % 5 === 3 ? null : '把剩下的几项做完，再请你看一遍。',
      owner: owners[i % 4],
      links: [{ label: `${name}的说明`, url: `https://example.com/p${i}/readme` }],
    })),
    tasks: Array.from({ length: 80 }, (_, i) => ({
      id: `t${i}`,
      project_id: i % 13 === 12 ? null : `p${i % 12}`,
      title: `${titles[i % titles.length]}（${i + 1}）`,
      state: states[(i * 5 + Math.floor(i / 12)) % states.length],
      owner: owners[(i * 3) % 4],
      summary: i % 7 === 6 ? null : i % 4 === 1 ? '已经处理了一半，过程中发现有两个文件夹的日期是错的，先按文件名里的日期归，等全部归完再单独核对这两个文件夹里的每一张。' : '进行到第二步。',
      next: i % 3 === 0 ? '继续做下一批' : null,
      updated_at: at(i * 47),
      ...(i % 9 === 4 ? { due_at: at((i - 40) * 900) } : {}),
      ...(i % 8 === 2 && i > 12 ? { blocked_by: [`t${i - 12}`, ...(i % 16 === 2 ? ['t-gone'] : [])] } : {}),
      ...(states[(i * 5 + Math.floor(i / 12)) % states.length] === 'waiting' ? { waiting_for: { who: '快递', what: '配件送到，预计还要几天', since: at(3000 + i * 60) }, next_check_at: at(i % 2 ? 300 : -2000 - i) } : {}),
      evidence: i % 4 === 0 ? [{ label: '对比截图', url: `https://example.com/evidence/${i}` }] : [],
    })),
    events: Array.from({ length: 200 }, (_, i) => ({
      id: `e${pad(i)}`,
      project_id: i % 17 === 16 ? null : `p${i % 12}`,
      task_id: i % 3 === 0 ? `t${i % 80}` : null,
      kind: ['progress', 'result', 'decision', 'blocker', 'correction', 'progress'][i % 6],
      at: at(20 + i * 41),
      title: i % 11 === 5 ? '第二批里有 36 张照片的拍摄日期读不出来，已经改用文件名里的日期，并把这些照片单独列了一张清单' : `第 ${200 - i} 步做完了`,
      detail: i % 4 === 0 ? '抽查了 20 张，都能打开，日期和地点也对得上。' : null,
      links: i % 10 === 0 ? [{ label: '记录', url: `https://example.com/log/${i}` }] : [],
    })),
    decisions: Array.from({ length: 9 }, (_, i) => ({
      id: `d${i}`,
      project_id: `p${(i * 2) % 12}`,
      title: i % 3 === 1 ? '离线下载要不要包含原图：包含的话每个相册大约 2 GB，不包含就只能看缩小过的版本' : `第 ${i + 1} 件要定的事`,
      at: at(i * 300),
      summary: '两种做法都试过了，差别在占用的空间。',
      recommendation: i % 4 === 3 ? null : '先用小图，想看原图时再单独下。',
      impact: i % 2 ? '定晚了会耽误下一批的整理。' : null,
      due_at: i % 3 === 0 ? at((i - 3) * 1500) : null,
      state: i > 6 ? 'decided' : 'open',
      page: i === 0 ? 'photo-storage' : null,
      evidence: i % 2 ? [{ label: '两种做法的对比', url: `https://example.com/compare/${i}` }] : [],
    })),
    commitments: Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, project_id: `p${i}`, title: `答应家人的第 ${i + 1} 件事`, actor: '你', due_at: i === 5 ? null : at((2 - i) * 1700), state: i === 4 ? 'fulfilled' : 'open', next: '整理好后提醒你' })),
    agenda: Array.from({ length: 10 }, (_, i) => ({
      id: `a${i}`,
      project_id: i % 3 ? `p${i}` : null,
      title: ['一起看新首页', '去取配件', '全家旅行，要带相机和备用电池', '续费提醒'][i % 4],
      starts_at: at((3 - i) * 700),
      ends_at: i % 4 === 3 ? null : at((3 - i) * 700 - (i % 4 === 2 ? 4000 : 45)),
    })),
    actions: Array.from({ length: 30 }, (_, i) => ({
      id: `x${i}`,
      project_id: `p${i % 12}`,
      title: `回复了第 ${i + 1} 条留言`,
      kind: ['回复留言', '整理文件', '更新说明', null][i % 4],
      object: i % 5 === 4 ? null : '《换主题的几个坑》下的提问',
      at: at(i * 130),
      summary: '告诉对方旧主题的下载位置。',
      authority: i % 6 === 5 ? null : '你允许助手回答博客上的使用问题',
      state: i % 10 === 9 ? 'prepared' : 'done',
      evidence: i % 3 ? [] : [{ label: '留言原文', url: `https://example.com/comments/${i}` }],
    })),
    health: {
      state: 'error',
      issues: ['日历接口从昨晚 23:10 起一直超时，已经重试 14 次', '相册网站的统计今天少取到一天'],
      metrics: [
        { label: '今天核对次数', value: 118 },
        { label: '自动回复', value: 7 },
        { label: '平均每次用时', value: '3.2 秒' },
      ],
      sources: [
        { id: 'tasks', label: '任务清单', state: 'ok', sections: ['projects', 'tasks', 'events'] },
        { id: 'calendar', label: '日历', state: 'error', checked_at: at(660), detail: '连接超时', sections: ['agenda', 'commitments'] },
        { id: 'stats', label: '相册网站统计', state: 'warn', detail: '少取到一天的数据', sections: ['actions'] },
      ],
    },
  });
}

export interface ValueOptions {
  search?: string;
  state?: Partial<DashboardState>;
  now?: Date;
}

/** 工作台页面放进来的那份数据。unread 里写了的才算没看过。 */
export function dashboardValue(data: DashboardData, { search = '', state: over = {}, now = NOW }: ValueOptions = {}): DashboardContextValue {
  const state: DashboardState = {
    slug: 'work-progress',
    revision: 7,
    checkedAt: '2026-01-15T01:58:00.000Z',
    updatedAt: '2026-01-15T01:56:00.000Z',
    data,
    fallback: {},
    unread: {},
    read: null,
    refs: {},
    pending: [],
    eventsCursor: null,
    hashes: {},
    template: null,
    ...over,
  };
  return {
    spaceId: 'sp_1',
    slug: state.slug,
    state,
    model: buildModel(data, state.refs, state.pending),
    now,
    stale: isDashboardStale(state.checkedAt, now),
    query: parseDashboardQuery(search),
    href: (query) => dashboardHref('sp_1', state.slug, query),
    setQuery: () => {},
    isUnread: (section, id) => state.unread[section]?.includes(id) ?? false,
  };
}

export function render(node: ReactNode, data: DashboardData, options?: ValueOptions): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <DashboardProvider value={dashboardValue(data, options)}>{node}</DashboardProvider>
    </MemoryRouter>,
  );
}
