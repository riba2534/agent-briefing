/**
 * 工作台各块：静态渲染后看结构和文字。空、少、多三种数据，筛选、深链接、分隔线、来源取不到、纯文本、没有批准类按钮。
 */
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { buildModel } from '../../../shared/dashboard/model';
import type { DashboardPageRef, DashboardPendingPage } from '../../../shared/dashboard/web';
import type { PageListItemDTO } from '../../../shared/web-api';
import { ActionsView } from './ActionsView';
import { AskList } from './ask-rows';
import { DecisionsView } from './DecisionsView';
import { HealthView } from './HealthView';
import { MaterialsView, ReportList } from './MaterialsView';
import { ProjectDetail } from './ProjectDetail';
import { EventDays } from './rows';
import { ScheduleView } from './ScheduleView';
import { bigSnapshot, dashboardValue, EMPTY, render, snapshot, type ValueOptions } from './test-fixtures';
import { TasksView } from './TasksView';
import { TimelineView } from './TimelineView';

const full = snapshot();
const empty = snapshot(EMPTY);
const big = bigSnapshot();

const REFS: Record<string, DashboardPageRef> = {
  'photo-storage': { id: 'pg_storage', slug: null, title: '旧硬盘上的照片要不要删', type: 'plan', status: 'pending' },
  'photo-archive': { id: 'pg_item', slug: null, title: '家庭照片归档', type: 'item', status: 'collected' },
};
const pending = (id: string, over: Partial<DashboardPendingPage> = {}): DashboardPendingPage => ({ id, slug: null, title: `页面 ${id}`, type: 'plan', item: null, approval: null, ...over });

const VIEWS: [string, () => ReactNode, string][] = [
  ['项目详情', () => <ProjectDetail />, '?project=photo-archive'],
  ['任务', () => <TasksView />, '?view=tasks'],
  ['动态', () => <TimelineView />, '?view=timeline'],
  ['待决定', () => <DecisionsView />, '?view=decisions'],
  ['日程', () => <ScheduleView />, '?view=schedule'],
  ['自动代办', () => <ActionsView />, '?view=actions'],
  ['资料', () => <MaterialsView />, '?view=materials'],
  ['系统状态', () => <HealthView />, '?view=health'],
];

/** 一个元素（按 data 属性找）从开始到它的 </li>。 */
function item(html: string, attr: string): string {
  const at = html.indexOf(attr);
  expect(at, `找不到 ${attr}`).toBeGreaterThan(-1);
  const next = html.slice(at + attr.length).search(/ data-(task|ask|event|agenda|commitment|action|source|closed|report)="/);
  return next < 0 ? html.slice(at) : html.slice(at, at + attr.length + next);
}
const all = (html: string, re: RegExp) => [...html.matchAll(re)].map((m) => m[1]!);
/** 去掉标签只看文字。 */
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('每一块', () => {
  it.each(VIEWS)('%s：没有内容时一句话，不留空的列表', (_name, view, search) => {
    const html = render(view(), empty, { search });
    expect(html).not.toMatch(/<(ul|ol|dl)[^>]*><\/\1>/);
    expect(html).not.toContain('undefined');
    expect(text(html).length).toBeLessThan(200);
  });

  it.each(VIEWS)('%s：没有批准、执行类的按钮，也没有表单', (_name, view, search) => {
    const html = render(view(), full, { search, state: { refs: REFS, pending: [pending('pg_p', { item: 'photo-archive' })] } });
    const controls = [...html.matchAll(/<(?:button|a)\b[^>]*>([\s\S]*?)<\/(?:button|a)>/g)].map((m) => text(m[1]!));
    expect(controls.filter((t) => /同意|批准|否决|通过|驳回|执行|确认|提交|标为/.test(t))).toEqual([]);
    expect(html).not.toContain('<form');
  });

  it.each(VIEWS)('%s：大数据照常渲染，同一个 id 只出现一次', (_name, view, search) => {
    const html = render(view(), big, { search: search.replace('photo-archive', 'p1') });
    const ids = all(html, / id="([^"]+)"/g);
    expect(new Set(ids).size).toBe(ids.length);
    expect(html).not.toContain('这一块没有显示出来');
  });

  it('快照里的文字带 HTML 也原样显示成文字', () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(1)>';
    const d = snapshot({
      projects: [{ id: 'p', name: evil, stage: evil, summary: evil, next: evil, owner: evil, links: [{ label: evil, url: 'https://example.com/' }] }],
      tasks: [{ id: 't', project_id: 'p', title: evil, state: 'waiting', summary: evil, next: evil, owner: evil, waiting_for: { who: evil, what: evil }, evidence: [{ label: evil, page: 'x' }] }],
      events: [{ id: 'e', project_id: 'p', title: evil, detail: evil, at: '2026-01-15T09:00:00+08:00' }],
      decisions: [{ id: 'd', project_id: 'p', title: evil, summary: evil, recommendation: evil, impact: evil }],
      commitments: [{ id: 'c', project_id: 'p', title: evil, summary: evil, next: evil, actor: evil }],
      agenda: [{ id: 'a', project_id: 'p', title: evil, summary: evil, state: evil.slice(0, 30) }],
      actions: [{ id: 'x', project_id: 'p', title: evil, summary: evil, object: evil, authority: evil, kind: evil.slice(0, 30) }],
      health: { state: 'error', issues: [evil], metrics: [{ label: evil, value: evil }], sources: [{ id: 's', label: evil, state: 'error', detail: evil }] },
    });
    for (const [, view, search] of VIEWS) {
      const html = render(view(), d, { search: search.replace('photo-archive', 'p') });
      expect(html).not.toMatch(/<script|<img/);
      expect(html).toContain('&lt;script&gt;');
    }
  });

  it('来源取不到：说清楚是哪个来源；用着旧内容时写明是什么时候的', () => {
    const d = snapshot({ health: { state: 'error', issues: [], sources: [{ id: 'cal', label: '日历', state: 'error', sections: ['agenda', 'commitments'] }] } });
    expect(render(<ScheduleView />, d)).toContain('日历暂时取不到，这里可能不全');
    const old = render(<ScheduleView />, d, { state: { fallback: { agenda: { checkedAt: '2026-01-14T15:00:00.000Z', source: '日历' } } } });
    expect(old).toContain('日历暂时取不到，这里是昨天 23:00 核对的内容');
    // 没有内容的块平时不显示；来源取不到时留着，免得看起来像真的没有
    const quiet = snapshot({ agenda: [] });
    const broken = snapshot({ agenda: [], health: d.health });
    expect(render(<ProjectDetail />, quiet, { search: '?project=blog-redesign' })).not.toContain('aria-label="日程"');
    expect(render(<ProjectDetail />, broken, { search: '?project=blog-redesign' })).toContain('aria-label="日程"');
  });
});

describe('任务', () => {
  const view = (search = '', o: ValueOptions = {}) => render(<TasksView />, full, { search: `?view=tasks${search}`, ...o });

  it('按项目分组，项目名链到详情；默认没做完的，做完的收起', () => {
    const html = view();
    expect(all(html, /<section class="ds-group" aria-label="([^"]+)"/g)).toEqual(['家庭照片归档', '博客改版', '阳台传感器', '独立事项']);
    expect(html).toContain('href="/s/sp_1/dashboard/work-progress?project=photo-archive"');
    expect(html).toContain('href="/s/sp_1/dashboard/work-progress?project=-"');
    expect(html).toMatch(/aria-pressed="true">没做完的<span class="n">5<\/span>/);
    const fold = html.slice(html.indexOf('ds-fold'));
    expect(fold).toMatch(/^ds-fold"><summary>/);
    expect(fold).toContain('data-task="blog-home"');
  });

  it('一行里有：状态、现状、谁在做、多久前更新、被谁挡住、在等谁；展开有下一步、依赖的链接、证据', () => {
    const html = view();
    const toc = item(html, 'data-task="blog-toc"');
    expect(toc).toContain('返工中');
    expect(toc).toContain('第一版改完后横屏仍会挡住。');
    expect(toc).toContain('前端助手');
    expect(toc).toContain('5 分钟前');
    expect(toc).toContain('改成点开才显示');
    expect(toc).toMatch(/href="https:\/\/example.com\/blog\/toc"[^>]*>截图对比/);
    const verify = item(html, 'data-task="photo-verify"');
    expect(text(verify)).toContain('受阻要等「搬 2020–2023 年的照片」做完');
    expect(verify).toContain('href="/s/sp_1/dashboard/work-progress?view=tasks&amp;task=photo-copy"');
    const probe = text(item(html, 'data-task="garden-probe"'));
    expect(probe).toContain('等卖家发货，预计 1 月 18 日到');
    expect(probe).toContain('下次核对 01-18 10:00');
  });

  it('在等谁、等了多久；过了核对的时间说「该核对了」', () => {
    const d = snapshot({ ...EMPTY, tasks: [{ id: 't', title: 'x', state: 'waiting', waiting_for: { who: '卖家', what: '发货', since: '2026-01-12T10:00:00+08:00' }, next_check_at: '2026-01-15T09:00:00+08:00' }] });
    const row = text(item(render(<TasksView />, d), 'data-task="t"'));
    expect(row).toContain('等卖家：发货');
    expect(row).toContain('已等 3 天');
    expect(row).toContain('该核对了，原定 今天 09:00');
  });

  it('依赖的任务不在清单里时写出来，不当成已经解除', () => {
    const d = snapshot({ ...EMPTY, tasks: [{ id: 't', title: 'x', state: 'running', blocked_by: ['gone'] }] });
    expect(render(<TasksView />, d)).toContain('gone（不在清单里）');
  });

  it('筛选：状态、执行者、项目、搜索都从地址来；没有结果时说清楚并给「清除筛选」', () => {
    expect(all(view('&state=rework'), / data-task="([^"]+)"/g)).toEqual(['blog-toc']);
    expect(all(view('&owner=' + encodeURIComponent('整理助手')), / data-task="([^"]+)"/g)).toEqual(['photo-copy']);
    expect(all(view('&project=-'), / data-task="([^"]+)"/g)).toEqual(['loose-domain']);
    const html = view(`&state=rework&project=photo-archive&q=${encodeURIComponent('湿度')}`);
    expect(text(html)).toContain('没有符合条件的任务：状态是返工中、项目是家庭照片归档、文字里有「湿度」。');
    expect(html).toMatch(/<button[^>]*>清除筛选<\/button>/);
    expect(html).toContain('value="湿度"');
  });

  it('?task= 指着的那条展开、高亮，筛选条件之外也在；在收起的那段里时把那段也展开；找不到时说一声', () => {
    const html = view('&task=blog-toc&state=running');
    expect(html).toMatch(/class="ds-task is-target" id="task-blog-toc" data-task="blog-toc" tabindex="-1"><details open=""/);
    expect(html).toMatch(/data-task="photo-copy" tabindex="-1"><details><summary/);
    expect(view('&task=blog-home')).toContain('<details class="ds-fold" open="">');
    expect(view('&task=nope')).toContain('没有找到这条任务');
  });

  it('上次看过之后变过的标「新」', () => {
    const html = view('', { state: { unread: { tasks: ['blog-toc'] } } });
    expect(item(html, 'data-task="blog-toc"')).toContain('db-new');
    expect(item(html, 'data-task="photo-copy"')).not.toContain('db-new');
  });
});

describe('动态', () => {
  const view = (o: ValueOptions = {}, d = full) => render(<TimelineView />, d, { search: '?view=timeline', ...o });

  it('按北京时间分天，新的在前；链到项目和任务；没有更早的时说到底了', () => {
    const html = view();
    expect(all(html, /<section class="ds-day" aria-label="([^"]+)"/g)).toEqual(['今天', '昨天']);
    expect(all(html, / data-event="([^"]+)"/g)).toEqual(['ev-5', 'ev-4', 'ev-3', 'ev-2', 'ev-1']);
    const first = item(html, 'data-event="ev-5"');
    expect(first).toContain('>09:55</time>');
    expect(first).toContain('受阻');
    expect(first).toContain('?project=blog-redesign"');
    expect(first).toContain('?view=tasks&amp;task=blog-toc"');
    expect(html).toContain('没有更早的了');
    expect(view({ state: { eventsCursor: 'c1' } })).toMatch(/<button[^>]*>看更早的<\/button>/);
  });

  it('跨零点：北京时间 00:30 的算今天，前一天 23:59 的算昨天', () => {
    const d = snapshot({
      ...EMPTY,
      events: [
        { id: 'a', title: 'x', at: '2026-01-14T16:30:00Z' },
        { id: 'b', title: 'x', at: '2026-01-14T15:59:00Z' },
      ],
    });
    const html = view({}, d);
    expect(html.indexOf('aria-label="今天"')).toBeLessThan(html.indexOf('data-event="a"'));
    expect(html.indexOf('data-event="a"')).toBeLessThan(html.indexOf('aria-label="昨天"'));
    expect(html.indexOf('aria-label="昨天"')).toBeLessThan(html.indexOf('data-event="b"'));
    expect(html).toContain('>00:30</time>');
  });

  it('「上次看到这里」在新的和看过的之间：同一天里、两天之间都对；没有新的就没有这条线', () => {
    const line = 'aria-label="上次看到这里"';
    const mid = view({ state: { unread: { events: ['ev-5', 'ev-4'] }, read: { revision: 3, at: '2026-01-15T01:20:00.000Z' } } });
    expect(text(mid)).toContain('上次看到这里 · 40 分钟前');
    expect(mid.split(line)).toHaveLength(2);
    expect(mid.indexOf('data-event="ev-4"')).toBeLessThan(mid.indexOf(line));
    expect(mid.indexOf(line)).toBeLessThan(mid.indexOf('data-event="ev-3"'));
    const edge = view({ state: { unread: { events: ['ev-5', 'ev-4', 'ev-3'] } } });
    expect(edge.indexOf('data-event="ev-3"')).toBeLessThan(edge.indexOf(line));
    expect(edge.indexOf(line)).toBeLessThan(edge.indexOf('>昨天<'));
    expect(view()).not.toContain(line);
  });

  it('筛选和搜索：先显示手上有的，同时说明正在查全部历史', () => {
    const html = view({ search: '?view=timeline&kind=progress&project=photo-archive' });
    expect(all(html, / data-event="([^"]+)"/g)).toEqual(['ev-4']);
    expect(html).toContain('正在查全部历史');
    expect(html).toMatch(/aria-pressed="true">进展/);
    const none = view({ search: `?view=timeline&q=${encodeURIComponent('没有的字')}` });
    expect(none).toContain('正在查全部历史');
    // 接口还没回来，不能先说没有
    expect(none).not.toContain('没有符合条件的动态');
  });

  it('动态里的本空间页面解析得到就是站内链接，解析不到只有文字', () => {
    const d = snapshot({ ...EMPTY, events: [{ id: 'e', title: 'x', at: '2026-01-15T09:00:00+08:00', links: [{ label: '方案', page: 'photo-storage' }, { label: '没了的', page: 'gone' }] }] });
    const html = view({ state: { refs: REFS } }, d);
    expect(html).toContain('<a href="/p/pg_storage" data-discover="true">方案</a>');
    expect(html).toContain('<span>没了的</span>');
    // 翻出来的旧动态：整份工作台里没有这一页，用接口跟着那一页给的
    const old = render(<EventDays events={d.events} refs={{ gone: { id: 'pg_old', slug: null, title: '旧方案', type: 'plan', status: 'archived' } }} />, d);
    expect(old).toMatch(/href="\/p\/pg_old"[^>]*>没了的/);
  });
});

describe('待决定', () => {
  const queue = [
    pending('pg_storage', { slug: 'photo-storage', item: 'photo-archive' }),
    pending('pg_home', { title: '新首页什么时候换上去', item: 'blog-redesign', approval: { action: 'release', target: '博客首页', executor: 'owner', risk: 'medium', hardBoundary: true } }),
    pending('pg_r1', { type: 'report', item: 'photo-archive' }),
    pending('pg_r2', { type: 'report', item: 'garden-sensor' }),
  ];
  const view = (o: ValueOptions = {}, d = full) => render(<DecisionsView />, d, { search: '?view=decisions', state: { refs: REFS, pending: queue }, ...o });
  /** 列出来的条数：待决定、待批方案、等你的任务各占一行。 */
  const rows = (html: string) => [...html.matchAll(/<li class="db-need ds-ask/g)].length;
  const ids = (html: string) => all(html, / data-(?:ask|task)="([^"]+)"/g);
  /** 都展开的样子。 */
  const opened = (d: typeof full, o: ValueOptions = {}) =>
    render(<AskList asks={dashboardValue(d, o).model.asks.map((x) => x.ask)} rows={{ isOpen: () => true, toggle: () => {}, flash: null }} />, d, o);

  it('开头说明看过不算同意；三类排成一列，每件写着项目，去处理链到批阅页', () => {
    const html = view();
    expect(html).toContain('在这里看过不算同意');
    expect(ids(html)).toEqual(['dc-storage', 'loose-domain', 'pg_home']);
    expect(all(html, /class="db-need-from"><a href="[^"]*\?project=([^"]+)"/g)).toEqual(['photo-archive', '-', 'blog-redesign']);
    const d = item(html, 'data-ask="dc-storage"');
    expect(text(d)).toContain('建议建议变了先留一个月，确认新硬盘没问题再删。');
    expect(d).toContain('现在删能立刻腾出 400 GB');
    expect(all(d, /class="db-due[^"]*"[^>]*>([^<]+)</g)).toEqual(['预计 4 天内要定', '5 天后截止']);
    expect(d).toMatch(/href="\/p\/pg_storage"[^>]*>去处理<\/a>/);
    const plan = item(html, 'data-ask="pg_home"');
    expect(plan).toMatch(/href="\/p\/pg_home"[^>]*>去处理<\/a>/);
    expect(plan).toContain('正式发布');
    expect(html).toContain('data-task="loose-domain"');
  });

  it.each([
    ['示例', full, { refs: REFS, pending: queue }],
    ['大数据', big, { refs: REFS, pending: queue }],
    ['正好 20 件', snapshot({ ...EMPTY, decisions: Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, title: `第 ${i} 件` })) }), {}],
    ['等你的任务已有对应的待决定', snapshot({ decisions: [{ id: 'd', title: '续不续', task_id: 'loose-domain' }] }), {}],
  ])('列出来的条数、标题旁的数字都等于 totals.needsYou：%s', (_name, d, state) => {
    const html = render(<DecisionsView />, d, { state });
    const n = dashboardValue(d, { state }).model.totals.needsYou;
    expect(n).toBeGreaterThan(0);
    expect(rows(html)).toBe(n);
    expect(html).toContain(`等你定的事<span class="n">${n}</span>`);
  });

  it('先后就是 model.asks 的先后，不按项目打散；超过 20 件先列 20 件，写明一共几件', () => {
    const decisions = Array.from({ length: 27 }, (_, i) => ({ id: `d${i}`, project_id: ['photo-archive', 'blog-redesign'][i % 2], title: `第 ${i} 件`, priority_rank: 27 - i }));
    const html = view({ state: {} }, snapshot({ tasks: [], decisions }));
    expect(ids(html)).toEqual(Array.from({ length: 20 }, (_, i) => `d${26 - i}`));
    expect(text(html)).toContain('再看 7 件一共 27 件，列了 20 件');
    expect(html).toContain('等你定的事<span class="n">27</span>');
  });

  it('筛选：各带数字，为 0 的不列；数字跟着项目走；没有符合的说清楚；别处用的 kind 当没写', () => {
    const d = snapshot({
      tasks: [],
      decisions: [
        { id: 'a', project_id: 'photo-archive', title: 'a', priority_rank: 1, is_focus: true, recommendation: '用小图' },
        { id: 'b', project_id: 'photo-archive', title: 'b', priority_rank: 2, decision_due_at: '2026-01-18T10:00:00+08:00' },
        { id: 'c', project_id: 'blog-redesign', title: 'c', priority_rank: 3, reason: '还没数过' },
      ],
    });
    const look = (search = '') => view({ search: `?view=decisions${search}`, state: { pending: [queue[1]!] } }, d);
    const choices = (html: string) => all(html, /class="ds-choice"[^>]*>([^<]+<span class="n">\d+)/g).map(text);
    expect(choices(look())).toEqual(['全部4', '本期重点1', '有截止1', '没有建议2']);
    // 待批的方案有没有建议写在它自己那一页，不算在「没有建议」里
    expect(ids(look('&kind=no-advice'))).toEqual(['b', 'c']);
    expect(ids(look('&kind=focus'))).toEqual(['a']);
    expect(ids(look('&kind=due'))).toEqual(['b']);
    expect(ids(look('&project=photo-archive&kind=no-advice'))).toEqual(['b']);
    expect(choices(look('&project=blog-redesign'))).toEqual(['全部2', '没有建议1']);
    expect(ids(look('&kind=progress'))).toHaveLength(4);
    const none = look('&project=blog-redesign&kind=focus');
    expect(choices(none)).toEqual(['全部2', '本期重点0', '没有建议1']);
    expect(text(none)).toContain('没有符合条件的等你定的事：只看本期重点的、项目是博客改版。清除筛选');
    // 总数一直是全部的，和导航上的一样
    expect(none).toContain('等你定的事<span class="n">4</span>');
  });

  it('展开：建议变了的对照着写，对照里写过的不再写一遍；关联任务、同时在等的、定了以后、授权、两个截止的完整时间；下次核对写明不是截止', () => {
    const [first] = full.decisions;
    const d = { ...full, tasks: full.tasks.map((t) => (t.id === 'photo-verify' ? { ...t, state: 'needs_you' as const } : t)), decisions: [{ ...first!, task_id: 'photo-recent', authority: '删东西前都要问', evidence: [{ label: '抽查记录', url: 'https://example.com/check', page: null }] }] };
    const fold = item(view({}, d), 'data-ask="dc-storage"');
    for (const word of ['原来建议', '关联任务', '授权', '下次核对', '抽查记录']) expect(fold, word).not.toContain(word);
    expect(fold).toContain('建议变了');
    const html = item(opened(d), 'data-ask="dc-storage"');
    const facts = all(html, /<dt[^>]*>((?:(?!<\/dt>).)*)<\/dt>/g).map(text);
    expect(facts).toEqual(['原来建议', '现在建议', '理由', '为什么改', '代价', '证据', '关联任务', '同时在等你', '定了以后', '授权', '最晚决定', '业务截止', '下次核对']);
    expect(text(html)).toContain('原来建议核对完总数就删。现在建议先留一个月');
    expect(html).toMatch(/同时在等你<\/dt><dd><ul class="ds-deps"><li class="ds-dep"><a href="[^"]*view=tasks&amp;task=photo-verify"/);
    expect(text(html)).toContain('最晚决定2026-01-19，估的业务截止2026-01-20 12:00下次核对2026-01-16 10:00（Agent 自己再核对一次，不是截止）');
  });

  it('没写为什么改就说没写；上一次的建议和现在一样不算变；没有建议的分两种说', () => {
    const d = snapshot({
      ...EMPTY,
      decisions: [
        { id: 'a', title: 'a', recommendation: '用小图', previous_recommendation: '用原图' },
        { id: 'b', title: 'b', recommendation: '用小图', previous_recommendation: '用小图' },
        { id: 'c', title: 'c', reason: '还没数过' },
        { id: 'd', title: 'd' },
        { id: 'e', title: 'e', previous_recommendation: '用原图' },
        { id: 'reason-only', title: 'f', recommendation: '用小图', change_reason: '抽查发现读得慢' },
      ],
    });
    const html = opened(d);
    const of = (id: string) => text(item(html, `data-ask="${id}"`));
    expect(of('a')).toContain('为什么改没写为什么改');
    expect(of('reason-only')).toContain('为什么改抽查发现读得慢');
    expect(of('reason-only')).not.toContain('建议变了');
    expect(of('a')).not.toContain('代价');
    expect(of('b')).not.toContain('建议变了');
    expect(of('c')).toContain('还没有建议：还没数过');
    expect(of('d')).toContain('发布方没写建议');
    expect(of('e')).toContain('现在建议发布方没写建议');
  });

  it('旧快照（没有任何新字段）：没有空栏，也没有新字段的说法；没有更多可看的不给展开', () => {
    const d = snapshot({
      ...EMPTY,
      projects: [{ id: 'p', name: '项目' }],
      tasks: [{ id: 't', project_id: 'p', title: '等你的', state: 'needs_you', next: '你选一种' }],
      decisions: [{ id: 'd', project_id: 'p', title: '定一下', summary: '试过了', recommendation: '用小图', impact: '晚一天', due_at: '2026-01-20T12:00:00+08:00' }, { id: 'short', title: '短的', recommendation: '用小图' }],
    });
    for (const html of [view({ state: {} }, d), opened(d)]) {
      expect(text(html)).not.toMatch(/关于：|理由|本期重点|建议变了|同时在等|最晚决定|下次核对|undefined|null/);
      expect(html).not.toMatch(/<dd><\/dd>|<p[^>]*><\/p>/);
    }
    const html = view({ state: {} }, d);
    expect(text(item(html, 'data-task="t"'))).toContain('下一步你选一种');
    expect(item(html, 'data-ask="d"')).toContain('aria-label="展开：定一下"');
    expect(item(html, 'data-ask="short"')).not.toContain('aria-expanded');
  });

  it('地址里的 ?task= 指着一件等你的任务：在项目详情里展开、亮一下，滚得过去', () => {
    const html = render(<ProjectDetail />, full, { search: '?project=-&task=loose-domain' });
    expect(html).toMatch(/<li class="db-need ds-ask is-target is-open is-full" data-task="loose-domain" id="task-loose-domain" tabindex="-1">/);
    expect(text(item(html, 'data-task="loose-domain"'))).toContain('最晚决定2026-01-28，估的业务截止2026-01-30');
    expect(html).toContain('?view=tasks&amp;task=loose-domain"');
  });

  it('待阅的汇报合成一行、不计数；按项目看时只算这个项目的', () => {
    const html = view();
    expect(html).not.toContain('data-ask="pg_r1"');
    expect(all(html, /还有 (\d+) 份汇报待阅/g)).toEqual(['2']);
    expect(rows(html)).toBe(3);
    const one = view({ search: '?view=decisions&project=photo-archive' });
    expect(all(one, /还有 (\d+) 份汇报待阅/g)).toEqual(['1']);
    expect(one).toContain('href="/p/pg_r1"');
  });

  it('没有页面可去的写「在和 Agent 的对话里告诉它」；那一页已经批过的说明在等 Agent 更新', () => {
    const none = item(view({ state: {} }), 'data-ask="dc-storage"');
    expect(none).toContain('在和 Agent 的对话里告诉它');
    expect(none).not.toContain('去处理');
    const reviewed = view({ state: { refs: { 'photo-storage': { ...REFS['photo-storage']!, status: 'reviewed' } } } });
    // 不算在件数里，收在下面
    expect(reviewed.indexOf('你已处理，等 Agent 更新')).toBeLessThan(reviewed.indexOf('data-ask="dc-storage"'));
    const done = item(reviewed, 'data-ask="dc-storage"');
    expect(done).toContain('已处理');
    expect(done).toContain('你已经处理过，等 Agent 更新');
    expect(done).not.toContain('去处理');
  });

  it('已了结的收在下面，不算数；都没有时一句话', () => {
    const html = view();
    const fold = html.slice(html.indexOf('ds-fold'));
    expect(fold).toContain('data-closed="dc-font"');
    expect(fold).toContain('已定');
    expect(render(<DecisionsView />, empty)).toContain('现在没有等你定的事');
  });
});

describe('日程', () => {
  it('四块：今天的日程、承诺、在等、效果验证', () => {
    const html = render(<ScheduleView />, full);
    expect(all(html, /<section class="db-block" aria-label="([^"]+)"/g)).toEqual(['日程', '本人承诺', '在等', '效果验证']);
    expect(html.indexOf('aria-label="今天"')).toBeLessThan(html.indexOf('data-agenda="ag-1"'));
    expect(item(html, 'data-agenda="ag-1"')).toContain('15:00–15:30');
    expect(item(html, 'data-agenda="ag-2"')).toContain('10:00');
    expect(item(html, 'data-commitment="cm-1"')).toContain('16 天后截止');
    expect(html).toContain('data-task="garden-probe"');
  });

  it('跨天、进行中的排在今天；过去的收起；今天没有时说一声', () => {
    const d = snapshot({
      ...EMPTY,
      agenda: [
        { id: 'trip', title: '旅行', starts_at: '2026-01-14T08:00:00+08:00', ends_at: '2026-01-16T20:00:00+08:00' },
        { id: 'old', title: '以前的', starts_at: '2026-01-14T23:30:00+08:00' },
      ],
    });
    const html = render(<ScheduleView />, d);
    expect(html.indexOf('aria-label="今天"')).toBeLessThan(html.indexOf('data-agenda="trip"'));
    const trip = item(html, 'data-agenda="trip"');
    expect(trip).toContain('昨天 08:00 – 明天 20:00');
    expect(trip).toContain('进行中');
    expect(html).toMatch(/<details class="ds-fold"><summary>[\s\S]*?过去的<span class="n">1<\/span>/);
    expect(text(item(html, 'data-agenda="old"'))).toContain('昨天 23:30');
    const next = render(<ScheduleView />, d, { now: new Date('2026-01-17T10:00:00+08:00') });
    expect(next).toContain('今天没有日程');
  });

  it('承诺逾期的在最前，用逾期的样子', () => {
    const d = snapshot({
      ...EMPTY,
      commitments: [
        { id: 'a', title: '以后的', due_at: '2026-01-20T10:00:00+08:00' },
        { id: 'b', title: '过了的', due_at: '2026-01-13T10:00:00+08:00' },
      ],
    });
    const html = render(<ScheduleView />, d);
    expect(all(html, / data-commitment="([^"]+)"/g)).toEqual(['b', 'a']);
    expect(item(html, 'data-commitment="b"')).toMatch(/db-due over"[^>]*>已逾期 2 天/);
  });
});

describe('自动代办', () => {
  it('写明对象、依据、证据；没写依据的标出来并数出几件', () => {
    const d = snapshot({ actions: [...(full.actions as object[]), { id: 'ac-2', title: '挪了几个文件' }] });
    const html = render(<ActionsView />, d);
    const a = text(item(html, 'data-action="ac-1"'));
    expect(a).toContain('对象《换主题的几个坑》下的提问');
    expect(a).toContain('依据你允许助手回答博客上的使用问题');
    expect(a).toContain('留言原文');
    expect(item(html, 'data-action="ac-2"')).toContain('没写依据');
    expect(html).toContain('其中 1 件没写。');
    expect(all(html, /<section class="ds-group" aria-label="([^"]+)"/g)).toEqual(['回复留言', '其他']);
  });

  it('按类型筛选；多的先列 20 条', () => {
    const html = render(<ActionsView />, big, { search: `?view=actions&kind=${encodeURIComponent('其他')}` });
    expect(all(html, /<section class="ds-group" aria-label="([^"]+)"/g)).toEqual(['其他']);
    expect(html).toMatch(/aria-pressed="true">其他<span class="n">7<\/span>/);
    const none = render(<ActionsView />, big, { search: '?view=actions&kind=nope' });
    expect(text(none)).toContain('没有符合条件的自动代办：类型是nope。清除筛选');
    const many = snapshot({ ...EMPTY, actions: Array.from({ length: 25 }, (_, i) => ({ id: `x${i}`, title: 'x' })) });
    const list = render(<ActionsView />, many);
    expect(all(list, / data-action="([^"]+)"/g)).toHaveLength(20);
    expect(list).toContain('再看 5 条');
  });
});

describe('资料', () => {
  it('按项目归拢，写明出处和在哪个网站；历史报告链到完整列表', () => {
    const html = render(<MaterialsView />, full);
    const blog = html.slice(html.indexOf('aria-label="博客改版"'));
    expect(blog).toMatch(/href="https:\/\/example.com\/blog\/toc" target="_blank" rel="noreferrer noopener">截图对比/);
    expect(blog).toContain('任务「修手机上的目录遮挡」的证据');
    expect(blog).toContain('example.com');
    expect(html).toContain('aria-label="历史报告"');
    expect(html).toContain('href="/s/sp_1?type=report"');
  });

  it('历史报告最多列 20 份，每份链到页面、写待阅还是已阅', () => {
    const report = (i: number): PageListItemDTO => ({
      id: `pg_${i}`,
      slug: null,
      title: `汇报 ${i}`,
      summary: '做完了',
      status: i === 0 ? 'pending' : 'collected',
      version: 1,
      folderId: null,
      path: '/',
      requiredCount: 0,
      keyName: null,
      updatedAt: '2026-01-14T16:30:00.000Z',
      type: 'report',
    });
    const html = render(<ReportList items={Array.from({ length: 23 }, (_, i) => report(i))} />, empty);
    expect(all(html, / data-report="([^"]+)"/g)).toHaveLength(20);
    expect(item(html, 'data-report="pg_0"')).toMatch(/href="\/p\/pg_0"[\s\S]*待阅[\s\S]*今天 00:30/);
    expect(render(<ReportList items={[]} />, empty)).toContain('还没有汇报');
  });
});

describe('系统状态', () => {
  it('正常时简短：核对时间、一句话，没有问题列表', () => {
    const html = render(<HealthView />, empty);
    expect(html).toContain('2 分钟前核对');
    expect(html).toContain('没有发现问题');
    expect(html).toContain('各块用的都是最新内容');
    expect(html).not.toContain('ds-issues');
  });

  it('超过 15 分钟没核对写明多久，这时不说内容是最新的', () => {
    const html = render(<HealthView />, empty, { state: { checkedAt: '2026-01-15T01:44:00.000Z' } });
    expect(html).toContain('已经 16 分钟没有核对，内容可能过时');
    expect(html).not.toContain('最新内容');
  });

  it('不正常时：有问题的来源在前，写明影响哪几块、上次成功时间和原因；用着旧内容的写出来', () => {
    const html = render(<HealthView />, big, { state: { fallback: { agenda: { checkedAt: '2026-01-14T15:00:00.000Z', source: '日历' } } } });
    expect(all(html, / data-source="([^"]+)"/g)).toEqual(['calendar', 'stats', 'tasks']);
    const cal = text(item(html, 'data-source="calendar"'));
    expect(cal).toContain('有问题');
    expect(cal).toContain('负责承诺、日程');
    expect(cal).toContain('连接超时');
    expect(cal).toContain('承诺可能不全；日程用的是昨天 23:00 核对的旧内容');
    expect(cal).toContain('上次成功 昨天 23:00');
    expect(text(item(html, 'data-source="tasks"'))).toContain('上次成功 2 分钟前');
    expect(html).toContain('日历接口从昨晚 23:10 起一直超时');
    expect(html).toContain('日程现在用的是上次取到的旧内容');
    expect(text(html)).toContain('今天核对次数118');
  });

  it('指向不存在的项目、任务的写出几条', () => {
    const d = snapshot({ ...EMPTY, tasks: [{ id: 't', project_id: 'gone', title: 'x', state: 'running', blocked_by: ['nope'] }] });
    const html = render(<HealthView />, d);
    expect(html).toContain('有 1 条写的项目不在清单里');
    expect(html).toContain('有 1 条提到的任务不在清单里');
  });
});

describe('项目详情', () => {
  const view = (project: string, o: ValueOptions = {}, d = full) => render(<ProjectDetail />, d, { search: `?project=${project}`, ...o });

  it('现状和下一步在最上面，然后依次是等你定的、任务、承诺、动态、资料；有事项页时给链接', () => {
    const html = view('photo-archive', { state: { refs: REFS } });
    const order = ['aria-label="现状"', 'aria-label="下一步"', 'aria-label="等你定的事"', 'aria-label="任务"', 'aria-label="本人承诺"', 'aria-label="动态"', 'aria-label="资料"'].map((s) => html.indexOf(s));
    expect(order.every((x) => x > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toMatch(/href="\/p\/pg_item"[^>]*>打开事项页/);
    expect(html).toContain('抽查 200 张都能打开');
    expect(all(html, / data-event="([^"]+)"/g)).toEqual(['ev-4', 'ev-3']);
    expect(view('garden-sensor')).not.toContain('打开事项页');
  });

  it('任务按状态分组，做完的收起；等你的在上面列过，不再列一遍', () => {
    const d = snapshot({
      ...EMPTY,
      projects: [{ id: 'p', name: '项目' }],
      tasks: [
        { id: 'run', project_id: 'p', title: '在做的', state: 'running' },
        { id: 'you', project_id: 'p', title: '等你的', state: 'needs_you' },
        { id: 'asked', project_id: 'p', title: '有待决定的', state: 'needs_you' },
        { id: 'stuck', project_id: 'p', title: '卡住的', state: 'discovered', blocked_by: ['run'] },
        { id: 'todo', project_id: 'p', title: '没开始的', state: 'discovered' },
        { id: 'done', project_id: 'p', title: '做完的', state: 'done' },
      ],
      decisions: [{ id: 'd', project_id: 'p', task_id: 'asked', title: '定一下' }],
    });
    const html = view('p', {}, d);
    expect(all(html, /<section class="ds-group" aria-label="([^"]+)"/g)).toEqual(['在做', '等你', '受阻、在等', '还没开始']);
    expect(html).toContain('等你定的事<span class="n">2</span>');
    expect(all(html, / data-task="([^"]+)"/g)).toEqual(['you', 'run', 'asked', 'stuck', 'todo', 'done']);
    expect(text(html)).toContain('等你2 件，在上面「等你定的事」里');
    expect(html.indexOf('ds-fold')).toBeLessThan(html.indexOf('data-task="done"'));
    expect(view('p', { search: '?project=p&task=done' }, d)).toContain('<details class="ds-fold" open="">');
  });

  it('独立事项用「-」；找不到的项目给回概览的链接', () => {
    const loose = view('-');
    expect(loose).toContain('<h2>独立事项</h2>');
    expect(loose).toContain('data-task="loose-domain"');
    const gone = view('nope');
    expect(gone).toContain('没有找到这个项目');
    expect(gone).toContain('href="/s/sp_1/dashboard/work-progress?view=overview"');
  });

  it('动态先列最近 8 条，更早的点了再看', () => {
    const html = view('p1', {}, big);
    expect(buildModel(big).byId.get('p1')!.events.length).toBeGreaterThan(8);
    expect(all(html, / data-event="([^"]+)"/g)).toHaveLength(8);
    expect(html).toMatch(/<button[^>]*>看更早的<\/button>/);
  });
});
