/**
 * 「不归我管，别跟了」「先放着」在批阅视图里：概要卡里的两个按钮、提交栏的「更多结论」、提交后的横幅和只读状态、
 * 进入下一份后的提示；汇报不受影响。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { PageDetailResponse, ReviewDTO } from '../../shared/web-api';

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('./PageQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PageQueue')>()),
  useReviewQueue: () => ({ queue: null, others: [], fresh: false, reload: () => {}, adopt: () => {} }),
}));

const { ReviewView } = await import('./ReviewView');
const { AdvanceNotice } = await import('./PageQueue');

const PLAN = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/example.md', import.meta.url)), 'utf8');
const REPORT = ['---', 'type: report', 'title: 周报', 'summary: 这周做了什么。', '---', '', '## 做了什么', '', '上线了。', ''].join('\n');

function detail(over: Partial<PageDetailResponse> = {}, source = PLAN): PageDetailResponse {
  return {
    page: {
      id: 'pg_1',
      slug: 'db-daily-backup',
      title: '数据库每日备份方案',
      summary: '摘要',
      status: 'pending',
      version: 1,
      folderId: null,
      path: '/',
      requiredCount: 2,
      keyName: 'laptop-agent',
      updatedAt: '2026-12-02T02:42:00Z',
      publishedAt: '2026-12-02T02:42:00Z',
      space: { id: 'sp_1', name: '个人基础设施' },
      breadcrumbs: [],
      versions: [{ version: 1, createdAt: '2026-12-02T02:42:00Z', keyName: 'laptop-agent' }],
      currentVersion: 1,
    },
    version: { version: 1, source, keyName: 'laptop-agent', createdAt: '2026-12-02T02:42:00Z', isCurrent: true },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
    ...over,
  };
}

function review(over: Partial<ReviewDTO> = {}): ReviewDTO {
  return {
    id: 'rv_1',
    version: 1,
    state: 'submitted',
    verdict: 'reject',
    exactVerdict: 'not_mine',
    comment: '',
    answers: {},
    updatedAt: '2026-12-02T03:00:00Z',
    submittedAt: '2026-12-02T03:00:00Z',
    collectedAt: null,
    collectedByKeyName: null,
    ...over,
  };
}

function wrap(node: ReactNode): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={['/p/pg_1']}>{node}</MemoryRouter>);
}

function renderView(data: PageDetailResponse): string {
  return wrap(<ReviewView data={data} parsed={parseBriefing(data.version.source)} onReload={() => {}} onGoVersion={() => {}} />);
}

const between = (html: string, start: string, end: string) => {
  const i = html.indexOf(start);
  if (i < 0) return '';
  const j = html.indexOf(end, i + start.length);
  return html.slice(i, j < 0 ? undefined : j);
};
const overview = (html: string) => between(html, '<section class="overview', '</section>');
const banners = (html: string) => between(html, 'class="r-banners"', '<section class="overview');
const bar = (html: string) => between(html, 'class="submit-bar', '<aside');

describe('可以批阅的方案', () => {
  it('概要卡「这是什么事」下面有两个结论按钮，说明点一下就交出去', () => {
    const ov = overview(renderView(detail()));
    const quick = between(ov, '<div class="ov-quick"', '</div>');
    expect(quick).toContain('role="group" aria-label="不用逐题作答的结论"');
    expect(quick).toMatch(/<button type="button" class="btn sm quick-btn" aria-describedby="[^"]+"><span class="mark drop"[^>]*>.*?<\/span>不归我管，别跟了<\/button>/);
    expect(quick).toMatch(/<button type="button" class="btn sm quick-btn" aria-describedby="[^"]+"><span class="mark hold"[^>]*>.*?<\/span>先放着<\/button>/);
    expect(quick).toContain('点一下就交给 Agent，不用作答；取走之前可以撤回');
    // 在摘要后面、「需要你决定」前面
    expect(ov.indexOf('ov-summary')).toBeLessThan(ov.indexOf('ov-quick'));
    expect(ov.indexOf('ov-quick')).toBeLessThan(ov.indexOf('需要你决定'));
  });

  it('提交栏：三个结论左边是「更多」（菜单默认收着），读屏名称写全', () => {
    const b = bar(renderView(detail()));
    expect(b).toMatch(
      /<div class="btns"><div class="dropdown more-verdicts"><button type="button" class="btn more-btn" aria-label="更多结论：不归我管，别跟了；先放着" title="更多结论：不归我管，别跟了；先放着" aria-haspopup="menu" aria-expanded="false"><svg[^>]*>.*?<\/svg><span class="more-lbl">更多<\/span><\/button><\/div><button type="button" class="btn danger">否决<\/button>/,
    );
    expect(b).not.toContain('role="menu"');
  });

  it('汇报没有这两个结论：概要卡和提交栏都没有', () => {
    const html = renderView(detail({ page: { ...detail().page, requiredCount: 0 } }, REPORT));
    expect(html).not.toContain('ov-quick');
    expect(html).not.toContain('more-verdicts');
    expect(bar(html)).toContain('btns ack');
  });
});

describe('提交之后', () => {
  it('不归我管，别跟了（没取走）：横幅写结论原话，按钮是「撤回」；概要卡里没有按钮了；提交栏写结论', () => {
    const html = renderView(detail({ page: { ...detail().page, status: 'reviewed' }, review: review() }));
    const b = banners(html);
    expect(b).toContain('<div class="banner not_mine">');
    expect(b).toMatch(/结论 <span class="verdict v-not_mine"><span class="mark drop" aria-hidden="true"><svg[^>]*>.*?<\/svg><\/span>不归我管，别跟了<\/span>。/);
    expect(b).toContain('取走之前你还可以撤回；取走后 Agent 停止跟进这件事，并归档这个页面。');
    expect(b).not.toContain('Agent 发布新版本时会回到');
    expect(b).toContain('>撤回</button>');
    expect(b).not.toContain('修改批阅');
    expect(html).not.toContain('ov-quick');
    expect(bar(html)).toContain('结论：不归我管，别跟了 · 已答 0/4 题');
    expect(bar(html)).toContain('>撤回</button>');
  });

  it('先放着、已被取走：横幅写「取走了批阅结果（结论 先放着）」', () => {
    const html = renderView(
      detail({ page: { ...detail().page, status: 'collected' }, review: review({ exactVerdict: 'on_hold', collectedAt: '2026-12-02T04:00:00Z', collectedByKeyName: 'laptop-agent' }) }),
    );
    expect(banners(html)).toMatch(/取走了批阅结果（结论 <span class="verdict v-on_hold"><span class="mark hold"[^>]*>.*?<\/span>先放着<\/span>）/);
  });

  it('旧服务端（没有 exactVerdict）的否决照旧显示否决和「修改批阅」', () => {
    const html = renderView(detail({ page: { ...detail().page, status: 'reviewed' }, review: review({ exactVerdict: undefined, comment: '不做' }) }));
    expect(banners(html)).toContain('<div class="banner reject">');
    expect(banners(html)).toContain('>否决</span>');
    expect(banners(html)).toContain('修改批阅');
  });

  it('进入下一份后的提示写结论原话', () => {
    const html = wrap(<AdvanceNotice from={{ id: 'pg_a', title: '迁移日志', verdict: 'on_hold' }} msgId="m" onDismiss={() => {}} />);
    expect(html).toMatch(/已提交「<b class="adv-title">迁移日志<\/b>」，结论 <span class="verdict v-on_hold">.*?先放着<\/span>/);
  });
});
