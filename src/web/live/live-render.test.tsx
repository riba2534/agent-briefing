/**
 * 看板、活页阅读视图、批阅页事项条、空间卡片的事项行、页面列表里的活页：静态渲染后看结构和文字。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { AgentNoteDTO, BoardResponse, LiveCardDTO, PageDetailResponse, PageListItemDTO } from '../../shared/web-api';

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));

const { BoardBody } = await import('./BoardPane');
const { LiveView } = await import('./LiveView');
const { ItemBar } = await import('./ItemBar');
const { SpaceItemsLine } = await import('../pages/SpacesPage');
const { PageList } = await import('../components/PageList');
const { landsOnBoard, typeTabs, liveInView } = await import('../pages/lib/space-view');

const ITEM_MD = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/item.md', import.meta.url)), 'utf8');
const NOW = new Date('2026-12-11T10:00:00.000Z');
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function card(id: string, over: Partial<LiveCardDTO> = {}): LiveCardDTO {
  return {
    id,
    slug: id,
    type: 'item',
    title: `事项 ${id}`,
    summary: `${id} 的现状`,
    version: 1,
    path: '/',
    state: 'working',
    stage: null,
    next: null,
    due: null,
    refresh: null,
    stateSince: ago(1),
    publishedAt: ago(1),
    lastUpdate: ago(1),
    stale: false,
    archived: false,
    pending: [],
    notes: null,
    ...over,
  };
}

const wrap = (node: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

describe('看板', () => {
  const board: BoardResponse = {
    displays: [card('digest', { type: 'display', title: '飞书消息摘要', state: null, stateSince: null, refresh: '4h', stale: true })],
    items: [
      card('w1'),
      card('n1', {
        state: 'needs_you',
        stage: { steps: ['调研', '出方案', '实施'], current: '出方案' },
        next: '选保留天数',
        due: '2026-12-12',
        stateSince: ago(50),
        pending: [{ id: 'pg_plan', title: '保留多久', type: 'plan' }],
        notes: { count: 2, unseen: 1, latest: { kind: 'progress', excerpt: '跑完了', createdAt: ago(1) } },
      }),
      card('h1', { state: 'on_hold' }),
      card('d1', { state: 'done' }),
      card('d2', { state: 'done' }),
    ],
    pending: { count: 3, reports: 1, first: 'pg_first' },
  };

  it('待处理提示条 › 展示页 › 四列（等你在最前）› 已完结（默认收起，只写件数）', () => {
    const html = wrap(<BoardBody spaceId="sp_1" board={board} now={NOW} />);
    expect(html.indexOf('bd-pending')).toBeLessThan(html.indexOf('aria-label="展示"'));
    expect([...html.matchAll(/data-col="([a-z_]+)"/g)].map((m) => m[1])).toEqual(['needs_you', 'working', 'waiting', 'on_hold']);
    expect(html).toContain('3 份等你处理');
    expect(html).toContain('2 份待批阅 · 1 份待阅');
    expect(html).toMatch(/href="\/p\/pg_first"[^>]*>开始处理/);
    expect(html).toContain('没有在等外部的事');
    expect(html).toMatch(/已完结 <span class="n">2<\/span> 件/);
    expect(html).not.toContain('data-card="d1"');
  });

  it('事项卡：阶段、现状、下一步、截止（临近警示）、已等多久、挂着的待处理页面（自己的链接）、新进展；展示页卡：可能过时', () => {
    const html = wrap(<BoardBody spaceId="sp_1" board={board} now={NOW} />);
    const n1 = html.slice(html.indexOf('data-card="n1"'), html.indexOf('</article>', html.indexOf('data-card="n1"')));
    expect(n1).toContain('第 2/3 步 · 出方案');
    expect(n1).toContain('n1 的现状');
    expect(n1).toContain('选保留天数');
    expect(n1).toMatch(/lv-due soon">截止 12-12 · 还有 1 天/);
    expect(n1).toContain('已等 2 天');
    expect(n1).toMatch(/class="lv-pending"[^>]*href="\/p\/pg_plan"/);
    expect(n1).toContain('待处理：保留多久');
    expect(n1).toContain('1 条新进展');
    expect(n1).toMatch(/class="lv-open" href="\/p\/n1"/);
    const digest = html.slice(html.indexOf('data-card="digest"'));
    expect(digest).toContain('可能过时');
    // 已等多久只在等你一列
    const w1 = html.slice(html.indexOf('data-card="w1"'), html.indexOf('</article>', html.indexOf('data-card="w1"')));
    expect(w1).not.toContain('已等');
  });

  it('空看板：告诉机主怎么让 Agent 往这里发，带说明文档链接；没有待处理时不显示提示条', () => {
    const html = wrap(<BoardBody spaceId="sp_1" board={{ displays: [], items: [], pending: { count: 0, reports: 0, first: null } }} now={NOW} />);
    expect(html).toContain('看板上还没有东西');
    expect(html).toContain('type: item');
    expect(html).toContain('href="https://briefing.example.com/agent-guide.md#item"');
    expect(html).not.toContain('bd-pending');
  });
});

describe('活页阅读视图', () => {
  const parsed = parseBriefing(ITEM_MD);
  const notes: AgentNoteDTO[] = [
    { id: 'nt_1', kind: 'progress', version: 1, text: '第一条进展', links: [], comment: null, annotation: null, keyName: 'k', createdAt: ago(3), seen: true },
    { id: 'nt_2', kind: 'progress', version: 1, text: '第二条进展', links: [], comment: null, annotation: null, keyName: 'k', createdAt: ago(1), seen: false },
  ];
  function detail(over: Partial<PageDetailResponse['page']> = {}): PageDetailResponse & { live: NonNullable<PageDetailResponse['live']> } {
    const page: PageDetailResponse['page'] = {
      id: 'pg_item',
      slug: 'db-backup',
      title: '数据库每日备份',
      summary: '',
      status: 'collected',
      version: 2,
      folderId: null,
      path: '/',
      requiredCount: 0,
      keyName: 'k',
      updatedAt: ago(1),
      type: 'item',
      state: 'needs_you',
      space: { id: 'sp_1', name: '工作' },
      breadcrumbs: [],
      versions: [
        { version: 1, createdAt: ago(30), keyName: 'k' },
        { version: 2, createdAt: ago(2), keyName: 'k' },
      ],
      currentVersion: 2,
      ...over,
    };
    return {
      page,
      version: { version: 2, source: ITEM_MD, keyName: 'k', createdAt: ago(2), isCurrent: true },
      review: null,
      annotations: [],
      previousAnnotations: [],
      previousReview: null,
      notes,
      live: {
        card: card('pg_item', { state: 'needs_you', stateSince: ago(5) }),
        related: [
          { id: 'pg_a', title: '保留多久', summary: '选 30 还是 90 天', type: 'plan', status: 'pending', version: 1, publishedAt: ago(1), verdict: null },
          { id: 'pg_b', title: '存到哪', summary: '', type: 'plan', status: 'collected', version: 1, publishedAt: ago(9), verdict: 'approve' },
        ],
      },
      item: null,
    };
  }

  it('没有提交栏、作答和批注入口；页头是卡片字段，下面依次是正文、进展（新的在上）、相关页面、相关链接', () => {
    const html = wrap(<LiveView data={detail()} parsed={parsed} onGoVersion={() => {}} onFreshDetail={() => {}} requested={null} />);
    for (const absent of ['class="dock', 'submit-bar', 'blk-add', 'dec-slot', 'r-side']) expect(html, absent).not.toContain(absent);
    expect(html).toContain('事项</span>');
    expect(html).toContain('等你');
    expect(html).toContain('备份脚本在测试机上连跑 3 天都成功');
    expect(html).toContain('第 2/4 步 · 出方案');
    expect(html).toContain('在「备份保留多久」那份方案里选 30 天还是 90 天');
    const order = ['lv-head', 'class="doc"', 'agent-notes', '挂在这件事下的方案和汇报', '相关链接'].map((s) => html.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html.indexOf('第二条进展')).toBeLessThan(html.indexOf('第一条进展'));
    expect(html).toMatch(/href="\/p\/pg_a"/);
    expect(html).toContain('同意');
    expect(html).toContain('备份脚本 PR');
    expect(html).toContain('第 2 版（最新）');
  });

  it('看旧版本：页头按那一版自己的类型和字段显示，没有 next、due 时不留空块，「已等多久」只在当前版本', () => {
    const d = detail();
    const oldItem = ['---', 'title: 数据库每日备份', 'type: item', 'slug: db-backup', 'summary: 第一版的现状', 'state: working', '---', '', '正文'].join('\n');
    const oldDisplay = ['---', 'title: 数据库每日备份', 'type: display', 'slug: db-backup', 'summary: 当时还是展示页', '---', '', '正文'].join('\n');
    const render = (source: string) =>
      wrap(
        <LiveView
          data={{ ...d, version: { ...d.version, version: 1, source, isCurrent: false } }}
          parsed={parseBriefing(source)}
          onGoVersion={() => {}}
          onFreshDetail={() => {}} requested={null}
        />,
      );
    // 当前版本是等你、等了 5 小时；第 1 版是 Agent 在做，没写 next、due
    const item = render(oldItem);
    expect(item).not.toContain('lv-head-next');
    expect(item).not.toContain('已等');
    const status = item.slice(item.indexOf('class="r-status"'), item.indexOf('class="lv-acts"'));
    expect(status).toContain('Agent 在做');
    expect(status).not.toContain('等你');
    // 第 1 版是展示页：页头是展示页的样子，挂在下面的页面照旧按当前版本（事项）列出
    const display = render(oldDisplay);
    expect(display).toContain('type-tag">展示');
    expect(display).toContain('lv-head plate-soft is-display');
    expect(display).toContain('展示中');
    expect(display).toContain('挂在这件事下的方案和汇报');
    // 当前版本照常显示已等多久
    expect(wrap(<LiveView data={d} parsed={parsed} onGoVersion={() => {}} onFreshDetail={() => {}} requested={null} />)).toContain('class="lv-waited">已等');
  });

  it('已归档：页头写已归档，给恢复；看旧版本：提示不是最新的', () => {
    const archived = wrap(<LiveView data={detail({ status: 'archived' })} parsed={parsed} onGoVersion={() => {}} onFreshDetail={() => {}} requested={null} />);
    expect(archived).toContain('已归档');
    expect(archived).toContain('Agent 也不能再更新它');
    const d = detail();
    const old = wrap(<LiveView data={{ ...d, version: { ...d.version, version: 1, isCurrent: false } }} parsed={parsed} onGoVersion={() => {}} onFreshDetail={() => {}} requested={null} />);
    expect(old).toContain('这是第 1 版');
    expect(old).toContain('看最新版');
  });
});

describe('批阅页的事项条、空间卡片、页面列表', () => {
  it('事项条：这件事的名字、状态、阶段、现状和「看这件事的梳理」', () => {
    const html = wrap(<ItemBar card={card('pg_item', { title: '数据库每日备份', state: 'needs_you', stage: { steps: ['a', 'b'], current: 'b' } })} />);
    expect(html).toContain('数据库每日备份');
    expect(html).toContain('等你');
    expect(html).toContain('第 2/2 步 · b');
    expect(html).toContain('pg_item 的现状');
    expect(html).toMatch(/href="\/p\/pg_item"[^>]*>看这件事的梳理/);
  });

  it('事项条：事项已归档时写「已归档」，不显示状态和阶段，现状写成归档前的', () => {
    const html = wrap(<ItemBar card={card('pg_item', { title: '数据库每日备份', state: 'needs_you', stage: { steps: ['a', 'b'], current: 'b' }, archived: true })} />);
    expect(html).toContain('item-bar is-archived');
    expect(html).toContain('已归档');
    expect(html).not.toContain('等你');
    expect(html).not.toContain('第 2/2 步');
    expect(html).toMatch(/归档前<\/span>pg_item 的现状/);
    expect(html).toMatch(/href="\/p\/pg_item"[^>]*>看这件事的梳理/);
  });

  it('空间卡片：事项 N 件，等你 M 件；没有事项（或旧服务端）不显示', () => {
    expect(wrap(<SpaceItemsLine counts={{ items: 3, itemsNeedYou: 1 }} />)).toMatch(/事项 <b>3<\/b> 件.*等你 <b>1<\/b> 件/);
    expect(wrap(<SpaceItemsLine counts={{ items: 2, itemsNeedYou: 0 }} />)).not.toContain('等你');
    expect(wrap(<SpaceItemsLine counts={{}} />)).toBe('');
  });

  it('页面列表：活页带「事项」「展示」标签，状态一列是事项的状态；不算必答', () => {
    const base: PageListItemDTO = { id: 'pg_i', slug: null, title: '事项甲', summary: '', status: 'collected', version: 1, folderId: null, path: '/', requiredCount: 0, keyName: null, updatedAt: ago(1) };
    const html = wrap(
      <PageList
        folders={[]}
        pages={[
          { ...base, type: 'item', state: 'waiting' },
          { ...base, id: 'pg_d', title: '摘要乙', type: 'display' },
        ]}
        showPath={false}
        folderHref={() => ''}
        onMove={() => {}}
        onArchive={() => {}}
        onRestore={() => {}}
      />,
    );
    expect(html).toContain('type-tag">事项');
    expect(html).toContain('type-tag">展示');
    expect(html).toContain('等外部');
    expect(html).toContain('展示中');
    expect(html).not.toContain('已被取走');
  });
});

describe('空间页的辅助规则', () => {
  it('进入空间默认落在看板：地址不带参数、空间里有活页；旧服务端没有 live 时不落', () => {
    expect(landsOnBoard('', { live: 2 })).toBe(true);
    expect(landsOnBoard('?status=pending', { live: 2 })).toBe(false);
    expect(landsOnBoard('', { live: 0 })).toBe(false);
    expect(landsOnBoard('', {})).toBe(false);
  });

  it('类型筛选：有事项、展示页时多「事项」「展示」两档，全部的数字含它们', () => {
    expect(typeTabs({ plan: 2, report: 1, item: 3 }).map((t) => [t.key, t.count])).toEqual([
      ['all', 6],
      ['plan', 2],
      ['report', 1],
      ['item', 3],
    ]);
    expect(typeTabs({ plan: 2, report: 1 }, 'display').map((t) => t.key)).toEqual(['all', 'plan', 'report', 'display']);
    expect(liveInView({ typeCounts: { plan: 1, report: 0, display: 1 } }, 'all')).toBe(true);
    expect(liveInView({ typeCounts: { plan: 1, report: 0 } }, 'all')).toBe(false);
  });
});
