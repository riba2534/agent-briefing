/**
 * 细项（minor: true）在批阅页上：正文里收成一行「细项：题干，按推荐：…」带「改」，作答过的展开并标出和推荐不一样，
 * 概要卡只列主要的题、下面「另有 N 项细节」，进度只算主要的题，收起时也标出和上一版比的变化；只读时按钮写「展开」。
 */
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { DecisionAnswer, ReviewAnswers } from '../../shared/briefing/types';
import type { PageDetailResponse, ReviewDTO } from '../../shared/web-api';

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('./PageQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PageQueue')>()),
  useReviewQueue: () => ({ queue: null, others: [], fresh: false, reload: () => {}, adopt: () => {} }),
}));

const { ReviewView } = await import('./ReviewView');

/** 主要的题 storage（必答）、retention（可不答），细项 format（单选）、label（填空）。 */
const SOURCE = [
  '---',
  'title: 备份方案',
  'summary: 要你定存哪。',
  '---',
  '',
  '要你定存在哪。',
  '',
  '```decision\nid: storage\nquestion: 存到哪里？\ntype: single\noptions: [对象存储, 家里的 NAS]\nrecommended: 对象存储\n```',
  '',
  '```decision\nid: format\nquestion: 压缩格式？\ntype: single\noptions: [zstd, gzip]\nrecommended: zstd\nminor: true\n```',
  '',
  '```decision\nid: retention\nquestion: 保留多久？\ntype: single\noptions: [7 天, 30 天]\nrecommended: 30 天\nrequired: false\n```',
  '',
  '```decision\nid: label\nquestion: 文件名前缀？\ntype: text\nminor: true\n```',
  '',
].join('\n');

function ans(selected: string[], extra: Partial<DecisionAnswer> = {}): DecisionAnswer {
  return { selected, other: null, text: null, note: null, ...extra };
}

function review(answers: ReviewAnswers, over: Partial<ReviewDTO> = {}): ReviewDTO {
  return {
    id: 'rv_1',
    version: 1,
    state: 'draft',
    verdict: null,
    comment: '',
    answers,
    updatedAt: '2026-12-02T03:00:00Z',
    submittedAt: null,
    collectedAt: null,
    collectedByKeyName: null,
    ...over,
  };
}

function detail(over: Partial<PageDetailResponse> = {}): PageDetailResponse {
  return {
    page: {
      id: 'pg_1',
      slug: 'backup',
      title: '备份方案',
      summary: '要你定存哪。',
      status: 'pending',
      version: 1,
      folderId: null,
      path: '/',
      requiredCount: 1,
      keyName: 'agent',
      updatedAt: '2026-12-02T02:42:00Z',
      publishedAt: '2026-12-02T02:42:00Z',
      space: { id: 'sp_1', name: '空间' },
      breadcrumbs: [],
      versions: [{ version: 1, createdAt: '2026-12-02T02:42:00Z', keyName: 'agent' }],
      currentVersion: 1,
    },
    version: { version: 1, source: SOURCE, keyName: 'agent', createdAt: '2026-12-02T02:42:00Z', isCurrent: true },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
    ...over,
  };
}

function render(data: PageDetailResponse): string {
  const node: ReactNode = <ReviewView data={data} parsed={parseBriefing(data.version.source)} onReload={() => {}} onGoVersion={() => {}} />;
  return renderToStaticMarkup(<MemoryRouter initialEntries={['/p/pg_1']}>{node}</MemoryRouter>);
}

/** 正文里某道题（卡片或收起的一行）的 HTML：从 id="dec-<id>" 到下一道题或正文结束。 */
function decHtml(html: string, id: string): string {
  const start = html.lastIndexOf('<div', html.indexOf(`id="dec-${id}"`));
  const rest = html.slice(start);
  const end = rest.slice(1).search(/<div class="(dec|dec-mini)[ "]|<\/article>/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

function overview(html: string): string {
  const start = html.indexOf('<section class="overview');
  return html.slice(start, html.indexOf('</section>', start));
}

const text = (s: string) => s.replace(/<[^>]+>/g, '');

describe('正文里的细项', () => {
  it('没作答的细项收成一行：「细项：题干，按推荐：推荐项」和「改」；填空细项「不填就跳过」和「填写」', () => {
    const html = render(detail());
    const format = decHtml(html, 'format');
    expect(format).toMatch(/^<div class="dec-mini" id="dec-format">/);
    expect(text(format)).toBe('细项：压缩格式？，按推荐：zstd改');
    expect(format).toContain('<button type="button" class="btn sm fill mini-open" aria-label="改细项：压缩格式？">改</button>');
    const label = decHtml(html, 'label');
    expect(text(label)).toBe('细项：文件名前缀？，不填就跳过填写');
    // 收起的细项不出现选项
    expect(format).not.toContain('class="opt');
  });

  it('主要的题照常是完整的卡片，编号只数主要的题', () => {
    const html = render(detail());
    expect(decHtml(html, 'storage')).toMatch(/^<div class="dec" id="dec-storage">/);
    expect(decHtml(html, 'storage')).toContain('<span class="num" aria-hidden="true">1</span>');
    expect(decHtml(html, 'retention')).toContain('<span class="num" aria-hidden="true">2</span>');
    expect(decHtml(html, 'retention')).toContain('<span class="sr-only">第 2 题：</span>');
  });

  it('作答过的细项展开：卡片编号位写「细」，标「细项，不改就按推荐办」，选的和推荐不一样时标出来；作答过的不给「收起」', () => {
    const html = render(detail({ review: review({ format: ans(['o2']) }) }));
    const format = decHtml(html, 'format');
    expect(format).toMatch(/^<div class="dec minor" id="dec-format">/);
    expect(format).toContain('<span class="num" aria-hidden="true">细</span>');
    expect(format).toContain('<span class="sr-only">细项：</span>');
    expect(format).toContain('<span class="chip">细项，不改就按推荐办</span>');
    expect(format).toContain('<span class="chip outline rec-diff">和推荐不一样</span>');
    expect(format).not.toContain('minor-close');
    // 选了推荐的不标
    expect(decHtml(render(detail({ review: review({ format: ans(['o1']) }) })), 'format')).not.toContain('和推荐不一样');
  });

  it('只写了备注的细项也展开（用户对它有话说）', () => {
    const html = render(detail({ review: review({ label: ans([], { note: '用主机名' }) }) }));
    expect(decHtml(html, 'label')).toMatch(/^<div class="dec minor" id="dec-label">/);
  });

  it('收起时也标出和上一版比的变化（推荐变了、新增）', () => {
    const html = render(
      detail({
        versionDiff: { base: 1, sections: [], decisions: [{ id: 'format', changes: ['recommended'] }, { id: 'label', changes: ['added'] }], removedDecisions: [], header: [] },
      }),
    );
    expect(decHtml(html, 'format')).toContain('<span class="chip vd-tag changed">推荐变了</span>');
    expect(decHtml(html, 'label')).toContain('<span class="chip vd-tag added">新增</span>');
  });

  it('只读（已提交）：收起的细项按钮写「展开」', () => {
    const html = render(detail({ review: review({ storage: ans(['o1']) }, { state: 'submitted', verdict: 'approve', submittedAt: '2026-12-02T03:00:00Z' }) }));
    expect(decHtml(html, 'format')).toContain('aria-label="展开细项：压缩格式？">展开</button>');
    // 「已答 x/y 题」不数没作答的细项
    expect(html).toContain('已答 1/2 题');
  });
});

describe('概要卡', () => {
  it('题目清单只列主要的题，下面一行「另有 2 项细节，不改就按推荐办」（默认收起）；必答只数主要的题', () => {
    const ov = overview(render(detail()));
    const rows = [...ov.matchAll(/<button type="button" class="todo glass-row[^"]*">/g)];
    expect(rows).toHaveLength(2);
    expect(ov).toContain('存到哪里？');
    expect(ov).toContain('保留多久？');
    expect(ov).not.toContain('压缩格式？');
    expect(ov).toContain('需要你决定 · 必答 0/1');
    expect(ov).toMatch(/<button type="button" class="ov-minor-toggle" aria-expanded="false">.*另有 2 项细节，不改就按推荐办<\/button>/);
    expect(ov).not.toContain('minor-list');
  });

  it('提交栏的进度只算主要的题；「下一题」不算收起的细项', () => {
    const html = render(detail({ review: review({ storage: ans(['o1']), retention: ans(['o2']) }) }));
    expect(html).toContain('必答 <b>1</b>/<b>1</b>');
    // 主要的题都答了，剩下的都是收起的细项：没有「下一题」
    expect(html).not.toContain('class="btn sm fill next-btn"');
  });

  it('没有细项的页面没有「另有 N 项细节」，也没有收起的行', () => {
    const plain = SOURCE.replace(/\nminor: true/g, '');
    const html = render(detail({ version: { version: 1, source: plain, keyName: 'agent', createdAt: '2026-12-02T02:42:00Z', isCurrent: true } }));
    expect(html).not.toContain('ov-minor');
    expect(html).not.toContain('dec-mini');
    expect(decHtml(html, 'format')).toContain('<span class="num" aria-hidden="true">2</span>');
  });
});

/** 第 1 版的批阅（已提交）：format 当时的推荐和选项、各题答案。 */
function prevReview(over: { formatRec?: string[]; formatOptions?: Record<string, string>; answers?: ReviewAnswers } = {}): PageDetailResponse['previousReview'] {
  return {
    version: 1,
    answers: over.answers ?? { storage: ans(['o1']) },
    comment: '',
    submitted: true,
    decisions: {
      storage: { question: '存到哪里？', recommended: ['o1'], options: { o1: '对象存储', o2: '家里的 NAS' } },
      format: { question: '压缩格式？', recommended: over.formatRec ?? ['o1'], options: over.formatOptions ?? { o1: 'zstd', o2: 'gzip' } },
      retention: { question: '保留多久？', recommended: ['o2'], options: { o1: '7 天', o2: '30 天' } },
      label: { question: '文件名前缀？', recommended: [], options: {} },
    },
  };
}

/** 概要卡主清单（「另有 N 项细节」之前）的 HTML。 */
function mainList(html: string): string {
  const ov = overview(html);
  const start = ov.indexOf('<div class="todo-list">');
  const end = ov.indexOf('<div class="ov-minor">');
  return ov.slice(start, end < 0 ? undefined : end);
}

describe('要看一眼的细项', () => {
  it('场景 A：推荐和上次见到的不一样、机主没表过态：不收起，卡片写明推荐从什么改成什么；概要卡列在主清单里标原因；「下一题」不跳过它', () => {
    const html = render(detail({ previousReview: prevReview({ formatRec: ['o2'] }), review: review({ storage: ans(['o1']), retention: ans(['o2']) }) }));
    const format = decHtml(html, 'format');
    expect(format).toMatch(/^<div class="dec minor" id="dec-format">/);
    expect(text(format)).toContain('推荐和第 1 版不同：当时是「gzip」，现在是「zstd」');
    const list = mainList(html);
    expect(list).toContain('压缩格式？');
    expect(text(list)).toContain('推荐和第 1 版不同：当时是「gzip」，现在是「zstd」');
    expect(list).toContain('<span class="opt-tag">（细项）</span>');
    expect(overview(html)).toContain('另有 1 项细节，不改就按推荐办');
    // 主要的题都答了，还剩要看一眼的细项：「下一题」还在，进度环不打勾
    expect(html).toContain('class="btn sm fill next-btn"');
    expect(html).not.toContain('ring-check');
  });

  it('场景 B：上一版亲手答过、这一版推荐变了：概要卡主清单里标「推荐已改为 …」，不藏在「另有 N 项细节」里', () => {
    const html = render(detail({ previousReview: prevReview({ formatRec: ['o2'], answers: { storage: ans(['o1']), format: ans(['o2']) } }) }));
    const list = mainList(html);
    expect(text(list)).toContain('压缩格式？');
    expect(text(list)).toContain('你选：gzip');
    expect(text(list)).toContain('推荐已改为 zstd');
    expect(decHtml(html, 'format')).toContain('推荐已改');
  });

  it('场景 C：上一版亲手选的选项这一版没了：不收起，概要卡主清单写上一版选的已经没有了', () => {
    const html = render(
      detail({ previousReview: prevReview({ formatOptions: { o1: 'zstd', o2: 'gzip', o9: 'lz4' }, answers: { storage: ans(['o1']), format: ans(['o9']) } }) }),
    );
    expect(decHtml(html, 'format')).toMatch(/^<div class="dec minor" id="dec-format">/);
    expect(text(mainList(html))).toContain('第 1 版选的「lz4」这一版已经没有了，需要重新选');
  });

  it('推荐没变、以前也没答过：照常收起', () => {
    const html = render(detail({ previousReview: prevReview() }));
    expect(decHtml(html, 'format')).toMatch(/^<div class="dec-mini" id="dec-format">/);
    expect(mainList(html)).not.toContain('压缩格式？');
  });
});

describe('提交以后的只读页', () => {
  const submittedWith = (verdict: 'approve' | 'reject', exactVerdict?: 'not_mine') =>
    render(detail({ review: review({ storage: ans(['o1']) }, { state: 'submitted', verdict, exactVerdict, submittedAt: '2026-12-02T03:00:00Z' }) }));

  it('否决、不归我管之后：收起的细项和概要卡不说按推荐办，只说没展开', () => {
    for (const html of [submittedWith('reject'), submittedWith('reject', 'not_mine')]) {
      expect(text(decHtml(html, 'format'))).toBe('细项：压缩格式？，没展开（推荐：zstd）展开');
      expect(text(decHtml(html, 'label'))).toBe('细项：文件名前缀？，没展开展开');
      expect(overview(html)).toMatch(/aria-expanded="false">.*另有 2 项细节<\/button>/);
      expect(overview(html)).not.toContain('按推荐办');
    }
  });

  it('同意之后照旧写按推荐', () => {
    const html = submittedWith('approve');
    expect(text(decHtml(html, 'format'))).toBe('细项：压缩格式？，按推荐：zstd展开');
    expect(overview(html)).toContain('另有 2 项细节，不改就按推荐办');
  });
});

describe('带提示的细项在提交以后', () => {
  /** 场景 C 的上一版：format 选过 lz4（这一版没有了）。 */
  const prevC = () => prevReview({ formatOptions: { o1: 'zstd', o2: 'gzip', o9: 'lz4' }, answers: { storage: ans(['o1']), format: ans(['o9']) } });
  const submittedWith = (verdict: 'approve' | 'reject', exactVerdict: 'on_hold' | undefined, previousReview: PageDetailResponse['previousReview']) =>
    render(detail({ previousReview, review: review({ storage: ans(['o1']) }, { state: 'submitted', verdict, exactVerdict, submittedAt: '2026-12-02T03:00:00Z' }) }));

  it('否决、先放着：不再写「不改就按现在的推荐办」、不带待处理记号，和普通细项一样只写没展开', () => {
    for (const html of [submittedWith('reject', undefined, prevC()), submittedWith('reject', 'on_hold', prevReview({ formatRec: ['o2'] }))]) {
      expect(text(decHtml(html, 'format'))).toBe('细项：压缩格式？，没展开（推荐：zstd）展开');
      expect(html).not.toContain('不改就按现在的推荐办');
      expect(html).not.toContain('推荐和第 1 版不同');
      expect(html).not.toContain('minor-notice');
      expect(mainList(html)).not.toContain('压缩格式？');
    }
  });

  it('同意、机主没动这道细项：写按推荐办，不是「未作答」，没有待处理记号', () => {
    for (const prev of [prevC(), prevReview({ formatRec: ['o2'] })]) {
      const html = submittedWith('approve', undefined, prev);
      expect(text(decHtml(html, 'format'))).toBe('细项：压缩格式？，按推荐：zstd展开');
      expect(mainList(html)).not.toContain('压缩格式？');
      expect(html).not.toContain('minor-notice');
    }
  });
});
