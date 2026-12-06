/**
 * 旧版本上没随批阅提交的批注跟到新版本：侧栏分组、状态文案、横幅、提交确认框的条数、版本下拉和冲突横幅。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { AnnotationDTO, PageDetailResponse, ReviewDTO } from '../../shared/web-api';

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('./PageQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PageQueue')>()),
  useReviewQueue: () => ({ queue: null, others: [], fresh: false, reload: () => {}, adopt: () => {} }),
}));

const { ReviewView } = await import('./ReviewView');
const { annotationCountText, annotationStatusText, carriedSummary, placementNote, previousVersionText, splitPrevious } = await import('./annotations');
const { conflictNote, versionOptions } = await import('./versions');

const source = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/example.md', import.meta.url)), 'utf8');

const VERSIONS = [1, 2, 3].map((v) => ({ version: v, createdAt: `2026-12-0${v}T02:42:00Z`, keyName: 'laptop-agent' }));

/** 查看第 view 版（最新是 current）的详情。 */
function detail(view: number, over: Partial<PageDetailResponse> = {}, current = 3): PageDetailResponse {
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
    version: { version: view, source, keyName: 'laptop-agent', createdAt: '2026-12-03T02:42:00Z', isCurrent: view === current },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
    ...over,
  };
}

function renderView(data: PageDetailResponse): string {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/p/pg_1']}>
      <ReviewView data={data} parsed={parseBriefing(data.version.source)} onReload={() => {}} onGoVersion={() => {}} />
    </MemoryRouter>,
  );
}

let seq = 0;
function anno(over: Partial<AnnotationDTO> & Pick<AnnotationDTO, 'version' | 'fromVersion'>): AnnotationDTO {
  seq += 1;
  return {
    id: `an_${seq}`,
    anchor: { type: 'text', block: 'b2', section: '背景', quote: { exact: '目前没有任何备份', prefix: '', suffix: '' } },
    kind: 'comment',
    body: `批注内容 ${seq}`,
    status: 'open',
    agentReply: null,
    agentReplyVersion: null,
    createdAt: '2026-12-02T03:00:00Z',
    updatedAt: '2026-12-02T03:00:00Z',
    placement: over.fromVersion < over.version ? 'quote' : null,
    submitted: false,
    ...over,
  };
}

function review(version: number, state: ReviewDTO['state']): ReviewDTO {
  return {
    id: `rv_${version}`,
    version,
    state,
    verdict: state === 'submitted' ? 'revise' : null,
    comment: '',
    answers: {},
    updatedAt: '2026-12-03T03:00:00Z',
    submittedAt: state === 'submitted' ? '2026-12-03T03:00:00Z' : null,
    collectedAt: null,
    collectedByKeyName: null,
  };
}

/** 侧栏里从 start 开始的一个区（到下一个区或侧栏结束）。 */
function sideSection(html: string, start: string): string {
  const side = html.slice(html.indexOf('<aside'));
  const i = side.indexOf(start);
  if (i < 0) return '';
  const rest = side.slice(i);
  const end = rest.slice(1).search(/<section|<\/aside>/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

/** 某条批注卡片的 HTML（按批注内容找）。 */
function card(html: string, body: string): string {
  const side = html.slice(html.indexOf('<aside'));
  const i = side.indexOf(body);
  const start = side.lastIndexOf('<div class="anno-item', i);
  const next = side.indexOf('<div class="anno-item', i);
  const sectionEnd = side.indexOf('</section>', i);
  return side.slice(start, next < 0 ? sectionEnd : Math.min(next, sectionEnd));
}

const count = (html: string, s: string) => html.split(s).length - 1;

describe('当前版本：带过来的批注在「批注」区', () => {
  const here = anno({ version: 3, fromVersion: 3, body: '这一版写的' });
  const fromQuote = anno({ version: 3, fromVersion: 1, body: '第一版写的，原文找到了' });
  const fromSection = anno({
    version: 3,
    fromVersion: 1,
    body: '第一版写的，挂在章节上',
    placement: 'section',
    anchor: { type: 'text', block: 'b5', section: '方案', quote: { exact: '每天凌晨 2 点生成快照', prefix: '', suffix: '' } },
  });
  const onPage = anno({ version: 3, fromVersion: 1, body: '第一版写的整段，挂在整页', placement: 'page', anchor: { type: 'block', block: '', section: null } });
  const html = renderView(detail(3, { annotations: [here, fromQuote, fromSection, onPage] }));
  const list = sideSection(html, '批注 <span class="n">4</span>');

  it('四条都在「批注」区，带过来的标「来自第 1 版 · 还没发给 Agent」和琥珀点；都能编辑、删除', () => {
    expect(list).not.toBe('');
    for (const a of [here, fromQuote, fromSection, onPage]) expect(list).toContain(a.body);
    expect(card(html, here.body)).toContain('v3 · 未提交');
    for (const a of [fromQuote, fromSection, onPage]) {
      const c = card(html, a.body);
      expect(c).toContain('来自第 1 版 · 还没发给 Agent');
      expect(c).toContain('class="mark needs"');
      expect(c).toContain('>编辑</button>');
      expect(c).toContain('>删除</button>');
    }
    expect(card(html, here.body)).not.toContain('mark needs');
    expect(count(list, '>编辑</button>')).toBe(4);
    expect(count(list, '>删除</button>')).toBe(4);
  });

  it('原文没找到时说明挂在哪：同名章节、整页；按原文找到的不说明。整页的整段批注引用写「整页」', () => {
    expect(card(html, fromSection.body)).toContain('<div class="place-note">原文在这一版里没找到，挂在「方案」</div>');
    expect(card(html, fromSection.body)).toContain('<div class="qt">每天凌晨 2 点生成快照</div>');
    expect(card(html, onPage.body)).toContain('<div class="place-note">原文在这一版里没找到，挂在整页</div>');
    expect(card(html, onPage.body)).toContain('<div class="qt">整页</div>');
    expect(card(html, fromQuote.body)).not.toContain('place-note');
    expect(card(html, here.body)).not.toContain('place-note');
  });

  it('横幅：第 1 版写的 3 条批注还没发给 Agent，带「查看」；进度里批注数含带过来的', () => {
    expect(html).toMatch(
      /<div class="banner info carried-banner">.*?你在第 1 版写的 <b>3 条批注<\/b>还没发给 Agent，已带到这一版，提交时一起发出。<\/div><div class="acts"><button type="button" class="btn sm">查看<\/button>/,
    );
    expect(html).toMatch(/<span class="pt-anno"> · 批注 <b>4<\/b><\/span>/);
    expect(html).toMatch(/class="btn sm fill anno-btn"[^>]*>.*?<span>批注 <b>4<\/b><\/span>/);
  });

  it('来自多个更早版本时横幅说「更早版本上」', () => {
    const multi = renderView(detail(3, { annotations: [anno({ version: 3, fromVersion: 1 }), anno({ version: 3, fromVersion: 2 })] }));
    expect(multi).toContain('你在更早版本上写的 <b>2 条批注</b>还没发给 Agent');
    expect(renderView(detail(3, { annotations: [here] }))).not.toContain('carried-banner');
  });

  it('这一版提交以后：带过来的写「已随批阅提交」，不再有琥珀点、横幅和编辑', () => {
    const sub = renderView(
      detail(3, { review: review(3, 'submitted'), page: { ...detail(3).page, status: 'reviewed' }, annotations: [{ ...here, submitted: true }, { ...fromQuote, submitted: true }] }),
    );
    expect(card(sub, here.body)).toContain('v3 · 已随批阅提交');
    expect(card(sub, fromQuote.body)).toContain('来自第 1 版 · 已随批阅提交');
    expect(sub).not.toContain('mark needs');
    expect(sub).not.toContain('carried-banner');
    expect(sub).not.toContain('>编辑</button>');
  });
});

describe('当前版本：上一版的批注按有没有发给 Agent 分开', () => {
  const sent = anno({ version: 2, fromVersion: 2, submitted: true, body: '已发出的', agentReply: '已改为 03:00。', agentReplyVersion: 3 });
  const sentCarried = anno({ version: 2, fromVersion: 1, submitted: true, body: '写在第一版、随第二版发出的' });
  const unsent = anno({ version: 1, fromVersion: 1, submitted: false, body: '没发出的' });

  it('已发给 Agent 的：带 Agent 回复和「标为已解决」，带过版本的写「写在 v1，随 v2 提交」；横幅只数这些', () => {
    const html = renderView(detail(3, { previousAnnotations: [sent, sentCarried] }));
    const sec = sideSection(html, '上一版的批注 · 已发给 Agent');
    expect(sec).toContain('上一版的批注 · 已发给 Agent <span class="n">2</span>');
    expect(sec).toContain('已改为 03:00。');
    expect(count(sec, '标为已解决')).toBe(2);
    expect(card(html, sentCarried.body)).toContain('写在 v1，随 v2 提交');
    expect(card(html, sent.body)).toMatch(/<span class="row2-meta">v2 · 背景<\/span>/);
    expect(html).not.toContain('上一版没发出的批注');
    expect(html).toContain('之前的版本里还有 <b>2 条批注</b>没标为已解决，Agent 已回复其中 1 条');
  });

  it('没发出的（这一版已提交）：单独一区、只读、有说明，不给「标为已解决」；批注按钮数上它们', () => {
    const html = renderView(
      detail(3, { review: review(3, 'submitted'), page: { ...detail(3).page, status: 'reviewed' }, previousAnnotations: [sent, unsent] }),
    );
    const sentSec = sideSection(html, '上一版的批注 · 已发给 Agent');
    expect(sentSec).toContain(sent.body);
    expect(sentSec).not.toContain(unsent.body);
    expect(count(sentSec, '标为已解决')).toBe(1);
    const unsentSec = sideSection(html, '上一版没发出的批注');
    expect(unsentSec).toContain('上一版没发出的批注 <span class="n">1</span>');
    expect(unsentSec).toContain(
      '<p class="side-note">这些批注写在更早的版本上，没有随批阅提交过。Agent 发布下一版时会带过去，提交下一版时一起发给 Agent。</p>',
    );
    expect(unsentSec).toContain(unsent.body);
    expect(unsentSec).not.toContain('标为已解决');
    expect(unsentSec).not.toContain('<button');
    // 提交栏的「批注 N」：这一版 0 + 已发出未解决 1 + 没发出 1
    expect(html).toMatch(/class="btn sm fill anno-btn"[^>]*>.*?<span>批注 <b>2<\/b><\/span>/);
  });

  it('splitPrevious 按 submitted 分组；previousVersionText', () => {
    const { sent: s, unsent: u } = splitPrevious([sent, unsent, sentCarried]);
    expect(s.map((a) => a.id)).toEqual([sent.id, sentCarried.id]);
    expect(u.map((a) => a.id)).toEqual([unsent.id]);
    expect(previousVersionText(sent)).toBe('v2');
    expect(previousVersionText(sentCarried)).toBe('写在 v1，随 v2 提交');
    expect(previousVersionText(unsent)).toBe('v1');
  });
});

describe('旧版本页：按实际有没有提交显示', () => {
  const v1 = { version: 1, submitted: false, current: false };

  it('四种状态文案', () => {
    expect(annotationStatusText(anno({ version: 1, fromVersion: 1, submitted: true }), { ...v1, submitted: true })).toBe('v1 · 已随批阅提交');
    expect(annotationStatusText(anno({ version: 1, fromVersion: 1 }), v1)).toBe('v1 · 没有随批阅提交');
    expect(annotationStatusText(anno({ version: 2, fromVersion: 1, submitted: true }), v1)).toBe('v1 · 随第 2 版提交');
    expect(annotationStatusText(anno({ version: 2, fromVersion: 1 }), v1)).toBe('v1 · 没有随这一版提交，已带到第 2 版');
    // 后来带走的按写的那一版定位，不说明挂在哪
    expect(placementNote(anno({ version: 2, fromVersion: 1, placement: 'page', anchor: { type: 'block', block: '', section: null } }), v1)).toBeNull();
  });

  it('第 1 版提交过：写「已随批阅提交」；没提交过、后来带到第 3 版：写「没有随这一版提交，已带到第 3 版」；都不能编辑', () => {
    const done = renderView(detail(1, { review: review(1, 'submitted'), annotations: [anno({ version: 1, fromVersion: 1, submitted: true, body: '提交过的' })] }));
    expect(card(done, '提交过的')).toContain('v1 · 已随批阅提交');
    const moved = renderView(
      detail(1, {
        annotations: [anno({ version: 1, fromVersion: 1, body: '留在第一版的' }), anno({ version: 3, fromVersion: 1, body: '带走的' })],
      }),
    );
    expect(card(moved, '留在第一版的')).toContain('v1 · 没有随批阅提交');
    expect(card(moved, '带走的')).toContain('v1 · 没有随这一版提交，已带到第 3 版');
    expect(moved).not.toContain('已随批阅提交');
    expect(moved).not.toContain('>编辑</button>');
    expect(moved).not.toContain('mark needs');
    expect(moved).not.toContain('carried-banner');
  });

  it('旧版本页的版本下拉：「（最新）」挂在当前版本上', () => {
    const html = renderView(detail(1));
    expect(html).toContain('>v3（最新）</option>');
    expect(html).not.toContain('v1（最新）');
  });
});

describe('提交确认框的批注条数', () => {
  it('含带过来的，并说明其中几条来自更早的版本', () => {
    expect(annotationCountText([anno({ version: 3, fromVersion: 3 }), anno({ version: 3, fromVersion: 1 }), anno({ version: 3, fromVersion: 2 })])).toBe(
      '3 条（其中 2 条来自更早的版本）',
    );
    expect(annotationCountText([anno({ version: 3, fromVersion: 3 })])).toBe('1 条');
    expect(annotationCountText([])).toBe('0 条');
    expect(carriedSummary([anno({ version: 3, fromVersion: 3 })])).toEqual({ count: 0, from: null });
    expect(carriedSummary([anno({ version: 3, fromVersion: 2 }), anno({ version: 3, fromVersion: 2 })])).toEqual({ count: 2, from: 2 });
  });
});

describe('发现新版本以后', () => {
  const versions = VERSIONS.slice(0, 2);
  const labels = (opts: { value: number; label: string }[]) => opts.map((o) => o.label);

  it('版本下拉：没有冲突时最新是当前版本', () => {
    const opts = versionOptions(versions, 2, null);
    expect(opts.map((o) => o.value)).toEqual([2, 1]);
    expect(opts[0]!.label).toBe('v2（最新）');
    expect(opts[1]!.label).toMatch(/^v1 · /);
  });

  it('版本下拉：冲突后「（最新）」挂在新版本上，不在列表里就补一项；这一版不再标最新', () => {
    const opts = versionOptions(versions, 2, { latest: 3 });
    expect(opts.map((o) => o.value)).toEqual([3, 2, 1]);
    expect(opts[0]!.label).toBe('v3（最新）');
    expect(labels(opts).filter((l) => l.includes('最新'))).toEqual(['v3（最新）']);
    expect(opts[1]!.label).toMatch(/^v2 · /);
    // 新版本已经在列表里：不重复
    expect(versionOptions(VERSIONS, 2, { latest: 3 }).map((o) => o.value)).toEqual([3, 2, 1]);
    // 取不到最新版本号：谁也不标最新
    expect(labels(versionOptions(versions, 2, { latest: null })).some((l) => l.includes('最新'))).toBe(false);
  });

  it('冲突横幅：批注也会带到新版本、提交时一起发出，不再说留在这一版；没有批注时不提批注', () => {
    const fresh = { latest: 3, latestHasReview: false, latestSubmitted: false };
    expect(conflictNote(fresh, true)).toBe('你在这一版填的答案和总评会带到新版本（按题目预填）；你在这一版写的批注也会带到新版本，提交时一起发给 Agent。');
    expect(conflictNote(fresh, false)).toBe('你在这一版填的答案和总评会带到新版本（按题目预填）。');
    const draft = { latest: 3, latestHasReview: true, latestSubmitted: false };
    expect(conflictNote(draft, true)).toBe('新版本上已经有批阅草稿，去新版本继续即可。你在这一版写的批注也会带到新版本，提交时一起发给 Agent。');
    expect(conflictNote(draft, false)).toBe('新版本上已经有批阅草稿，去新版本继续即可。');
    const done = { latest: 3, latestHasReview: true, latestSubmitted: true };
    expect(conflictNote(done, true)).toBe('新版本的批阅已经提交了。你在这一版写的批注还没发给 Agent，Agent 发布下一版时会带过去，提交那一版时一起发出。');
    expect(conflictNote(done, false)).toBe('新版本的批阅已经提交了。');
    for (const c of [fresh, draft, done]) for (const has of [true, false]) expect(conflictNote(c, has)).not.toMatch(/留在这一版|上一版的批注/);
  });
});

describe('内容按纯文本显示', () => {
  it('批注、引用原文、章节名里的标签不会被当成 HTML', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const html = renderView(
      detail(3, {
        annotations: [
          anno({
            version: 3,
            fromVersion: 1,
            body: evil,
            placement: 'section',
            anchor: { type: 'text', block: 'b5', section: `<b>${evil}</b>`, quote: { exact: evil, prefix: '', suffix: '' } },
          }),
        ],
        previousAnnotations: [anno({ version: 2, fromVersion: 1, submitted: true, body: evil, agentReply: evil })],
      }),
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('挂在「&lt;b&gt;&lt;img src=x onerror=alert(1)&gt;&lt;/b&gt;」');
  });
});
