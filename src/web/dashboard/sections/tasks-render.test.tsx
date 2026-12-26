/**
 * 一件事分几份交付、在等谁、交付以后有没有效果、和别的项目有关的：静态渲染后看结构和文字。
 * 旧快照（没有这些字段）的样子在 sections-render.test.tsx 里。
 */
import { describe, expect, it } from 'vitest';
import { HealthView } from './HealthView';
import { ProjectDetail } from './ProjectDetail';
import { ScheduleView } from './ScheduleView';
import { TasksView } from './TasksView';
import { TimelineView } from './TimelineView';
import { EMPTY, render, snapshot, type ValueOptions } from './test-fixtures';

type Json = Record<string, any>;
const text = (html: string) => html.replace(/<[^>]+>/g, '');
const all = (html: string, re: RegExp) => [...html.matchAll(re)].map((m) => m[1]!);
/** 从一个 data 属性开始，到下一条（任务、一件事、验证、相关）为止。 */
function item(html: string, attr: string): string {
  const at = html.indexOf(attr);
  expect(at, `找不到 ${attr}`).toBeGreaterThan(-1);
  const next = html.slice(at + attr.length).search(/ data-(task|family|verification|related|ask)="/);
  return next < 0 ? html.slice(at) : html.slice(at, at + attr.length + next);
}
/** 一块（按 aria-label）里的内容。 */
function block(html: string, label: string): string {
  const at = html.indexOf(`aria-label="${label}"`);
  expect(at, `找不到「${label}」这一块`).toBeGreaterThan(-1);
  const end = html.indexOf('<section class="db-block', at);
  return html.slice(at, end < 0 ? undefined : end);
}

const TASKS: Json[] = [
  { id: 'album', project_id: 'photo', title: '做一本家庭相册', state: 'running', summary: '分四份交。', next: '整件事的下一步', last_result: '整件事的成果', evidence: [{ label: '整件事的证据', url: 'https://example.com/album' }], updated_at: '2026-01-15T09:59:00+08:00' },
  {
    id: 'pick',
    parent_id: 'album',
    deliverable_id: 'album/pick',
    project_id: 'photo',
    title: '挑照片',
    state: 'delivered',
    stage: '待验证',
    last_result: '挑出 120 张，按年份排好了。',
    evidence: [{ label: '清单', url: 'https://example.com/pick' }],
    updated_at: '2026-01-14T10:00:00+08:00',
  },
  { id: 'layout', parent_id: 'album', deliverable_id: 'album/layout', project_id: 'photo', title: '排版', state: 'running', stage: '第二稿', summary: '改到第 6 页。' },
  { id: 'cover', parent_id: 'album', project_id: 'photo', title: '选封面', state: 'needs_you', due_at: '2026-01-20T12:00:00+08:00', decision_due_at: '2026-01-16T10:00:00+08:00', decision_due_precision: 'day' },
  { id: 'scan', parent_id: 'album', project_id: 'photo', title: '扫旧照片', state: 'done' },
  { id: 'disk', project_id: 'photo', title: '买新硬盘', state: 'running' },
];
const PROJECTS = [{ id: 'photo', name: '家庭照片归档' }, { id: 'blog', name: '博客改版' }];
const data = (over: Json = {}) => snapshot({ ...EMPTY, projects: PROJECTS, tasks: TASKS, ...over });

describe('任务：一件事和它下面的几份', () => {
  const view = (search = '', o: ValueOptions = {}, d = data()) => render(<TasksView />, d, { search: `?view=tasks${search}`, ...o });

  it('几份列在标题下面，标题写现状和各份的小结，不算一条任务；做完的收在这件事里', () => {
    const html = view();
    const head = item(html, 'data-family="album"');
    expect(text(head)).toContain('做一本家庭相册4 份：1 在做、1 等你、1 已交付、1 已完成分四份交。');
    expect(all(html, / data-task="([^"]+)"/g)).toEqual(['pick', 'layout', 'cover', 'scan', 'disk']);
    expect(html).toContain('任务<span class="n">4</span>');
    expect(html).toMatch(/没做完的<span class="n">4<\/span>/);
    // 做完的那份在这件事的收起段里，不在项目最后
    const fold = html.slice(html.indexOf('ds-fold'));
    expect(html.match(/class="ds-fold"/g)).toHaveLength(1);
    expect(fold.indexOf('data-task="scan"')).toBeLessThan(fold.indexOf('data-task="disk"'));
    // 标题自己的下一步、成果、证据不写在这里，免得当成哪一份的
    expect(html).not.toMatch(/整件事的(下一步|成果|证据)/);
  });

  it('每一份写自己走到哪一步、上次成果、证据；没写的说没写，不拿别处的顶上', () => {
    const html = view();
    const pick = text(item(html, 'data-task="pick"'));
    expect(pick).toContain('已交付待验证挑照片');
    expect(pick).toContain('上次成果挑出 120 张，按年份排好了。');
    expect(pick).toContain('下一步没写');
    expect(pick).toContain('更新2026-01-14 10:00');
    expect(pick).toContain('证据清单');
    const layout = text(item(html, 'data-task="layout"'));
    expect(layout).toContain('在做第二稿排版');
    for (const k of ['上次成果', '下一步', '更新', '证据']) expect(layout, k).toContain(`${k}没写`);
    expect(layout).not.toMatch(/120 张|清单/);
    // 独立的一条没写就不提，和以前一样
    expect(text(item(html, 'data-task="disk"'))).not.toMatch(/上次成果|下一步|证据/);
  });

  it('两个截止都写，早的在前；展开写全', () => {
    const cover = text(item(view(), 'data-task="cover"'));
    expect(cover).toContain('明天要定5 天后截止');
    expect(cover).toContain('最晚决定2026-01-16业务截止2026-01-20 12:00');
  });

  it('筛选、搜索后符合条件的几份仍带着标题；搜标题找得到下面的几份；筛掉几份时说明列出几份', () => {
    const picked = view('&state=delivered');
    expect(all(picked, / data-task="([^"]+)"/g)).toEqual(['pick']);
    expect(text(item(picked, 'data-family="album"'))).toContain('1 已完成，这里列出 1 份');
    expect(picked).toContain('任务<span class="n">1</span>');
    const byTitle = view(`&q=${encodeURIComponent('家庭相册')}`);
    expect(all(byTitle, / data-task="([^"]+)"/g)).toEqual(['pick', 'layout', 'cover', 'scan']);
    expect(byTitle).toContain('<details class="ds-fold" open="">');
    expect(text(byTitle)).not.toContain('这里列出');
  });

  it('按谁在做筛选的选项里没有只管标题的那个人', () => {
    const d = data({ tasks: [{ ...TASKS[0], owner: '总管' }, ...TASKS.slice(1)] });
    expect(view('', {}, d)).not.toContain('<option value="总管">');
  });

  it('?task= 指着标题：标题高亮、做完的几份也展开；指着做完的一份：它和收起段都展开', () => {
    const top = view('&task=album');
    expect(top).toMatch(/<div class="ds-family-head is-target" id="task-album" tabindex="-1">/);
    expect(top).toContain('<details class="ds-fold" open="">');
    const part = view('&task=scan');
    expect(part).toContain('<details class="ds-fold" open="">');
    expect(part).toMatch(/class="ds-task is-target" id="task-scan" data-task="scan" tabindex="-1"><details open=""/);
    expect(view('&task=disk')).toContain('<details class="ds-fold">');
  });

  it('标题那件事自己在等你、下面没有一份在问：它也是一条，几份仍在下面', () => {
    const html = view('', {}, data({ tasks: [{ ...TASKS[0], state: 'needs_you' }, TASKS[2]] }));
    expect(all(html, / data-task="([^"]+)"/g)).toEqual(['album', 'layout']);
    expect(html).toContain('<div class="ds-task" id="task-album"');
    expect(text(html)).toContain('1 份：1 在做');
  });

  it('续办以后又回到在做：在没做完的里，成果还是它上次交的那个', () => {
    const again = view('', {}, data({ tasks: TASKS.map((t) => (t.id === 'pick' ? { ...t, state: 'running', stage: '补挑 2019 年的' } : t)) }));
    const pick = text(item(again, 'data-task="pick"'));
    expect(pick).toContain('在做补挑 2019 年的挑照片');
    expect(pick).toContain('上次成果挑出 120 张，按年份排好了。');
    expect(text(item(again, 'data-family="album"'))).toContain('4 份：2 在做、1 等你、1 已完成');
  });

  it('动态里提到一份时带上那件事的标题', () => {
    const d = data({ events: [{ id: 'e', project_id: 'photo', task_id: 'pick', title: '交了', at: '2026-01-15T09:00:00+08:00' }] });
    expect(render(<TimelineView />, d, { search: '?view=timeline' })).toContain('>做一本家庭相册：挑照片</a>');
  });

  it('系统状态里数任务不算标题', () => {
    expect(text(render(<HealthView />, data()))).toContain('任务5');
  });
});

describe('项目详情：几份、相关的、效果验证', () => {
  const view = (project = 'photo', d = data(), search = '') => render(<ProjectDetail />, d, { search: `?project=${project}${search}` });

  it('分几份交付的整件列在最前，不按状态拆开；等你的那份上面列过，这里写一句；件数不重复', () => {
    const html = view();
    const tasks = block(html, '任务');
    expect(tasks).toContain('任务<span class="n">5</span>');
    expect(all(tasks, /<section class="ds-group" aria-label="([^"]+)"/g)).toEqual(['分几份交付的', '在做']);
    expect(text(tasks)).toContain('1 件事，共 4 份');
    expect(text(tasks)).toContain('在做1 件，另有 1 份在「分几份交付的」里');
    expect(all(tasks, / data-task="([^"]+)"/g)).toEqual(['pick', 'layout', 'scan', 'disk']);
    expect(text(tasks)).toContain('选封面在上面「等你定的事」里');
    const ids = all(html, / id="([^"]+)"/g);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('标题那件事自己在等你：上面列过，这里只当标题，同一个 id 不出现两次', () => {
    const html = view('photo', data({ tasks: [{ ...TASKS[0], state: 'needs_you' }, TASKS[2]] }));
    expect(all(html, / data-task="([^"]+)"/g)).toEqual(['album', 'layout']);
    expect(text(item(html, 'data-family="album"'))).toContain('在上面「等你定的事」里');
    const ids = all(html, / id="([^"]+)"/g);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('和别的项目有关的单独一块：写明在哪个项目、不计入件数；没有就没有这一块', () => {
    const d = data({
      tasks: TASKS.map((t) => (t.id === 'layout' || t.id === 'cover' ? { ...t, also: ['blog'] } : t)),
      decisions: [{ id: 'paper', project_id: 'photo', title: '用哪种纸', question: '相册用哪种纸印', also: ['blog'], state: 'open' }],
    });
    const html = view('blog', d);
    const rel = block(html, '在别的项目里、和这个项目有关');
    expect(text(rel)).toContain('不计入这个项目的件数');
    // 选封面既是等你定的、又是相关任务：只列一次；换成一条决定指着它，也只列那一条
    expect(all(rel, / data-related="([^"]+)"/g)).toEqual(['paper', 'cover', 'layout']);
    expect(rel).toContain('?view=decisions&amp;project=photo"');
    expect(rel).toContain('?view=tasks&amp;task=layout"');
    expect(text(item(rel, 'data-related="layout"'))).toContain('排版属于「做一本家庭相册」家庭照片归档');
    expect(block(html, '等你定的事')).toContain('等你定的事<span class="n">0</span>');
    expect(html).toContain('还没有拆出任务');
    expect(view('photo', d)).not.toContain('在别的项目里');
    const asked = view('blog', { ...d, decisions: [...d.decisions, { ...d.decisions[0]!, id: 'which', task_id: 'cover', title: '封面用哪张', question: undefined, also: undefined }] });
    expect(all(block(asked, '在别的项目里、和这个项目有关'), / data-related="([^"]+)"/g).sort()).toEqual(['layout', 'paper', 'which']);
  });

  it('效果验证：没有记录时没有这一块；来源取不到时留着并说明', () => {
    expect(view()).not.toContain('效果验证');
    const broken = data({ health: { state: 'error', issues: [], sources: [{ id: 's', label: '验证清单', state: 'error', sections: ['verifications'] }] } });
    expect(block(view('photo', broken), '效果验证')).toContain('验证清单暂时取不到，这里可能不全');
  });
});

describe('在等', () => {
  const wait = (id: string, kind: string | undefined, over: Json = {}): Json => ({ id, project_id: 'photo', title: `在等的 ${id}`, state: 'waiting', waiting_kind: kind, ...over });
  const d = data({
    tasks: [
      wait('n', undefined),
      wait('day', 'date', { waiting_for: '月底出账单', next_check_at: '2026-01-31T10:00:00+08:00' }),
      wait('ext', 'external', { waiting_for: { who: '卖家', what: '发货', since: '2026-01-12T10:00:00+08:00' }, can_prepare: '先把旧的拆下来', next_check_at: '2026-01-15T09:00:00+08:00', due_at: '2026-01-20T12:00:00+08:00' }),
      wait('mine', 'owner', { waiting_for: '你给账号' }),
      wait('asked', 'owner'),
      wait('int', 'internal'),
    ],
    decisions: [{ id: 'dc', project_id: 'photo', task_id: 'asked', title: '用哪个账号', question: '用哪个账号付款', state: 'open' }],
  });
  const html = block(render(<ScheduleView />, d), '在等');

  it('按等你、等别人、等日子、内部在做、没写等谁分开，各带件数；不再都叫「等外部」', () => {
    expect(html).toContain('在等<span class="n">6</span>');
    expect(all(html, /<section class="ds-group" aria-label="([^"]+)"/g)).toEqual(['等你', '等别人', '等日子', '内部在做', '没写等谁']);
    expect(all(html, /<span class="ds-quiet">(\d+) 件<\/span>/g)).toEqual(['2', '1', '1', '1', '1']);
    expect(text(html)).not.toContain('等外部');
  });

  it('写在等什么、等了多久、能先做什么；下次核对和截止分开说', () => {
    const ext = text(item(html, 'data-task="ext"'));
    expect(ext).toContain('等别人在等的 ext');
    expect(ext).toContain('等卖家：发货已等 3 天该核对了，原定 今天 09:00可以先做先把旧的拆下来');
    expect(ext).toContain('5 天后截止');
    expect(ext).toContain('业务截止2026-01-20 12:00下次核对2026-01-15 09:00');
    expect(text(item(html, 'data-task="day"'))).toContain('下次核对 01-31 10:00');
    expect(text(item(html, 'data-task="int"'))).toContain('没写在等什么');
  });

  it('在等你的写明不在「等你定」的件数里，不用琥珀点；有对应的待决定时链过去', () => {
    const owner = html.slice(html.indexOf('aria-label="等你"'), html.indexOf('aria-label="等别人"'));
    expect(owner).not.toContain('mark needs');
    expect(text(item(html, 'data-task="mine"'))).toContain('没有单独的待决定，不算在「等你定」的件数里');
    expect(item(html, 'data-task="asked"')).toMatch(/要你定的在「等你定」里，件数算在那边：<a href="[^"]*\?view=decisions&amp;project=photo"[^>]*>用哪个账号付款<\/a>/);
  });

  it('都没写等谁（旧快照）时直接列，不多一层标题', () => {
    const old = block(render(<ScheduleView />, data({ tasks: [wait('a', undefined), wait('b', undefined)] })), '在等');
    expect(old).not.toContain('ds-group');
    expect(all(old, / data-task="([^"]+)"/g)).toHaveLength(2);
  });
});

describe('效果验证', () => {
  const v = (id: string, state: string, over: Json = {}): Json => ({ id, project_id: 'photo', title: `验证 ${id}`, state, summary: `标准 ${id}`, ...over });
  const d = data({
    verifications: [
      v('ok', 'effective', { task_id: 'scan', summary: '有效', evidence: [{ label: '抽查记录', url: 'https://example.com/check' }] }),
      v('wait', 'not_due', { task_id: 'pick', due_at: '2026-01-21T10:00:00+08:00', next: '到时间看' }),
      v('late', 'not_due', { due_at: '2026-01-14T10:00:00+08:00' }),
      v('std', 'no_standard', { summary: null }),
      v('unk', 'unknown', { summary: null }),
      v('bad', 'not_effective'),
      v('due', 'due', { due_at: '2026-01-15T09:00:00+08:00' }),
    ],
  });
  const html = block(render(<ScheduleView />, d), '效果验证');

  it('按该看的先后；六种状态的字和记号各不相同；有效的收起', () => {
    expect(all(html, / data-verification="([^"]+)"/g)).toEqual(['due', 'bad', 'unk', 'std', 'late', 'wait', 'ok']);
    expect(html).toContain('效果验证<span class="n">6</span>');
    const mark = (id: string) => /class="mark ([^"]+)"[\s\S]*?<\/span>([^<]+)</.exec(item(html, `data-verification="${id}"`))!.slice(1);
    const marks = ['due', 'bad', 'unk', 'std', 'wait', 'ok'].map(mark);
    expect(marks).toEqual([['conflict', '该验证了'], ['reject', '没有效果'], ['idle', '还说不准'], ['drop', '没写怎么算有效'], ['hold', '没到时候'], ['done ok', '有效']]);
    expect(html.indexOf('ds-fold')).toBeGreaterThan(html.indexOf('data-verification="wait"'));
    expect(html.indexOf('ds-fold')).toBeLessThan(html.indexOf('data-verification="ok"'));
  });

  it('每条写怎么算有效、什么时候看、证据、关联任务；没写的说没写，时候过了只标出来、不改结论', () => {
    const wait = item(html, 'data-verification="wait"');
    expect(text(wait)).toContain('标准 wait下一步到时间看到 01-21 10:00 看任务做一本家庭相册：挑照片家庭照片归档');
    expect(wait).toContain('?view=tasks&amp;task=pick"');
    expect(text(item(html, 'data-verification="late"'))).toContain('没到时候验证 late标准 late原定 昨天 10:00 看，已经过了');
    const unk = text(item(html, 'data-verification="unk"'));
    expect(unk).toContain('没写怎么算有效');
    expect(unk).toContain('没写什么时候看');
    expect(text(item(html, 'data-verification="bad"'))).toContain('没附证据');
    const ok = text(item(html, 'data-verification="ok"'));
    expect(ok).toContain('抽查记录');
    // 说明里只重复了一遍结论：不算写了标准
    expect(ok).toContain('没写怎么算有效');
  });

  it('只写了日期的：承诺和什么时候看都不说钟点，当天没过完不算过了', () => {
    const day = '2026-01-15T00:00:00+08:00';
    const html = render(
      <ScheduleView />,
      data({
        commitments: [{ id: 'c', title: '把相册发给家人', due_at: day, due_precision: 'day', due_basis: 'estimated' }],
        verifications: [{ id: 'v', title: '有没有人看', state: 'not_due', due_at: day, due_precision: 'day' }],
      }),
    );
    expect(text(html)).toContain('预计今天截止把相册发给家人');
    expect(text(item(html, 'data-verification="v"'))).toContain('到 今天 看');
    expect(text(html)).not.toMatch(/00:00|已经过了|已过/);
  });

  it('由别处一条决定代表的「等你」：任务行写明在哪定，卡片收着也写还代表几份', () => {
    const tasks = [...TASKS.filter((t) => t.id !== 'cover'), { id: 'cover', parent_id: 'album', project_id: 'photo', title: '选封面', state: 'needs_you' }, { id: 'paper', parent_id: 'album', project_id: 'photo', title: '选纸', state: 'needs_you' }];
    const d = data({ tasks, decisions: [{ id: 'd', project_id: 'photo', task_id: 'album', title: '相册怎么收尾' }] });
    const cover = item(render(<TasksView />, d, { search: '?view=tasks' }), 'data-task="cover"');
    expect(text(cover)).toContain('要你定的在「等你定」里，件数算在那边：相册怎么收尾');
    expect(text(item(render(<ProjectDetail />, d, { search: '?project=photo' }), 'data-ask="d"'))).toContain('连同「选封面」「选纸」一起等你');
  });

  it('没有效果的要看得到下一步怎么办；有效的不用', () => {
    const v = (id: string, state: string) => ({ id, title: id, state, summary: '首屏 2.1 秒。', next: `${id} 接着换图片格式` });
    const html = text(render(<ScheduleView />, data({ verifications: [v('甲', 'not_effective'), v('乙', 'effective')] })));
    expect(html).toContain('下一步甲 接着换图片格式');
    expect(html).not.toContain('乙 接着换图片格式');
  });

  it('任务行：交付、做完的才有小标记；没有验证记录的不写任何结论，也不拿标题那件事的', () => {
    const rows = render(<TasksView />, d, { search: '?view=tasks' });
    expect(text(item(rows, 'data-task="pick"'))).toContain('已交付待验证挑照片效果没到时候');
    expect(text(item(rows, 'data-task="scan"'))).toContain('效果有效');
    const more = data({ verifications: [v('1', 'effective', { task_id: 'pick' }), v('2', 'not_effective', { task_id: 'pick' }), v('3', 'effective', { task_id: 'layout' }), v('4', 'effective', { task_id: 'album' })] });
    const html2 = render(<TasksView />, more, { search: '?view=tasks' });
    expect(text(item(html2, 'data-task="pick"'))).toContain('效果没有效果共 2 条');
    expect(item(html2, 'data-task="layout"')).not.toContain('ds-verdict');
    expect(item(render(<TasksView />, data(), { search: '?view=tasks' }), 'data-task="pick"')).not.toMatch(/ds-verdict|效果/);
  });

  it('没有验证记录（旧快照）时没有这一块，还是三栏', () => {
    const old = render(<ScheduleView />, data());
    expect(all(old, /<section class="db-block" aria-label="([^"]+)"/g)).toEqual(['日程', '本人承诺', '在等']);
    expect(old).not.toContain('ds-stack');
  });
});
