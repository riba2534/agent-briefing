/**
 * 批阅页上 Agent 的回复和进展：卡片的位置和内容、回复总评的引用、批注下面的回复、文字里的链接、
 * 各种状态下都在、旧服务端没有 notes、标已看的请求。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { AgentNoteDTO, AnnotationDTO, PageDetailResponse, ReviewDTO } from '../../shared/web-api';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../api')>()), api: mocks.api }));
vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('./PageQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PageQueue')>()),
  useReviewQueue: () => ({ queue: null, others: [], fresh: false, reload: () => {}, adopt: () => {} }),
}));

const { ReviewView } = await import('./ReviewView');
const { markNotesSeen } = await import('./AgentNotes');
const { NoteLinks, NoteText, noteParts } = await import('./note-text');

const source = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/example.md', import.meta.url)), 'utf8');
const REPORT = '---\ntitle: 本周备份演练\ntype: report\nsummary: 演练做完了\noutcome: done\n---\n\n## 结果\n\n恢复用了 4 分钟。\n';
const EVIL = '<img src=x onerror=alert(1)>';
const VERSIONS = [1, 2, 3].map((v) => ({ version: v, createdAt: `2026-12-0${v}T02:42:00Z`, keyName: 'laptop-agent' }));

function detail(view: number, over: Partial<PageDetailResponse> = {}, current = 3, src = source): PageDetailResponse {
  return {
    page: {
      id: 'pg_1',
      slug: null,
      title: '数据库每日备份方案',
      summary: '摘要',
      status: 'pending',
      version: current,
      folderId: null,
      path: '/',
      requiredCount: 2,
      keyName: 'laptop-agent',
      updatedAt: '2026-12-03T02:42:00Z',
      space: { id: 'sp_1', name: '个人基础设施' },
      breadcrumbs: [],
      versions: VERSIONS.filter((v) => v.version <= current),
      currentVersion: current,
    },
    version: { version: view, source: src, keyName: 'laptop-agent', createdAt: '2026-12-03T02:42:00Z', isCurrent: view === current },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
    ...over,
  };
}

function wrap(node: ReactNode): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={['/p/pg_1']}>{node}</MemoryRouter>);
}

function renderView(data: PageDetailResponse): string {
  return wrap(<ReviewView data={data} parsed={parseBriefing(data.version.source)} onReload={() => {}} onGoVersion={() => {}} />);
}

let seq = 0;
function note(over: Partial<AgentNoteDTO> = {}): AgentNoteDTO {
  seq += 1;
  return {
    id: `nt_${seq}`,
    kind: 'progress',
    version: 3,
    text: `进展 ${seq}`,
    links: [],
    comment: null,
    annotation: null,
    keyName: 'laptop-agent',
    createdAt: `2026-12-06T0${seq % 10}:00:00Z`,
    seen: true,
    ...over,
  };
}

function anno(over: Partial<AnnotationDTO> = {}): AnnotationDTO {
  return {
    id: 'an_1',
    version: 2,
    anchor: { type: 'text', block: 'b2', section: '背景', quote: { exact: '目前没有任何备份', prefix: '', suffix: '' } },
    kind: 'question',
    body: '多久备份一次？',
    status: 'open',
    agentReply: null,
    agentReplyVersion: null,
    createdAt: '2026-12-02T03:00:00Z',
    updatedAt: '2026-12-02T03:00:00Z',
    fromVersion: 2,
    placement: null,
    submitted: true,
    ...over,
  };
}

function review(version: number, over: Partial<ReviewDTO> = {}): ReviewDTO {
  return {
    id: `rv_${version}`,
    version,
    state: 'submitted',
    verdict: 'approve',
    comment: '',
    answers: {},
    updatedAt: '2026-12-03T03:00:00Z',
    submittedAt: '2026-12-03T03:00:00Z',
    collectedAt: null,
    collectedByKeyName: null,
    ...over,
  };
}

/** 卡片的 HTML。 */
function cardOf(html: string): string {
  const i = html.indexOf('<section class="agent-notes"');
  if (i < 0) return '';
  return html.slice(i, html.indexOf('</section>', i) + '</section>'.length);
}

/** 侧栏里某条批注卡片的 HTML（按批注内容找）。 */
function annoCard(html: string, body: string): string {
  const side = html.slice(html.indexOf('<aside'));
  const at = side.indexOf(body);
  const start = side.lastIndexOf('<div class="anno-item', at);
  const next = side.indexOf('<div class="anno-item', at);
  const end = side.indexOf('</section>', at);
  return side.slice(start, next < 0 || end < next ? end : next);
}

/** 输出里不能出现可执行的东西。 */
function expectInert(html: string) {
  expect(html).not.toMatch(/<script/i);
  expect(html).not.toMatch(/="[^"]*(javascript|vbscript):/i);
  expect(html).not.toMatch(/<img/i);
  expect(html).not.toMatch(/<[^>]+\son[a-z]+\s*=/i);
}

describe('文字里的地址', () => {
  it('中文句读、全角标点、空白处断开；末尾的英文句读不算地址；配对的括号保留', () => {
    expect(noteParts('PR 已合并：https://github.com/a/b/pull/12。')).toEqual([
      { kind: 'text', text: 'PR 已合并：' },
      expect.objectContaining({ kind: 'link', text: 'https://github.com/a/b/pull/12' }),
      { kind: 'text', text: '。' },
    ]);
    expect(noteParts('见https://example.com/a，谢谢')[1]).toMatchObject({ kind: 'link', text: 'https://example.com/a' });
    expect(noteParts('见https://example.com/a的说明')[1]).toMatchObject({ kind: 'link', text: 'https://example.com/a' });
    expect(noteParts('(see https://en.wikipedia.org/wiki/Foo_(bar)).')).toEqual([
      { kind: 'text', text: '(see ' },
      expect.objectContaining({ kind: 'link', text: 'https://en.wikipedia.org/wiki/Foo_(bar)' }),
      { kind: 'text', text: ').' },
    ]);
    expect(noteParts('done: https://x.example/y?a=1&b=2, next')[1]).toMatchObject({ kind: 'link', text: 'https://x.example/y?a=1&b=2' });
  });

  it('只认 http(s)；带用户名密码的、javascript: 等按纯文本；双向文本控制符不进链接', () => {
    const t = 'javascript:alert(1) http://user:pw@evil.example/x data:text/html,x';
    expect(noteParts(t)).toEqual([{ kind: 'text', text: t }]);
    const rlo = noteParts('https://a.example/x‮gnp.exe');
    expect(rlo[0]).toMatchObject({ kind: 'link', text: 'https://a.example/x' });
    expect(rlo[1]).toEqual({ kind: 'text', text: '‮gnp.exe' });
    expect(noteParts('HTTPS://Example.com/A')[0]).toMatchObject({ kind: 'link', link: { href: 'https://example.com/A', display: 'example.com' } });
  });

  it('换行原样留在文字里；很长的文字按长度线性处理', () => {
    expect(noteParts('第一行\n第二行 https://a.example\n第三行').map((p) => p.text)).toEqual(['第一行\n第二行 ', 'https://a.example', '\n第三行']);
    const big = 'https://a.example/x '.repeat(50_000) + 'h'.repeat(200_000) + ')'.repeat(200_000);
    const t0 = performance.now();
    expect(noteParts(big).length).toBeGreaterThan(50_000);
    expect(noteParts(`https://a.example/${'('.repeat(100_000)}${')'.repeat(200_000)}`)).toHaveLength(2);
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it('渲染：外站在新标签页打开、旁边标域名；本站的应用页面在应用里打开；尖括号原样显示', () => {
    const html = wrap(<NoteText text={`PR：https://github.com/a/b/pull/12 和 https://briefing.example.com/p/pg_2 ${EVIL}`} origin="https://briefing.example.com" />);
    expect(html).toContain(
      '<a class="note-url" href="https://github.com/a/b/pull/12" target="_blank" rel="noopener noreferrer">https://github.com/a/b/pull/12</a><span class="link-domain">（github.com）</span>',
    );
    expect(html).toContain('<a class="note-url" href="/p/pg_2" data-discover="true">https://briefing.example.com/p/pg_2</a><span class="link-domain">（briefing.example.com）</span>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expectInert(html);
  });

  it('附的链接：没有名称时显示域名（不再重复标），有名称时旁边标域名；不合规的不显示', () => {
    const html = wrap(
      <NoteLinks
        links={[
          { url: 'https://github.com/a/b/pull/12', label: null },
          { url: 'https://ci.example.com/run/1', label: `CI ${EVIL}` },
          { url: 'javascript:alert(1)', label: '点我' },
        ]}
        origin={null}
      />,
    );
    expect(html).toContain('<span class="note-link-text">github.com</span></a>');
    expect(html).toContain(`<span class="note-link-text">CI &lt;img src=x onerror=alert(1)&gt;</span><span class="link-domain">（ci.example.com）</span>`);
    expect(html).not.toContain('点我');
    expectInert(html);
    expect(wrap(<NoteLinks links={[]} origin={null} />)).toBe('');
  });

  it('review.css：回复里的链接文字隔离双向文本（域名标签沿用 .link-domain 的隔离）', () => {
    const css = readFileSync(fileURLToPath(new URL('../styles/review.css', import.meta.url)), 'utf8');
    expect(css).toMatch(/\.review-page :is\(\.note-url, \.note-link-text\)\{unicode-bidi:isolate\}/);
    expect(css).toMatch(/\.review-page \.link-domain\{unicode-bidi:isolate;direction:ltr\}/);
  });
});

describe('卡片：Agent 的回复和进展', () => {
  it('旧服务端没有 notes、或者没有回复和进展：没有卡片，页面和以前一样', () => {
    const old = renderView(detail(3));
    expect(old).not.toContain('agent-notes');
    expect(old).not.toContain('Agent 的回复和进展');
    expect(renderView(detail(3, { notes: [] }))).toBe(old);
  });

  it('在提示条之后、概要卡和正文之前；新的在前；没看过的标「新」；类型、时间、版本、来源 key', () => {
    const older = note({ text: '已开始迁移', createdAt: '2026-12-06T01:00:00Z', version: 2, keyName: null });
    const newer = note({ text: '已按你的选择执行，PR #12 已合并', createdAt: '2026-12-06T03:00:00Z', seen: false, links: [{ url: 'https://github.com/a/b/pull/12', label: 'PR #12' }] });
    const html = renderView(detail(3, { notes: [older, newer] }));
    const card = cardOf(html);
    expect(html.indexOf('class="agent-notes"')).toBeLessThan(html.indexOf('class="overview'));
    expect(html.indexOf('class="agent-notes"')).toBeLessThan(html.indexOf('<article class="doc"'));
    expect(html.indexOf('class="agent-notes"')).toBeGreaterThan(html.indexOf('</header>'));
    expect(card).toContain('Agent 的回复和进展<span class="n">2</span>');
    expect(card.indexOf('已按你的选择执行')).toBeLessThan(card.indexOf('已开始迁移'));
    expect(card).toMatch(/<li class="an-item is-new"><div class="an-meta"><span class="an-kind">进展<\/span>.*?<span class="an-src">v3 · laptop-agent<\/span><span class="chip an-new">新<\/span><\/div>/);
    expect(card).toMatch(/<li class="an-item"><div class="an-meta"><span class="an-kind">进展<\/span><span class="an-when" title="[^"]+">[^<]+<\/span><span class="an-src">v2<\/span><\/div>/);
    expect(card).toContain('<span class="note-link-text">PR #12</span><span class="link-domain">（github.com）</span>');
    // 不在提交栏里
    const dock = html.slice(html.indexOf('<div class="dock'));
    expect(dock).not.toContain('已按你的选择执行');
  });

  it('回复总评：先引用「你在第 N 版的总评」原文，再是 Agent 的回复；总评太长时截断、可以展开', () => {
    const long = `${'这一版先别动生产库，'.repeat(20)}最后一句`;
    const html = renderView(
      detail(3, {
        notes: [
          note({ kind: 'comment_reply', comment: { version: 2, text: '换成每天 03:00\n顺便把旧快照清掉' }, text: '收到，已改成 03:00，旧快照保留 7 天。' }),
          note({ kind: 'comment_reply', comment: { version: 1, text: long }, text: '好的' }),
        ],
      }),
    );
    const card = cardOf(html);
    expect(card).toContain('<span class="an-kind">回复你的总评</span>');
    expect(card).toContain('<div class="an-quote"><div class="an-q-label">你在第 2 版的总评</div><div class="an-own">换成每天 03:00\n顺便把旧快照清掉</div></div>');
    expect(card).toContain('<div class="an-text">收到，已改成 03:00，旧快照保留 7 天。</div>');
    expect(card).toContain('你在第 1 版的总评');
    expect(card).not.toContain('最后一句');
    expect(card).toMatch(/… <button type="button" class="link-btn quiet an-own-toggle" aria-expanded="false">展开<\/button>/);
  });

  it('回复的批注在批注栏里看不到（写在更早的版本、已解决、已删除）：卡片里带上批注的原文和内容', () => {
    const html = renderView(
      detail(3, {
        notes: [
          note({
            kind: 'annotation_reply',
            annotation: { id: 'an_gone', version: 1, kind: 'change_request', quote: '每天 03:00 用 VACUUM INTO 生成快照', body: '改成两小时一次' },
            text: '两小时一次会和夜间任务撞，先保持每天。',
          }),
          note({ kind: 'annotation_reply', annotation: { id: 'an_block', version: 2, kind: 'comment', quote: null, body: '整段都不太对' }, text: '已重写' }),
          note({ kind: 'annotation_reply', annotation: null, text: '那条批注我也看了' }),
        ],
      }),
    );
    const card = cardOf(html);
    expect(card).toContain('<span class="an-kind">回复你的批注</span>');
    expect(card).toContain('<div class="an-q-label">你在第 1 版的批注</div><div class="an-q-anchor">「每天 03:00 用 VACUUM INTO 生成快照」</div>');
    expect(card).toContain('<span class="chip revise kind">要求修改</span> <div class="an-own">改成两小时一次</div>');
    expect(card).toContain('<div class="an-q-anchor">整段</div>');
    expect(card).toContain('你的一条批注（已经删除）');
    expect(card).not.toContain('批注栏里还有');
  });

  it('回复的批注在批注栏里：跟在那条批注下面，和发新版本时写的回复按时间排在一起、样式一致；卡片底部提一句、给「查看」', () => {
    const prev = anno({ agentReply: '第 3 版里改成了每天 03:00。', agentReplyVersion: 3 });
    const early = note({ kind: 'annotation_reply', version: 2, annotation: { id: 'an_1', version: 2, kind: 'question', quote: '目前没有任何备份', body: prev.body }, text: '先回答：每天一次。', createdAt: '2026-12-02T05:00:00Z' });
    const late = note({ kind: 'annotation_reply', annotation: { id: 'an_1', version: 2, kind: 'question', quote: '目前没有任何备份', body: prev.body }, text: '补充：见 https://wiki.example.com/backup', createdAt: '2026-12-05T05:00:00Z', seen: false });
    const html = renderView(detail(3, { previousAnnotations: [prev], notes: [early, late] }));
    const item = annoCard(html, prev.body);
    const order = ['先回答：每天一次。', '第 3 版里改成了每天 03:00。', '补充：见'].map((t) => item.indexOf(t));
    expect(order.every((x) => x > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // front matter 的回复照旧；不发版本写的同样的样子，多了时间和「新」
    expect(item).toMatch(/<div class="reply"><b><svg[^>]*>.*?<\/svg>Agent 回复（v3）<\/b><div class="reply-text">第 3 版里改成了每天 03:00。<\/div><\/div>/);
    expect(item).toMatch(/<div class="reply"><b><svg[^>]*>.*?<\/svg>Agent 回复（v2）<span class="reply-when" title="[^"]+">[^<]+<\/span><\/b><div class="reply-text">先回答：每天一次。<\/div><\/div>/);
    expect(item).toMatch(/<div class="reply is-new"><b>.*?Agent 回复（v3）<span class="reply-when"[^>]*>[^<]+<\/span><span class="chip an-new">新<\/span><\/b>/);
    expect(item).toContain('<a class="note-url" href="https://wiki.example.com/backup" target="_blank" rel="noopener noreferrer">https://wiki.example.com/backup</a><span class="link-domain">（wiki.example.com）</span>');
    const card = cardOf(html);
    expect(card).not.toContain('先回答');
    expect(card).toContain('批注栏里还有 Agent 的 2 条回复，跟在你的批注下面<span class="chip an-new">1 条新</span>');
    expect(card).toContain('>查看</button>');
    // 「之前的版本里还有 N 条批注没标为已解决」把不发版本写的回复也算上
    const onlyNote = renderView(detail(3, { previousAnnotations: [anno()], notes: [early] }));
    expect(onlyNote).toContain('Agent 已回复其中 1 条');
  });

  it('这一版的批注（已提交、被取走）收到回复：跟在批注栏里那条下面', () => {
    const mine = anno({ id: 'an_9', version: 3, fromVersion: 3, body: '这里写错了' });
    const html = renderView(
      detail(3, {
        page: { ...detail(3).page, status: 'collected' },
        review: review(3, { collectedAt: '2026-12-04T00:00:00Z', collectedByKeyName: 'laptop-agent' }),
        annotations: [mine],
        notes: [note({ kind: 'annotation_reply', annotation: { id: 'an_9', version: 3, kind: 'question', quote: null, body: mine.body }, text: '已改，见下一版' })],
      }),
    );
    expect(annoCard(html, '这里写错了')).toContain('<div class="reply-text">已改，见下一版</div>');
  });

  it('条数多时默认只展开最近 3 条，其余收起；没看过的都展开', () => {
    const seen = Array.from({ length: 5 }, (_, i) => note({ text: `第 ${i + 1} 条进展`, createdAt: `2026-12-06T0${i}:00:00Z` }));
    let card = cardOf(renderView(detail(3, { notes: seen })));
    expect(card.match(/<li class="an-item/g)).toHaveLength(3);
    expect(card).toContain('第 5 条进展');
    expect(card).not.toContain('第 2 条进展');
    expect(card).toContain('aria-expanded="false">显示更早的 2 条</button>');

    const fresh = seen.map((n, i) => ({ ...n, seen: i < 1 }));
    card = cardOf(renderView(detail(3, { notes: fresh })));
    expect(card.match(/<li class="an-item/g)).toHaveLength(4);
    expect(card).toContain('显示更早的 1 条');
  });

  it('长文字整段显示、保留换行；Agent 写的尖括号、javascript: 原样显示成文字', () => {
    const long = `${'很长的一段进展说明。'.repeat(100)}`;
    const html = renderView(
      detail(3, {
        notes: [
          note({ text: long }),
          note({
            text: `${EVIL}\n<script>alert(1)</script> javascript:alert(1)`,
            keyName: EVIL,
            links: [{ url: 'javascript:alert(1)', label: EVIL }],
          }),
          note({ kind: 'comment_reply', comment: { version: 1, text: EVIL }, text: 'ok' }),
        ],
      }),
    );
    const card = cardOf(html);
    expect(card).toContain(`<div class="an-text">${long}</div>`);
    expect(card).toContain('&lt;img src=x onerror=alert(1)&gt;\n&lt;script&gt;alert(1)&lt;/script&gt; javascript:alert(1)');
    expect(card).not.toContain('note-links');
    expectInert(html);
  });

  describe('各种状态下都能看到', () => {
    const notes = [note({ text: '已按你的选择执行' })];
    it('正在批阅（可编辑）', () => {
      expect(cardOf(renderView(detail(3, { notes })))).toContain('已按你的选择执行');
    });
    it('已提交、已被取走', () => {
      expect(cardOf(renderView(detail(3, { notes, page: { ...detail(3).page, status: 'reviewed' }, review: review(3) })))).toContain('已按你的选择执行');
      const collected = detail(3, { notes, page: { ...detail(3).page, status: 'collected' }, review: review(3, { collectedAt: '2026-12-04T00:00:00Z' }) });
      expect(cardOf(renderView(collected))).toContain('已按你的选择执行');
    });
    it('已归档、旧版本', () => {
      expect(cardOf(renderView(detail(3, { notes, page: { ...detail(3).page, status: 'archived' } })))).toContain('已按你的选择执行');
      expect(cardOf(renderView(detail(2, { notes })))).toContain('已按你的选择执行');
    });
    it('汇报：在汇报概要卡之前', () => {
      const html = renderView(detail(3, { notes, page: { ...detail(3).page, type: 'report' } }, 3, REPORT));
      expect(html).toContain('report-ov');
      expect(html.indexOf('class="agent-notes"')).toBeLessThan(html.indexOf('report-ov'));
    });
  });
});

describe('标为已看的请求', () => {
  it('POST /api/web/pages/:pageId/notes/seen，带 upTo', async () => {
    mocks.api.mockResolvedValueOnce({ unseen: 0 });
    await expect(markNotesSeen('pg_1/x', '2026-12-06T03:00:00Z')).resolves.toEqual({ unseen: 0 });
    expect(mocks.api).toHaveBeenCalledWith('POST', '/api/web/pages/pg_1%2Fx/notes/seen', { upTo: '2026-12-06T03:00:00Z' });
  });

  it('服务端渲染（没有 effect）时不发', () => {
    mocks.api.mockClear();
    renderView(detail(3, { notes: [note({ seen: false })] }));
    expect(mocks.api).not.toHaveBeenCalled();
  });
});
