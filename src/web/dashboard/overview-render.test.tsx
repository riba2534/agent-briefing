/** 工作台的概览和页面骨架：静态渲染后看结构和文字。 */
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { FULL_SNAPSHOT } from '../../shared/dashboard/fixture';
import type { DashboardData } from '../../shared/dashboard/types';
import { normalizeSnapshot } from '../../shared/dashboard/validate';
import { ApiRequestError } from '../api';
import type { DashboardState } from './context';

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));

const { DashboardView, NoDashboard } = await import('./DashboardPage');

type Json = Record<string, any>;
const NOW = new Date('2026-01-15T02:03:00.000Z'); // 北京时间 10:03
const EMPTY: Json = { schema_version: 1, projects: [], tasks: [], events: [], decisions: [], commitments: [], agenda: [], actions: [], health: { state: 'ok', issues: [] } };
const full = (): Json => structuredClone(FULL_SNAPSHOT) as Json;

function state(raw: unknown, over: Partial<DashboardState> = {}): DashboardState {
  return {
    slug: 'work-progress',
    revision: 3,
    checkedAt: '2026-01-15T02:00:00.000Z',
    updatedAt: '2026-01-15T01:55:00.000Z',
    data: normalizeSnapshot(raw) as DashboardData,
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
}

function render(s: DashboardState, { now = NOW, error = null as unknown, search = '' } = {}): string {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[`/s/sp_1/dashboard/work-progress${search}`]}>
      <DashboardView spaceId="sp_1" state={s} now={now} error={error} onRefresh={() => {}} onMarkRead={async () => {}} />
    </MemoryRouter>,
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, '');
/** 从 marker 到下一个 end 之间的一段。 */
const cut = (html: string, marker: string, end: string) => html.slice(html.indexOf(marker), html.indexOf(end, html.indexOf(marker)));
const REFS: DashboardState['refs'] = { 'photo-storage': { id: 'pg_storage', slug: null, title: '旧硬盘', type: 'plan', status: 'pending' } };

describe('概览：一句话和等你定的事', () => {
  it('几件等你定、在做、受阻、在等', () => {
    const says = cut(render(state(FULL_SNAPSHOT)), '<p class="db-says"', '</p>');
    expect(text(says)).toBe('2 件等你定，2 件在做，1 件受阻，1 件在等');
    expect(says).toContain('mark needs');
  });

  it('为 0 的不强调：没有等你定的说一句，受阻、等外部不提；没有琥珀点', () => {
    const raw = full();
    raw.decisions = [];
    raw.tasks = raw.tasks.filter((t: Json) => t.id === 'photo-copy');
    const html = render(state(raw));
    const says = cut(html, '<p class="db-says"', '</p>');
    expect(text(says)).toBe('没有等你定的事，1 件在做');
    expect(says).not.toContain('mark needs');
    expect(html).not.toContain('db-need"');
  });

  it('写建议、影响、截止，去原来的批阅页处理；快到期的在前；没有页面的任务说在哪里答复', () => {
    const raw = full();
    Object.assign(raw.tasks.find((t: Json) => t.id === 'loose-domain'), { due_at: '2026-01-16T09:00:00+08:00', due_precision: 'minute' });
    const needs = cut(render(state(raw, { refs: REFS })), 'aria-label="等你定的事"', '</section>');
    expect(needs.indexOf('给旧域名续费')).toBeLessThan(needs.indexOf('旧硬盘上的照片要不要删'));
    expect(needs).toContain('明天 09:00 截止');
    expect(needs).toContain('先留一个月，确认新硬盘没问题再删。');
    expect(needs).toContain('新硬盘要是坏了就没有第二份');
    expect(needs).toMatch(/href="\/p\/pg_storage"[^>]*>去处理</);
    expect(cut(needs, 'data-task="loose-domain"', '</li>')).toContain('在和 Agent 的对话里告诉它');
  });

  it('标题是原问题，另写关于哪件事；重点、两个截止都标出来，早的在前；建议变过的标出来，后面跟着理由', () => {
    const ask = cut(render(state(FULL_SNAPSHOT, { refs: REFS })), 'data-ask="dc-storage"', '</li>');
    expect(ask).toContain('<h3>旧硬盘上的照片要不要删</h3>');
    expect(text(ask)).toContain('关于：清理旧硬盘');
    expect(text(ask)).toContain('本期重点预计 4 天内要定5 天后截止');
    expect(text(ask)).toMatch(/建议建议变了先留一个月，确认新硬盘没问题再删。理由抽查时有 3 个文件读得很慢/);
    expect(ask.indexOf('理由')).toBeLessThan(ask.indexOf('影响'));
    // 对照要展开才有
    expect(ask).not.toContain('核对完总数就删');
  });

  it('那一页已经批过：不再算等你定，数字、列表、项目里都没有它', () => {
    const html = render(state(FULL_SNAPSHOT, { refs: { 'photo-storage': { ...REFS['photo-storage']!, status: 'reviewed' } } }));
    expect(text(cut(html, '<p class="db-says"', '</p>'))).toMatch(/^1 件等你定/);
    expect(html).not.toContain('旧硬盘上的照片要不要删');
    expect(cut(html, 'data-lead="blocked"', '</article>')).toContain('家庭照片归档');
  });

  it('没写现状、只剩一件你已经处理过的：说在等 Agent 更新，不说没有要做的事', () => {
    const raw = { ...EMPTY, projects: [{ id: 'p', name: '慢慢来' }], decisions: [{ id: 'd', project_id: 'p', title: '定一下', page: 'photo-storage' }] };
    const html = text(render(state(raw, { refs: { 'photo-storage': { ...REFS['photo-storage']!, status: 'reviewed' } } })));
    expect(html).toContain('你已处理，等 Agent 更新');
    expect(html).not.toContain('没有要做的事');
  });

  it('页面解析不到时不给死链接，说在对话里告诉 Agent；待批的方案也列，汇报不列', () => {
    const s = state(FULL_SNAPSHOT, {
      pending: [
        { id: 'pg_plan', slug: null, title: '换增量备份', type: 'plan', item: null, approval: null },
        { id: 'pg_rep', slug: null, title: '本周汇报', type: 'report', item: null, approval: null },
      ],
    });
    const html = render(s);
    expect(html).toContain('在和 Agent 的对话里告诉它');
    expect(html).toMatch(/href="\/p\/pg_plan"[^>]*>去处理</);
    expect(html).not.toContain('本周汇报');
    expect(text(cut(html, '<p class="db-says"', '</p>'))).toMatch(/^3 件等你定/);
  });

  it('待决定的来源取不到：哪怕一件没有，也说明可能不全', () => {
    const raw = structuredClone(EMPTY);
    raw.health = { state: 'error', issues: [], sources: [{ id: 'd', label: '决定清单', state: 'error', sections: ['decisions'] }] };
    const html = render(state(raw));
    expect(html).toContain('决定清单暂时取不到，这里可能不全');
    expect(html).toContain('目前没有看到等你定的事');
  });
});

describe('概览：事情多的时候', () => {
  const many = (n: number): Json => {
    const raw = full();
    raw.decisions = Array.from({ length: n }, (_, i) => ({ id: `d${i}`, project_id: 'photo-archive', title: `要定的 ${i}`, state: 'open', recommendation: `建议 ${i}`, impact: `影响 ${i}` }));
    raw.tasks = raw.tasks.filter((t: Json) => t.state !== 'needs_you');
    return raw;
  };
  const needs = (html: string) => cut(html, 'aria-label="等你定的事"', '</section>');

  it('一两件时摊开；再多压成一行一件，只列三件，建议和影响都还在；「看全部」写明还有几件', () => {
    const two = needs(render(state(many(2))));
    expect([...two.matchAll(/class="db-need is-kept"/g)]).toHaveLength(2);
    expect(two).not.toContain('is-line');
    expect(two).not.toContain('看全部');
    const lots = needs(render(state(many(15))));
    expect([...lots.matchAll(/class="db-need is-line"/g)]).toHaveLength(3);
    for (const i of [0, 1, 2]) expect(text(lots)).toMatch(new RegExp(`建议 ${i}.*影响 ${i}`));
    // 手机上只列一件，另写一句
    expect(text(cut(lots, 'db-more-needs', '</li>'))).toContain('还有 12 件等你定，看全部');
    expect(text(cut(lots, 'db-more-phone', '</li>'))).toContain('还有 14 件等你定，看全部');
    expect([...lots.matchAll(/aria-expanded="false" aria-label="建议和影响：/g)]).toHaveLength(3);
  });

  it('没列出来的里有截止的写几件；已逾期、快到期的点名件数，两个截止里有一个是就算；手机上另算', () => {
    const raw = many(8);
    Object.assign(raw.decisions[0], { priority_rank: 1, due_at: '2026-01-15T12:00:00+08:00' });
    Object.assign(raw.decisions[1], { priority_rank: 2, due_at: '2026-01-13T12:00:00+08:00' });
    Object.assign(raw.decisions[2], { priority_rank: 3 });
    Object.assign(raw.decisions[3], { priority_rank: 4, decision_due_at: '2026-01-14T12:00:00+08:00', due_at: '2026-02-20T12:00:00+08:00' });
    Object.assign(raw.decisions[4], { priority_rank: 5, due_at: '2026-01-16T09:00:00+08:00' });
    Object.assign(raw.decisions[5], { priority_rank: 6, due_at: '2026-01-25T09:00:00+08:00' });
    const html = needs(render(state(raw)));
    const rest = cut(html, 'db-more-needs', '</li>');
    expect(text(rest)).toContain('还有 5 件等你定，其中 3 件有截止（1 件已逾期、1 件快到期），看全部');
    expect(rest).toMatch(/db-due over"[^>]*>1 件已逾期/);
    expect(rest).toMatch(/db-due soon"[^>]*>1 件快到期/);
    expect(text(cut(html, 'db-more-phone', '</li>'))).toContain('还有 7 件等你定，其中 4 件有截止（2 件已逾期、1 件快到期），看全部');
  });

  it('没有更多可看的那一件（只有标题和去处）标出来，手机以外不给展开按钮', () => {
    const plans = ['a', 'b', 'c'].map((x) => ({ id: `pg_${x}`, slug: null, title: `方案 ${x}`, type: 'plan' as const, item: null, approval: null }));
    const html = needs(render(state(EMPTY, { pending: plans })));
    expect([...html.matchAll(/class="db-need is-line is-bare"/g)]).toHaveLength(3);
    // 有建议的、只能在对话里答复的，点开都有内容
    expect(needs(render(state(many(3))))).not.toContain('is-bare');
    expect(needs(render(state({ ...EMPTY, decisions: ['a', 'b', 'c'].map((id) => ({ id, title: id, state: 'open' })) })))).not.toContain('is-bare');
  });

  it('待决定没写截止、写了是哪件任务：用任务的截止来排，也写出来', () => {
    const raw = many(4);
    raw.tasks.push({ id: 'soon', project_id: 'photo-archive', title: '等你选一种', state: 'needs_you', due_at: '2026-01-15T18:00:00+08:00' });
    raw.decisions[3].task_id = 'soon';
    const html = needs(render(state(raw)));
    expect(html.indexOf('要定的 3')).toBeLessThan(html.indexOf('要定的 0'));
    expect(html).toContain('今天 18:00 截止');
  });

  it('受阻的点名是哪几个项目，链接到项目；三个以上写一共几个；没有受阻的不提', () => {
    const raw = full();
    const stuck = (html: string) => cut(html, '<p class="db-stuck"', '</p>');
    expect(text(stuck(render(state(raw))))).toBe('受阻家庭照片归档');
    expect(stuck(render(state(raw)))).toContain('?project=photo-archive"');
    raw.projects = Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, name: `项目${i}` }));
    raw.tasks = raw.projects.map((p: Json) => ({ id: `t-${p.id}`, project_id: p.id, title: '卡着的', state: 'running', blocked_by: ['nosuch'] }));
    expect(text(stuck(render(state(raw))))).toBe('受阻项目0项目1项目2等 5 个项目');
    raw.tasks = [];
    expect(render(state(raw))).not.toContain('db-stuck');
  });

  it('一个项目等你定的很多：受阻的、在做的、在等的仍各占一行，剩下的写件数', () => {
    const raw = many(6);
    raw.tasks = ['running', 'running', 'waiting'].map((s, i) => ({ id: `t${i}`, project_id: 'photo-archive', title: `手上的 ${i}`, state: s }));
    raw.tasks.push({ id: 'b', project_id: 'photo-archive', title: '卡着的', state: 'running', blocked_by: ['t0'] });
    const photo = cut(render(state(raw)), 'data-lead="needs_you"', '</article>');
    const rows = [...photo.matchAll(/class="db-work"/g)];
    expect(rows).toHaveLength(4);
    for (const title of ['要定的 0', '卡着的', '手上的 0', '手上的 2']) expect(photo).toContain(title);
    expect(photo).toMatch(/还有 6 件/);
  });

  it('尾行里估的时间过了不说成逾期', () => {
    const raw = many(6);
    for (const d of raw.decisions) delete d.due_at;
    Object.assign(raw.decisions[4], { priority_rank: 5, due_at: '2026-01-13T09:00:00+08:00', due_basis: 'estimated' });
    Object.assign(raw.decisions[5], { priority_rank: 6, due_at: '2026-01-13T09:00:00+08:00' });
    for (const i of [0, 1, 2, 3]) raw.decisions[i].priority_rank = i + 1;
    expect(text(cut(needs(render(state(raw))), 'db-more-needs', '</li>'))).toContain('还有 3 件等你定，其中 2 件有截止（1 件已逾期、1 件已过预计的时间），看全部');
  });

  it('项目卡片一行只写一个截止：来源写明、已经逾期的优先，不被更早的「预计」盖住', () => {
    const raw = many(1);
    raw.tasks = [{ id: 'pay', project_id: 'photo-archive', title: '续费', state: 'needs_you', decision_due_at: '2026-01-10T10:00:00+08:00', decision_due_basis: 'estimated', due_at: '2026-01-13T10:00:00+08:00' }];
    const row = cut(render(state(raw)).split('data-lead="needs_you"')[1]!, '续费</a>', '</li>');
    expect(text(row)).toContain('已逾期 2 天');
    expect(text(row)).not.toContain('预计');
  });

  it('等你定的先后和待决定页一样：快到期的任务不会排到没有截止的待决定后面', () => {
    const raw = many(5);
    for (const d of raw.decisions) delete d.due_at;
    raw.tasks = [{ id: 'pay', project_id: 'photo-archive', title: '续费', state: 'needs_you', due_at: '2026-01-15T18:00:00+08:00' }];
    const photo = cut(render(state(raw)), 'data-lead="needs_you"', '</article>');
    expect(photo.indexOf('续费')).toBeGreaterThan(-1);
    expect(photo.indexOf('续费')).toBeLessThan(photo.indexOf('要定的 0'));
  });

  it('项目超过五个：单栏时先不列的标出来，没动作的也算在内；五个以内没有「还有」', () => {
    const raw = full();
    raw.projects = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: `项目${i}` }));
    raw.decisions = [];
    raw.tasks = raw.projects.slice(0, 3).map((p: Json) => ({ id: `t-${p.id}`, project_id: p.id, title: '做着的', state: 'running' }));
    const html = render(state(raw));
    expect(html).toContain('还有 3 个项目');
    expect([...html.matchAll(/is-extra/g)]).toHaveLength(3);
    raw.projects = raw.projects.slice(0, 5);
    expect(render(state(raw))).not.toMatch(/is-extra|个项目<\/button>/);
  });

  it('先是等你定的，再是项目，最后是变化：读屏和 Tab 的顺序和单栏时看到的一样', () => {
    const html = render(state(FULL_SNAPSHOT));
    const at = ['class="db-lead ', 'aria-label="项目"', 'aria-label="独立事项"', 'id="changes"'].map((x) => html.indexOf(x));
    expect(at.every((x) => x > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
});

describe('概览：项目', () => {
  it('名字、阶段、现在怎样、下一步、谁在做什么、卡在哪、最近一条动态', () => {
    const html = render(state(FULL_SNAPSHOT));
    const photo = cut(html, 'data-lead="needs_you"', '</article>');
    expect(photo).toContain('家庭照片归档');
    expect(photo).toContain('>迁移<');
    expect(photo).toContain('抽查 200 张都能打开');
    expect(photo).toContain('搬 2020 年之后的');
    expect(text(photo)).toContain('受阻核对照片总数属于「归档 2020 年以后的照片」要等「搬 2020–2023 年的照片」做完');
    expect(text(photo)).toContain('在做搬 2020–2023 年的照片属于「归档 2020 年以后的照片」整理助手');
    expect(text(photo)).toContain('23 分钟前 2020 年的照片搬完');
    const garden = cut(html, 'data-lead="waiting"', '</article>');
    expect(garden).toContain('等卖家发货，预计 1 月 18 日到');
  });

  it('等你 › 受阻 › 在做 › 在等排好；没动作的压成一行，不占一张卡片', () => {
    const raw = full();
    raw.projects.unshift({ id: 'idle', name: '周末木工', stage: '构思', summary: '还没开始。' });
    raw.tasks.push({ id: 'k1', project_id: 'garden-sensor', title: '换支架', state: 'discovered', blocked_by: ['garden-probe'] });
    const html = render(state(raw));
    expect([...html.matchAll(/data-lead="([a-z_]+)"/g)].map((m) => m[1])).toEqual(['needs_you', 'blocked', 'active']);
    const quiet = cut(html, 'class="db-quiet', '</ul>');
    expect(quiet).toContain('周末木工');
    expect(quiet).toContain('还没开始。');
  });

  it('一份写明是哪件事的；只当标题的那件事不列、不计数；在等的写明等谁', () => {
    const html = render(state(FULL_SNAPSHOT));
    const photo = cut(html, 'data-lead="needs_you"', '</article>');
    expect([...photo.matchAll(/<span class="db-work-of">([^<]+)</g)].map((m) => m[1])).toEqual(['属于「归档 2020 年以后的照片」', '属于「归档 2020 年以后的照片」']);
    expect(photo).not.toContain('task=photo-recent');
    expect(text(cut(html, 'data-lead="waiting"', '</article>'))).toContain('等别人更换湿度探头');
  });

  it('没动作、没写现状的项目：还没开始和已暂停的分开说', () => {
    const raw = { ...EMPTY, projects: [{ id: 'p', name: '慢慢来' }], tasks: [{ id: 'a', state: 'paused' }, { id: 'b', state: 'paused' }, { id: 'c', state: 'discovered' }].map((t) => ({ ...t, project_id: 'p', title: t.id })) };
    expect(text(render(state(raw)))).toContain('1 件还没开始，2 件已暂停');
    raw.tasks = raw.tasks.slice(0, 2);
    expect(text(render(state(raw)))).not.toContain('还没开始');
  });

  it('任务多时只列几行，其余写件数、链接到项目；没列出来的状态写各有几件', () => {
    const raw = full();
    raw.decisions = [];
    raw.tasks = Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, project_id: 'photo-archive', title: `任务 ${i}`, state: i < 6 ? 'running' : 'done' }));
    const photo = cut(render(state(raw)), 'data-lead="active"', '</article>');
    expect([...photo.matchAll(/class="db-work"/g)]).toHaveLength(4);
    expect(photo).toMatch(/\?project=photo-archive"[^>]*>还有 2 件/);
    expect(photo).toContain('已完成 1 件');
  });

  it('只有独立事项：单独一组；没有项目就说一句', () => {
    const raw = { ...structuredClone(EMPTY), tasks: full().tasks.filter((t: Json) => t.project_id === null) };
    const html = render(state(raw));
    expect(html).toContain('还没有项目。');
    expect(cut(html, 'aria-label="独立事项"', '</section>')).toContain('给旧域名续费');
    expect(html).not.toContain('data-lead');
  });

  it('独立的只有日程时不单列一组空的', () => {
    const raw = full();
    raw.tasks = raw.tasks.filter((t: Json) => t.project_id !== null);
    expect(render(state(raw))).not.toContain('aria-label="独立事项"');
  });

  it('全空：每一块一句话，不出错', () => {
    const html = render(state(EMPTY));
    expect(text(html)).toContain('没有等你定的事，没有正在做的');
    expect(html).toContain('还没有动态。');
  });

  it('来源取不到、用的是上次好的内容：写明是什么时候的', () => {
    const html = render(state(FULL_SNAPSHOT, { fallback: { tasks: { checkedAt: '2026-01-15T00:00:00.000Z', source: '任务清单' } } }));
    expect(html).toContain('任务清单暂时取不到');
    expect(html).toContain('今天 08:00');
  });
});

describe('概览：最近的变化', () => {
  it('看过之后变的排在前面，分出「上次看到这里」；同一件事只列一次', () => {
    const s = state(FULL_SNAPSHOT, { read: { revision: 1, at: '2026-01-15T00:48:00.000Z' }, unread: { events: ['ev-5'], tasks: ['blog-toc', 'loose-domain'] } });
    const html = render(s);
    expect(html).toContain('上次看过之后有 2 处变化');
    const list = cut(html, 'id="changes"', '</ol>');
    expect(list).toContain('上次看过之后<span class="n">2</span>');
    const seen = list.indexOf('上次看到这里');
    expect(list.indexOf('目录在横屏时仍挡住标题')).toBeLessThan(seen);
    expect(list.indexOf('给旧域名续费')).toBeLessThan(seen);
    expect(list.indexOf('2020 年的照片搬完')).toBeGreaterThan(seen);
    expect([...list.matchAll(/is-new/g)]).toHaveLength(2);
    expect([...list.matchAll(/目录在横屏时仍挡住标题/g)]).toHaveLength(1);
  });

  it('旧动态提到的任务已经不在清单里就去项目，项目也不在就去独立事项', () => {
    const raw = full();
    raw.tasks = raw.tasks.filter((t: Json) => t.id !== 'photo-copy' && t.id !== 'garden-probe');
    raw.projects = raw.projects.filter((p: Json) => p.id !== 'garden-sensor');
    const list = cut(render(state(raw)), 'id="changes"', '</ol>');
    const link = (title: string) => new RegExp(`href="([^"]+)"[^>]*>${title}<`).exec(list)![1];
    expect(link('目录在横屏时仍挡住标题')).toContain('?view=tasks&amp;task=blog-toc');
    expect(link('2020 年的照片搬完')).toMatch(/\?project=photo-archive$/);
    expect(link('湿度探头已下单')).toMatch(/\?project=-$/);
  });

  it('续办、取消、重开说得出来，一份的变化带上那件事的标题；没写上次成果的只说现在的状态', () => {
    const raw = full();
    const task = (id: string) => raw.tasks.find((t: Json) => t.id === id);
    Object.assign(task('photo-verify'), { state: 'canceled', summary: '不用数了。', blocked_by: [] });
    Object.assign(task('blog-home'), { state: 'running', summary: '首页再改一版。', updated_at: '2026-01-15T09:58:00+08:00' });
    const changes = (unread: DashboardState['unread']) => cut(render(state(raw, { unread })), 'id="changes"', '</ol>');
    const row = (html: string, title: string) => text(html.split('<li class="db-change').find((x) => x.includes(title))!);
    const html = changes({ tasks: ['photo-copy', 'photo-verify', 'blog-home'] });
    expect(row(html, '搬 2020–2023 年的照片')).toMatch(/又在做.*搬 2020–2023 年的照片属于「归档 2020 年以后的照片」上次交的2020 年的 1,204 张已搬完，抽查都能打开。已搬 3 个文件夹，还剩 5 个。/);
    expect(row(html, '核对照片总数')).toMatch(/已取消.*核对照片总数属于「归档 2020 年以后的照片」不用数了。/);
    // 做完又重开、没写上次成果：不猜，只说现在在做
    expect(row(html, '新首页')).toMatch(/在做.*新首页首页再改一版。/);
    expect(row(html, '新首页')).not.toMatch(/又在做|上次交的/);
  });

  it('同一件事只列它的动态：交付以后又接着做、已经取消的，在那条动态上补一句；看过的旧动态不补', () => {
    const raw = full();
    raw.events.unshift({ id: 'ev-6', project_id: 'photo-archive', task_id: 'photo-copy', kind: 'result', at: '2026-01-15T09:59:00+08:00', title: '第一批交了' });
    raw.tasks.find((t: Json) => t.id === 'blog-toc').state = 'canceled';
    const changes = (unread: DashboardState['unread']) => text(cut(render(state(raw, { unread })), 'id="changes"', '</ol>'));
    const fresh = changes({ events: ['ev-6', 'ev-5', 'ev-4'], tasks: ['photo-copy', 'blog-toc'] });
    expect(fresh).toContain('第一批交了属于「归档 2020 年以后的照片」现在又在做');
    expect(fresh).toContain('目录在横屏时仍挡住标题现在已取消');
    // 只是进展的那条没说交付，不用补
    expect(fresh).toMatch(/2020 年的照片搬完属于「归档 2020 年以后的照片」共/);
    expect(changes({})).not.toMatch(/现在又在做|现在已取消/);
  });

  it('从没标过已读：只列最近的动态，不标新', () => {
    const html = render(state(FULL_SNAPSHOT));
    expect(cut(html, 'id="changes"', '</ol>')).toContain('最近的变化');
    expect(html).not.toContain('is-new');
    expect(html).not.toContain('上次看到这里');
  });
});

describe('页头、导航和提示', () => {
  it('分块导航：地址可以收藏，待决定带数字，系统状态不正常时带记号；没有模板时没有「自定义」', () => {
    const nav = cut(render(state(FULL_SNAPSHOT)), '<nav class="db-nav"', '</nav>');
    expect([...nav.matchAll(/\?view=([a-z]+)"/g)].map((m) => m[1])).toEqual(['overview', 'tasks', 'timeline', 'decisions', 'schedule', 'actions', 'materials', 'health']);
    expect(nav).toMatch(/<a [^>]*aria-current="page"[^>]*>概览</);
    expect([...nav.matchAll(/aria-current/g)]).toHaveLength(1);
    expect(text(nav)).toContain('待决定2 件等你定');
    expect(nav).toContain('有提醒');
    expect(nav).not.toContain('自定义');
    const calm = cut(render(state(EMPTY)), '<nav class="db-nav"', '</nav>');
    expect(calm).not.toContain('mark');
  });

  it('发布了模板：多一个「自定义」，默认就是它；看项目时导航里露出项目名', () => {
    const s = state(FULL_SNAPSHOT, { template: { version: 2, url: '/api/box/t/view' } });
    expect(render(s)).toMatch(/<a [^>]*aria-current="page"[^>]*>自定义</);
    expect(render(s, { search: '?project=blog-redesign' })).toMatch(/<a [^>]*aria-current="page"[^>]*><span>博客改版</);
  });

  it('超过 15 分钟没核对：写明多久；没到 15 分钟不提', () => {
    expect(render(state(FULL_SNAPSHOT), { now: new Date('2026-01-15T02:23:00.000Z') })).toContain('已经 23 分钟没有核对，内容可能过时');
    expect(render(state(FULL_SNAPSHOT), { now: new Date('2026-01-15T02:15:00.000Z') })).not.toContain('没有核对');
  });

  it('没取到新的：旧内容照常显示，说明是什么时候的，可以重试', () => {
    const html = render(state(FULL_SNAPSHOT), { error: new ApiRequestError(500, null, '服务器出错了') });
    expect(html).toContain('没能取到新的内容，下面是 3 分钟前核对的');
    expect(html).toContain('服务器出错了。会自动重试。');
    expect(html).toContain('现在重试');
    expect(html).toContain('家庭照片归档');
  });

  it('「都看过了」写明不代表同意；页面上没有任何批准、执行类按钮', () => {
    const html = render(state(FULL_SNAPSHOT, { refs: REFS }));
    expect(html).toContain('只记你看到哪里，不代表同意任何事');
    const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]!).trim());
    // 其余是展开、收起：等你定的两件，和三个项目（只有图标）
    expect(buttons).toEqual(['自定义视图', '都看过了', '建议和影响', '详情', '', '', '']);
    expect(text(html)).not.toMatch(/批准|通过|否决|执行/);
  });

  it('快照里的 HTML 原样显示成文字', () => {
    const raw = full();
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    raw.projects[0].name = evil;
    raw.projects[0].summary = evil;
    raw.tasks[0].title = evil;
    raw.decisions[0].recommendation = evil;
    raw.events[0].title = evil;
    const html = render(state(raw));
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('有模板但还没发过快照：说清楚，不给「都看过了」', () => {
    const html = render(state(EMPTY, { revision: 0, checkedAt: null }), { search: '?view=overview' });
    expect(html).toContain('还没有快照');
    expect(html).not.toContain('都看过了');
  });

  it('还没有工作台：Agent 发第一份快照就会出现，给说明文档链接', () => {
    const html = renderToStaticMarkup(<NoDashboard />);
    expect(html).toContain('Agent 发来第一份快照，工作台就会出现在这里');
    expect(html).toContain('href="https://briefing.example.com/agent-guide.md#dashboard"');
  });
});
