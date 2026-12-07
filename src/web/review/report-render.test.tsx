/**
 * 汇报（这一版 front matter 的 type 是 report）的批阅视图：页头的「汇报」和待阅/已阅、汇报概要卡（结果、相关链接）、
 * 只有一个「已阅」按钮的提交栏、提交后的提示、已阅之后和只读的状态；方案的样子不变。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { FrontMatter, RelatedLink } from '../../shared/briefing/types';
import type { AnnotationDTO, PageDetailResponse, ReviewDTO } from '../../shared/web-api';

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('./PageQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PageQueue')>()),
  useReviewQueue: () => ({ queue: null, others: [], fresh: false, reload: () => {}, adopt: () => {} }),
}));

const { ReviewView } = await import('./ReviewView');
const { ReportOverview } = await import('./Overview');
const { AdvanceNotice, NextUp } = await import('./PageQueue');

const planSource = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/example.md', import.meta.url)), 'utf8');

const REPORT = [
  '---',
  'type: report',
  'title: 汇报页面上线',
  'summary: 给 Agent Briefing 加了「汇报」类页面，已经上线。',
  'outcome: done',
  'links:',
  '  - { label: "PR #13", url: https://github.com/riba2534/agent-briefing/pull/13 }',
  '  - https://site.example.com',
  'stage: { steps: [开发, 上线, 验证], current: 验证 }',
  '---',
  '',
  '## 做了什么',
  '',
  '- [x] 页头加了「汇报」',
  '',
  '## 结果',
  '',
  '上线了，线上验证通过。',
  '',
  '## 下一步',
  '',
  '观察一周。',
  '',
].join('\n');

const VERSIONS = [1, 2].map((v) => ({ version: v, createdAt: `2026-12-0${v}T02:42:00Z`, keyName: 'laptop-agent' }));

/** 查看第 view 版（最新是第 2 版）。 */
function detail(over: Partial<PageDetailResponse> = {}, source = REPORT, view = 2): PageDetailResponse {
  return {
    page: {
      id: 'pg_1',
      slug: 'report-pages',
      title: '汇报页面上线',
      summary: '摘要',
      status: 'pending',
      version: 2,
      folderId: null,
      path: '/',
      requiredCount: 0,
      keyName: 'laptop-agent',
      updatedAt: '2026-12-02T02:42:00Z',
      space: { id: 'sp_1', name: '个人基础设施' },
      breadcrumbs: [],
      versions: VERSIONS,
      currentVersion: 2,
    },
    version: { version: view, source, keyName: 'laptop-agent', createdAt: '2026-12-02T02:42:00Z', isCurrent: view === 2 },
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
function anno(over: Partial<AnnotationDTO> = {}): AnnotationDTO {
  seq += 1;
  return {
    id: `an_${seq}`,
    version: 2,
    fromVersion: 2,
    anchor: { type: 'text', block: 'b4', section: '结果', quote: { exact: '线上验证通过', prefix: '', suffix: '' } },
    kind: 'comment',
    body: `批注 ${seq}`,
    status: 'open',
    agentReply: null,
    agentReplyVersion: null,
    createdAt: '2026-12-02T03:00:00Z',
    updatedAt: '2026-12-02T03:00:00Z',
    placement: null,
    submitted: false,
    ...over,
  };
}

function review(over: Partial<ReviewDTO> = {}): ReviewDTO {
  return {
    id: 'rv_2',
    version: 2,
    state: 'submitted',
    verdict: 'approve',
    comment: '',
    answers: {},
    updatedAt: '2026-12-02T03:00:00Z',
    submittedAt: '2026-12-02T03:00:00Z',
    collectedAt: null,
    collectedByKeyName: null,
    ...over,
  };
}

const between = (html: string, start: string, end: string) => {
  const i = html.indexOf(start);
  if (i < 0) return '';
  const j = html.indexOf(end, i + start.length);
  return html.slice(i, j < 0 ? undefined : j);
};
const header = (html: string) => between(html, '<header class="r-header"', '</header>');
const overview = (html: string) => between(html, '<section class="overview', '</section>');
const bar = (html: string) => between(html, 'class="submit-bar', '<aside');
const count = (html: string, s: string) => html.split(s).length - 1;

describe('汇报：待阅', () => {
  const html = renderView(detail());

  it('页头：状态旁标「汇报」，状态是「待阅」', () => {
    expect(header(html)).toContain(
      '<div class="r-status"><span class="chip type-tag">汇报</span><span class="status is-pending"><span class="mark needs" aria-hidden="true"></span>待阅</span></div>',
    );
    expect(header(html)).not.toContain('待批阅');
  });

  it('概要卡：汇报了什么 + 结果、阶段条、相关链接、不需要你做决定；没有选择题的东西', () => {
    const ov = overview(html);
    expect(ov).toContain('<div class="ov-label">汇报了什么</div>');
    expect(ov).toContain('给 Agent Briefing 加了「汇报」类页面，已经上线。');
    expect(ov).toMatch(/<span class="rp-outcome oc-done"><span class="rp-k">结果<\/span><span class="mark done ok" aria-hidden="true"><svg[^>]*>.*?<\/svg><\/span>完成<\/span>/);
    expect(ov).toMatch(/step cur.*验证/);
    expect(ov).toContain('<div class="ov-label">相关链接</div>');
    expect(ov).toContain(
      '<li><a class="rp-link glass-row" href="https://github.com/riba2534/agent-briefing/pull/13" target="_blank" rel="noopener noreferrer"><span class="rp-link-text">PR #13</span><span class="link-domain">（github.com）</span></a></li>',
    );
    // 没写 label：用域名，旁边不再重复
    expect(ov).toContain(
      '<li><a class="rp-link glass-row" href="https://site.example.com/" target="_blank" rel="noopener noreferrer"><span class="rp-link-text">site.example.com</span></a></li>',
    );
    expect(ov).toContain('不需要你做决定');
    expect(ov).toContain('看完点「已阅」就行');
    for (const s of ['需要你决定', '必答', '全部按推荐', 'Agent 推荐', '这是什么事']) expect(ov).not.toContain(s);
  });

  it('提交栏：没有进度环和必答，只有一个主按钮「已阅」，批注按钮和总评照旧', () => {
    const b = bar(html);
    expect(b).toContain('aria-label="标为已阅"');
    expect(count(b, 'class="btn primary"')).toBe(1);
    expect(b).toContain(
      '<div class="btns ack"><button type="button" class="btn primary" aria-label="已阅"><span class="lbl-long">已阅</span><span class="lbl-short">已阅</span></button></div>',
    );
    for (const s of ['class="ring"', '必答', '否决', '要求修改', '同意并提交', 'next-btn', 'class="btn danger"', 'class="btn warn"']) expect(b).not.toContain(s);
    expect(b).toMatch(/<button type="button" class="btn sm fill anno-btn" aria-expanded="false">/);
    expect(b).toContain('aria-controls="review-comment" aria-label="总评">总评</button>');
    expect(b).toMatch(/<input id="review-comment" class="input comment" aria-label="总评" placeholder="总评（可选）"/);
    // 点一下就提交：页面上没有确认弹窗
    expect(html).not.toContain('确认提交');
    expect(html).not.toContain('class="modal');
  });

  it('有批注、总评时按钮写明一起提交（条数含从更早版本带过来的）；窄屏用短说法，读屏名称写全', () => {
    const carried = anno({ fromVersion: 1, placement: 'quote' });
    const notes = renderView(detail({ annotations: [anno(), carried] }));
    expect(bar(notes)).toContain(
      '<button type="button" class="btn primary" aria-label="已阅，提交 2 条批注"><span class="lbl-long">已阅，提交 2 条批注</span><span class="lbl-short">已阅 · 2 条批注</span></button>',
    );
    // 带过来的批注：点「已阅」时一起发出
    expect(notes).toContain('点「已阅」时一起发出。');

    const draft = review({ state: 'draft', verdict: null, comment: '补一句', submittedAt: null });
    const said = renderView(detail({ review: draft }));
    expect(bar(said)).toContain('aria-label="已阅，提交总评"><span class="lbl-long">已阅，提交总评</span><span class="lbl-short">已阅 · 总评</span>');

    const both = renderView(detail({ review: draft, annotations: [anno(), carried] }));
    expect(bar(both)).toContain('aria-label="已阅，提交 2 条批注和总评"><span class="lbl-long">已阅，提交 2 条批注和总评</span><span class="lbl-short">已阅 · 2 条批注和总评</span>');
  });

  it('侧栏的空状态说批注会和「已阅」一起交给 Agent', () => {
    expect(html).toContain('批注会和「已阅」一起交给 Agent。');
    expect(html).not.toContain('批注会和你的选择一起提交');
  });
});

describe('汇报：已阅之后、只读', () => {
  const submittedAnno = anno({ submitted: true });

  it('已阅、Agent 还没取走：「批注 N 条」（左边的状态已经写了已阅），可以撤回已阅、复制提示', () => {
    const html = renderView(detail({ review: review(), annotations: [submittedAnno], page: { ...detail().page, status: 'reviewed' } }));
    expect(header(html)).toMatch(/<span class="chip type-tag">汇报<\/span><span class="status is-reviewed">.*已阅<\/span>/);
    const b = bar(html);
    expect(b).toContain('aria-label="汇报状态"');
    expect(b).toContain('<span class="grow">批注 1 条</span>');
    expect(b).toContain('撤回已阅');
    expect(b).toContain('复制给 Agent 的提示');
    expect(b).not.toContain('btns ack');
    expect(html).toMatch(/<div class="banner ack">.*你.*标为 <span class="verdict v-ack">.*已阅<\/span>，提交了 1 条批注。/);
    for (const s of ['修改批阅', '结论：', '提交了批阅']) expect(html).not.toContain(s);
    // 已经看过了：概要卡不再说「看完点已阅」
    expect(overview(html)).not.toContain('不需要你做决定');
  });

  it('Agent 取走后：「Agent 某时取走 · 已阅 · 批注 N 条」+ 只读', () => {
    const html = renderView(
      detail({
        review: review({ collectedAt: '2026-12-02T03:03:00Z', collectedByKeyName: 'laptop-agent', comment: '辛苦' }),
        annotations: [submittedAnno],
        page: { ...detail().page, status: 'collected' },
      }),
    );
    expect(bar(html)).toMatch(/已被取走<\/span><span class="grow">laptop-agent .*取走 · 已阅 · 批注 1 条<\/span>/);
    expect(bar(html)).toContain('只读');
    expect(html).not.toContain('撤回已阅');
    expect(html).toMatch(/取走了结果（<span class="verdict v-ack">.*已阅<\/span>，1 条批注和总评）。/);
    expect(html).toContain('<div class="said">总评：辛苦</div>');
  });

  it('旧版本：标「汇报」和「旧版本 · 只读」，只能去看最新版', () => {
    const html = renderView(detail({}, REPORT, 1));
    expect(header(html)).toMatch(/<span class="chip type-tag">汇报<\/span><span class="status">.*旧版本 · 只读<\/span>/);
    expect(bar(html)).toContain('第 1 版是旧版本，没有点过「已阅」');
    expect(bar(html)).toContain('查看最新版');
    expect(bar(html)).not.toContain('btns ack');
  });

  it('已归档：恢复后才能点「已阅」', () => {
    const html = renderView(detail({ page: { ...detail().page, status: 'archived' } }));
    expect(bar(html)).toContain('页面已归档，恢复后才能点「已阅」');
    expect(html).toContain('归档后不能点「已阅」');
    expect(bar(html)).toContain('恢复');
  });
});

describe('汇报概要卡：结果状态和相关链接', () => {
  const fm = (over: Partial<FrontMatter>): FrontMatter => ({ ...parseBriefing(REPORT).frontMatter!, ...over });
  const card = (f: FrontMatter, editable = true, origin: string | null = null) => wrap(<ReportOverview frontMatter={f} editable={editable} origin={origin} />);
  const link = (url: string, label: string | null = null): RelatedLink => ({ url, label, line: 1 });

  it('结果状态：完成绿色对勾、部分完成和受阻橙色、失败红色', () => {
    expect(card(fm({ outcome: 'partial' }))).toContain('<span class="rp-outcome oc-partial"><span class="rp-k">结果</span><span class="mark oc-partial" aria-hidden="true"></span>部分完成</span>');
    expect(card(fm({ outcome: 'blocked' }))).toContain('<span class="rp-outcome oc-blocked"><span class="rp-k">结果</span><span class="mark oc-blocked" aria-hidden="true"></span>受阻</span>');
    expect(card(fm({ outcome: 'failed' }))).toMatch(/<span class="rp-outcome oc-failed"><span class="rp-k">结果<\/span><span class="mark reject" aria-hidden="true"><svg[^>]*>.*?<\/svg><\/span>失败<\/span>/);
  });

  it('只接受 http(s)：其他协议、带用户名密码的地址不显示', () => {
    const bad = [link('javascript:alert(1)', '点我'), link('mailto:ops@example.com'), link('ftp://example.com/x'), link('data:text/html,hi'), link('https://paypal.com@evil.example/')];
    const none = card(fm({ links: bad }));
    expect(none).not.toContain('相关链接');
    expect(none).not.toMatch(/href="(?!https?:)/);
    const one = card(fm({ links: [...bad, link('http://example.com/a', '<script>x</script>')] }));
    expect(count(one, 'class="rp-link glass-row"')).toBe(1);
    expect(one).toContain('<span class="rp-link-text">&lt;script&gt;x&lt;/script&gt;</span><span class="link-domain">（example.com）</span>');
  });

  it('文字恰好是域名时不重复；像网址但去向不同时标出真实域名', () => {
    expect(card(fm({ links: [link('https://example.com/a', 'example.com')] }))).toContain('<span class="rp-link-text">example.com</span></a>');
    expect(card(fm({ links: [link('https://evil.example/x', 'https://github.com')] }))).toContain(
      '<span class="rp-link-text">https://github.com</span><span class="link-domain">（evil.example）</span>',
    );
  });

  it('指向本站应用页面的在应用里打开，本站接口照旧新标签页打开', () => {
    const html = card(
      fm({ links: [link('https://briefing.example.com/p/pg_2?v=1', '上一份汇报'), link('https://briefing.example.com/api/v1/pages', '接口')] }),
      true,
      'https://briefing.example.com',
    );
    expect(html).toMatch(/<a class="rp-link glass-row" href="\/p\/pg_2\?v=1"[^>]*><span class="rp-link-text">上一份汇报<\/span>/);
    expect(html).not.toMatch(/href="\/p\/pg_2\?v=1"[^>]*target=/);
    expect(html).toContain('<a class="rp-link glass-row" href="https://briefing.example.com/api/v1/pages" target="_blank" rel="noopener noreferrer">');
  });

  it('没写结果和链接：摘要和「不需要你做决定」撑起卡片；只读时只剩摘要', () => {
    const plain = card(fm({ outcome: null, links: [], stage: null }));
    expect(plain).toContain('<p class="ov-summary">给 Agent Briefing 加了「汇报」类页面，已经上线。</p>');
    expect(plain).toContain('<div class="rp-ask">');
    for (const s of ['rp-outcome', '相关链接', 'stepper']) expect(plain).not.toContain(s);
    const readonly = card(fm({ outcome: null, links: [], stage: null }), false);
    expect(readonly).toContain('ov-summary');
    expect(readonly).not.toContain('rp-ask');
  });
});

describe('提交后：自动进入下一份时的提示', () => {
  const notice = (from: Parameters<typeof AdvanceNotice>[0]['from']) => wrap(<AdvanceNotice from={from} msgId="m" onDismiss={() => {}} />);

  it('上一份是汇报：「已阅「标题」」，有批注时接「，提交了 N 条批注」，读屏说明跟着改', () => {
    const html = notice({ id: 'pg_a', title: '迁移日志', verdict: 'approve', type: 'report', feedback: { annotations: 2, comment: false } });
    expect(html).toContain('<section class="banner ack adv" aria-label="上一份已阅">');
    expect(html).toMatch(
      /<div class="grow" id="m"><span class="verdict v-ack"><span class="mark done" aria-hidden="true"><svg[^>]*>.*?<\/svg><\/span>已阅<\/span>「<b class="adv-title">迁移日志<\/b>」，提交了 2 条批注<span class="sr-only">。现在打开的是下一份待处理的页面。<\/span><\/div>/,
    );
    expect(html).toContain('aria-label="返回查看上一份：迁移日志"');
    expect(html).not.toContain('已提交「');
  });

  it('没有批注和总评时只写「已阅「标题」」；只有总评时写「提交了总评」；标题按纯文本', () => {
    const plain = notice({ id: 'pg_a', title: '<b>x</b>', verdict: 'approve', type: 'report', feedback: { annotations: 0, comment: false } });
    expect(plain).toContain('「<b class="adv-title">&lt;b&gt;x&lt;/b&gt;</b>」<span class="sr-only">');
    expect(notice({ id: 'pg_a', title: 't', verdict: 'approve', type: 'report', feedback: { annotations: 0, comment: true } })).toContain('」，提交了总评<span');
  });

  it('上一份是方案：照旧', () => {
    const html = notice({ id: 'pg_a', title: '迁移日志', verdict: 'revise' });
    expect(html).toContain('<section class="banner ok adv" aria-label="上一份已提交">');
    expect(html).toContain('已提交「<b class="adv-title">迁移日志</b>」，结论 <span class="verdict v-revise">');
    expect(html).toContain('<span class="sr-only">。现在打开的是下一份待批阅。</span>');
  });

  it('这个空间没有下一份了：刚处理完汇报、或队列里有汇报时说「待处理的都处理完了」；只有方案时照旧', () => {
    const none = { total: 0, position: null, prev: null, next: null };
    const space = { id: 'sp_1', name: '个人基础设施' };
    for (const html of [
      wrap(<NextUp queue={none} others={[]} space={space} actionRef={{ current: null }} report />),
      wrap(<NextUp queue={{ ...none, mixed: true }} others={[]} space={space} actionRef={{ current: null }} />),
    ]) {
      expect(html).toContain('<section class="banner ok next-up" aria-label="待处理的都处理完了">');
      expect(html).toContain('<b>「个人基础设施」里待处理的都处理完了。</b>');
    }
    const plan = wrap(<NextUp queue={none} others={[]} space={space} actionRef={{ current: null }} />);
    expect(plan).toContain('<b>「个人基础设施」里的待批阅都批完了。</b>');
  });
});

describe('方案不受影响', () => {
  it('上线前旧程序存下的「type: report」方案，用户当时给了「否决」：照旧按方案显示结论', () => {
    const legacy = REPORT.replace(/^title:/m, 'recommendation: 先迁移再切流量\ntitle:');
    const data = detail({ review: { ...detail().review!, state: 'submitted', verdict: 'reject', submittedAt: '2026-12-04T03:00:00.000Z' } } as Partial<PageDetailResponse>, legacy);
    const html = wrap(<ReviewView data={data} parsed={parseBriefing(legacy)} onReload={() => {}} onGoVersion={() => {}} />);
    expect(html).not.toContain('type-tag');
    expect(html).toContain('否决');
  });

  it('上线前旧程序存下的「front matter 写了 type: report、又带选择题」的页面照旧按方案显示', () => {
    const legacy = planSource.replace('title:', 'type: report\ntitle:');
    const html = wrap(<ReviewView data={detail({}, legacy)} parsed={parseBriefing(legacy)} onReload={() => {}} onGoVersion={() => {}} />);
    expect(html).not.toContain('type-tag');
    expect(overview(html)).toContain('需要你决定');
    expect(overview(html)).toContain('每天 03:00 用 VACUUM INTO');
    expect(bar(html)).toContain('同意并提交');
  });

  it('方案的页头没有「汇报」，提交栏照旧三个结论、进度环和必答', () => {
    const html = wrap(
      <ReviewView
        data={detail({ page: { ...detail().page, requiredCount: 2 } }, planSource)}
        parsed={parseBriefing(planSource)}
        onReload={() => {}}
        onGoVersion={() => {}}
      />,
    );
    expect(html).not.toContain('type-tag');
    expect(header(html)).toContain('待批阅');
    expect(overview(html)).toContain('需要你决定');
    const b = bar(html);
    expect(b).toContain('aria-label="提交批阅"');
    expect(b).toContain('class="ring"');
    // 三个结论前面多了「更多结论」（不归我管，别跟了；先放着），三个按钮本身不变
    expect(b).toMatch(/<div class="btns"><div class="dropdown more-verdicts"><button type="button" class="btn more-btn"[^>]*aria-haspopup="menu"/);
    expect(b).toContain(
      '<button type="button" class="btn danger">否决</button><button type="button" class="btn warn">要求修改</button><button type="button" class="btn primary">同意并提交</button></div>',
    );
    expect(b).toContain('placeholder="总评（可选；选「否决」时必填）"');
    expect(b).not.toContain('btns ack');
  });

  it('按看的那一版的类型：最新版是汇报、在看的旧版本是方案时，照方案显示', () => {
    const html = renderView(detail({}, planSource, 1));
    expect(header(html)).not.toContain('type-tag');
    expect(bar(html)).toContain('第 1 版是旧版本，没有提交过批阅');
    expect(overview(html)).toContain('这是什么事');
    expect(overview(html)).not.toContain('汇报了什么');
  });
});
