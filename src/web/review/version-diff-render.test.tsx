/**
 * 和上一版比改了什么在批阅页上的样子：概要卡最上面的「这一版改了什么」（Agent 写的 changes + 自动总括）、
 * 二级标题和目录旁的记号、题目卡片上的记号（和沿用提示不重复），以及旧服务端、第 1 版、汇报。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { DecisionAnswer, ParsedBriefing } from '../../shared/briefing/types';
import type { VersionDiff } from '../../shared/briefing/version-diff';
import type { PageDetailResponse, PreviousReviewDTO } from '../../shared/web-api';
import { decisionTags, diffSummary, sectionMarks, type NotePart } from './version-diff';

/** 总括的纯文字。 */
const noteText = (parts: readonly NotePart[]) => parts.map((p) => (typeof p === 'string' ? p : p.text)).join('');

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('./PageQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PageQueue')>()),
  useReviewQueue: () => ({ queue: null, others: [], fresh: false, reload: () => {}, adopt: () => {} }),
}));

const { ReviewView } = await import('./ReviewView');

const example = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/example.md', import.meta.url)), 'utf8');
const parsed = parseBriefing(example);
const { toc, decisions } = parsed;
const tocId = (text: string) => toc.find((t) => t.text === text)!.blockId;

const NONE: VersionDiff = { base: 2, sections: [], decisions: [], removedDecisions: [], header: [] };
const diffOf = (over: Partial<VersionDiff>): VersionDiff => ({ ...NONE, ...over });
const summary = (d: VersionDiff, ds = decisions) => noteText(diffSummary(d, toc, ds));

describe('diffSummary：页首的一行总括', () => {
  it('改了、新加、删了的章节，题目的变化，页头也改了', () => {
    const d = diffOf({
      sections: [
        { title: '方案', occurrence: 0, change: 'changed' },
        { title: '风险', occurrence: 0, change: 'changed' },
        { title: '下一步', occurrence: 0, change: 'added' },
        { title: '旧的回滚', occurrence: 0, change: 'removed' },
      ],
      decisions: [
        { id: 'storage', changes: ['recommended'] },
        { id: 'notify', changes: ['recommended'] },
        { id: 'retention', changes: ['question', 'options'] },
        { id: 'extra', changes: ['added'] },
      ],
      removedDecisions: [{ id: 'old', question: '要不要顺便清理旧日志？' }],
      header: ['summary', 'stage'],
    });
    expect(summary(d)).toBe(
      '和第 2 版比：改了「方案」「风险」两节，新加了「下一步」一节，删了「旧的回滚」一节，新增第 4 题，第 1、3 题的推荐变了，第 2 题的题目、选项变了，删了「要不要顺便清理旧日志？」这道题，摘要、进度也改了',
    );
    // 改过、新加的章节名可以点（指向那一节的标题），删掉的不能点
    const links = diffSummary(d, toc, decisions).filter((p) => typeof p !== 'string');
    expect(links).toEqual([
      { text: '「方案」', blockId: tocId('方案') },
      { text: '「风险」', blockId: tocId('风险') },
      { text: '「下一步」', blockId: tocId('下一步') },
    ]);
  });

  it('只有页头变了；完全没有可见变化', () => {
    expect(summary(diffOf({ header: ['summary'] }))).toBe('和第 2 版比：正文和题目没有变化，只改了摘要');
    expect(summary(diffOf({ header: ['title', 'recommendation'] }), [])).toBe('和第 2 版比：正文没有变化，只改了标题、Agent 推荐');
    expect(summary(NONE)).toBe('和第 2 版比没有变化');
  });

  it('开头部分、只改题干、太多时只点名前几个', () => {
    expect(summary(diffOf({ sections: [{ title: null, occurrence: 0, change: 'changed' }] }))).toBe('和第 2 版比：改了开头部分');
    expect(
      summary(
        diffOf({
          sections: [
            { title: null, occurrence: 0, change: 'changed' },
            { title: '背景', occurrence: 0, change: 'changed' },
          ],
          decisions: [{ id: 'storage', changes: ['question'] }],
        }),
      ),
    ).toBe('和第 2 版比：改了开头部分和「背景」一节，第 1 题的题目改了');
    const many = diffOf({
      sections: ['背景', '做了什么', '方案', '需要你决定', '风险', '下一步'].map((title) => ({ title, occurrence: 0, change: 'changed' as const })),
      removedDecisions: ['一', '二', '三', '四', '五'].map((q) => ({ id: q, question: `第${q}道` })),
    });
    expect(summary(many)).toBe('和第 2 版比：改了「背景」「做了什么」「方案」「需要你决定」等 6 节，删了「第一道」「第二道」「第三道」「第四道」等 5 道题');
    // 长章节名按码点截断
    const long = diffOf({ sections: [{ title: '😀'.repeat(20), occurrence: 0, change: 'removed' }] });
    expect(summary(long)).toBe(`和第 2 版比：删了「${'😀'.repeat(16)}…」一节`);
    // 章节名、题干里的双向文本控制符去掉，不会让后半句反着显示
    const bidi = diffOf({ sections: [{ title: '旧\u202e节', occurrence: 0, change: 'removed' }], header: ['summary'] });
    expect(summary(bidi)).toBe('和第 2 版比：删了「旧节」一节，摘要也改了');
  });
});

describe('sectionMarks、decisionTags', () => {
  it('同名章节按第几个对上目录；删掉的、开头部分不标', () => {
    const md = '---\ntitle: 两次细节\nsummary: 摘要\n---\n\n开头。\n\n## 细节\n一。\n\n## 细节\n二。\n';
    const p = parseBriefing(md);
    const marks = sectionMarks(
      p.toc,
      diffOf({
        sections: [
          { title: null, occurrence: 0, change: 'changed' },
          { title: '细节', occurrence: 1, change: 'added' },
          { title: '细节', occurrence: 2, change: 'removed' },
        ],
      }),
    );
    expect([...marks]).toEqual([[p.toc[1]!.blockId, 'added']]);
    expect(sectionMarks(p.toc, null).size).toBe(0);
    expect(sectionMarks(p.toc, undefined).size).toBe(0);
  });

  it('沿用提示已经说了的不再标', () => {
    const none = { from: null, recChanged: false, gone: null, changed: null };
    expect(decisionTags(['question', 'options', 'recommended'], null)).toEqual(['question', 'options', 'recommended']);
    expect(decisionTags(['recommended'], { ...none, from: 1, recChanged: true })).toEqual([]);
    // 第 1 版答过、第 2 版删了、第 3 版加回来：答案沿用第 1 版，不说「新增」
    expect(decisionTags(['added'], { ...none, from: 1 })).toEqual([]);
    expect(decisionTags(['added'], null)).toEqual(['added']);
    expect(decisionTags(['question', 'options', 'recommended'], { ...none, changed: { version: 1, kind: 'choice', items: ['对象存储'] } })).toEqual(['recommended']);
    expect(decisionTags(['options'], { ...none, gone: { version: 1, labels: ['NAS'], whole: true } })).toEqual([]);
    expect(decisionTags(['added'], none)).toEqual(['added']);
    expect(decisionTags(undefined, none)).toEqual([]);
  });
});

/* ---------------- 整页渲染 ---------------- */

function detail(over: Partial<PageDetailResponse> = {}, source = example, isCurrent = true): PageDetailResponse {
  const versions = [1, 2, 3].map((v) => ({ version: v, createdAt: `2026-12-0${v}T02:42:00Z`, keyName: 'laptop-agent' }));
  return {
    page: {
      id: 'pg_1',
      slug: null,
      title: '数据库每日备份方案',
      summary: '摘要',
      status: 'pending',
      version: 3,
      folderId: null,
      path: '/',
      requiredCount: 2,
      keyName: 'laptop-agent',
      updatedAt: '2026-12-03T02:42:00Z',
      space: { id: 'sp_1', name: '个人基础设施' },
      breadcrumbs: [],
      versions,
      currentVersion: 3,
    },
    version: { version: isCurrent ? 3 : 2, source, keyName: 'laptop-agent', createdAt: '2026-12-03T02:42:00Z', isCurrent },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
    ...over,
  };
}

function render(data: PageDetailResponse, p: ParsedBriefing = parsed): string {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/p/pg_1']}>
      <ReviewView data={data} parsed={p} onReload={() => {}} onGoVersion={() => {}} />
    </MemoryRouter>,
  );
}

/** 概要卡最上面的「这一版改了什么」。 */
function note(html: string): string {
  const start = html.indexOf('<div class="ov-sec vd-note">');
  if (start < 0) return '';
  // 到这个 div 配对的结束标签为止（里面还有嵌套的 div）
  const tag = /<div[\s>]|<\/div>/g;
  tag.lastIndex = start;
  let depth = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    depth += m[0] === '</div>' ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index + 6);
  }
  return html.slice(start);
}

/** 某道题卡片的标签行。 */
function tags(html: string, id: string): string {
  const start = html.indexOf('<div class="dec-tags">', html.indexOf(`id="dec-${id}"`));
  return html.slice(start, html.indexOf('</div>', start));
}

const pick = (selected: string[]): DecisionAnswer => ({ selected, other: null, text: null, note: null });

const DIFF = diffOf({
  sections: [
    { title: '方案', occurrence: 0, change: 'changed' },
    { title: '风险', occurrence: 0, change: 'added' },
  ],
  decisions: [
    { id: 'storage', changes: ['recommended'] },
    { id: 'retention', changes: ['options'] },
    { id: 'extra', changes: ['added'] },
  ],
});

describe('批阅页：和上一版比改了什么', () => {
  it('概要卡最上面：总括，章节名链到那一节的标题', () => {
    const html = render(detail({ versionDiff: DIFF }));
    const n = note(html);
    expect(n).toContain('<div class="ov-label">这一版改了什么</div>');
    expect(n).toContain('<p class="vd-auto solo">和第 2 版比：改了');
    expect(n).toContain(`<a class="vd-sec" href="#h-${tocId('方案')}">「方案」</a>一节，新加了<a class="vd-sec" href="#h-${tocId('风险')}">「风险」</a>一节`);
    expect(n).toContain('新增第 4 题，第 1 题的推荐变了，第 2 题的选项变了');
    // 排在「这是什么事」前面
    expect(html.indexOf('vd-note')).toBeLessThan(html.indexOf('这是什么事'));
  });

  it('二级标题和目录旁的记号：改过、新加；没变的不标', () => {
    const html = render(detail({ versionDiff: DIFF }));
    expect(html).toContain(`<h2 data-block="${tocId('方案')}" id="h-${tocId('方案')}">方案<span class="sec-mark changed" data-nq="">改过</span></h2>`);
    expect(html).toContain(`<h2 data-block="${tocId('风险')}" id="h-${tocId('风险')}">风险<span class="sec-mark added" data-nq="">新加</span></h2>`);
    expect(html).toContain(`<h2 data-block="${tocId('背景')}" id="h-${tocId('背景')}">背景</h2>`);
    expect(html).toContain(`<a href="#h-${tocId('方案')}" class="has-mark"><span class="toc-t">方案</span><span class="toc-mark changed">改过</span></a>`);
    expect(html).toContain(`<a href="#h-${tocId('风险')}" class="has-mark"><span class="toc-t">风险</span><span class="toc-mark added">新加</span></a>`);
    expect(html).toContain(`<a href="#h-${tocId('背景')}">背景</a>`);
  });

  it('题目卡片：新增、选项变了、推荐变了', () => {
    const html = render(detail({ versionDiff: DIFF }));
    expect(tags(html, 'storage')).toContain('<span class="chip vd-tag changed">推荐变了</span>');
    expect(tags(html, 'retention')).toContain('<span class="chip vd-tag changed">选项变了</span>');
    expect(tags(html, 'extra')).toContain('<span class="chip vd-tag added">新增</span>');
    expect(tags(html, 'notify')).not.toContain('vd-tag');
  });

  it('沿用的答案推荐已改：只标「推荐已改」，不再标「推荐变了」', () => {
    const names = (o: Record<string, string>) => o;
    const prev: PreviousReviewDTO = {
      version: 2,
      comment: '',
      submitted: true,
      answers: { storage: pick(['nas']), retention: pick(['o2']) },
      decisions: {
        storage: { question: '备份存到哪里？', recommended: ['nas'], options: names({ s3: '对象存储（S3 兼容）', nas: '家里的 NAS', disk: '服务器上另一块盘' }) },
        retention: { question: '备份保留多久？', recommended: ['o2'], options: names({ o1: '7 天', o2: '30 天', o3: '90 天' }) },
      },
    };
    const html = render(detail({ versionDiff: DIFF, previousReview: prev }));
    expect(tags(html, 'storage')).toContain('<span class="chip rec-changed">推荐已改</span>');
    expect(tags(html, 'storage')).not.toContain('推荐变了');
    // 概要卡那一行照旧是沿用的说法，总括里说「第 1 题的推荐变了」
    expect(html).toContain('推荐已改为 对象存储（S3 兼容）');
    expect(note(html)).toContain('第 1 题的推荐变了');
  });

  it('Agent 写了 changes：显示在总括前面；只有页头变了、什么都没变时的说法', () => {
    const src = example.replace('slug: db-daily-backup', 'changes: |\n  按你的选择改用对象存储，\n  补了「风险」一节');
    const p = parseBriefing(src);
    const html = render(detail({ versionDiff: diffOf({ header: ['summary'] }) }, src), p);
    const n = note(html);
    // Agent 自己说的标出来源（✦ Agent 说），网站比对的总括跟在后面
    expect(n).toContain('<div class="rec-label">Agent 说</div><p class="vd-changes">按你的选择改用对象存储，\n补了「风险」一节</p></div></div><p class="vd-auto">和第 2 版比：正文和题目没有变化，只改了摘要</p>');
    expect(note(render(detail({ versionDiff: NONE })))).toContain('<p class="vd-auto solo">和第 2 版比没有变化</p>');
  });

  it('旧服务端（没有 versionDiff）、第 1 版：不标；只有 changes 时只显示 changes', () => {
    const plain = render(detail());
    expect(plain).not.toContain('vd-note');
    expect(plain).not.toContain('sec-mark');
    expect(plain).not.toContain('has-mark');
    expect(plain).not.toContain('vd-tag');
    expect(render(detail({ versionDiff: null }))).not.toContain('vd-note');

    const src = example.replace('slug: db-daily-backup', 'changes: 补了「风险」一节');
    const html = render(detail({}, src), parseBriefing(src));
    expect(note(html)).toMatch(/^<div class="ov-sec vd-note"><div class="ov-label">这一版改了什么<\/div><div class="rec-line vd-said"><svg[^>]*>.*?<\/svg><div class="rec-body"><div class="rec-label">Agent 说<\/div><p class="vd-changes">补了「风险」一节<\/p><\/div><\/div><\/div>$/);
  });

  it('查看旧版本：照样标（服务端按那一版和它的上一版算）', () => {
    const html = render(detail({ versionDiff: { ...DIFF, base: 1 } }, example, false));
    expect(html).toContain('旧版本 · 只读');
    expect(note(html)).toContain('和第 1 版比：改了');
    expect(html).toContain('<span class="sec-mark changed" data-nq="">改过</span>');
    expect(tags(html, 'storage')).toContain('推荐变了');
  });

  it('汇报：概要卡最上面同样显示', () => {
    const report = [
      '---',
      'type: report',
      'title: 汇报页面上线',
      'summary: 已经上线。',
      'outcome: done',
      'changes: 补上了监控截图',
      '---',
      '',
      '## 做了什么',
      '上线。',
      '',
      '## 结果',
      '全部通过。',
      '',
    ].join('\n');
    const p = parseBriefing(report);
    const html = render(
      detail({ versionDiff: diffOf({ sections: [{ title: '结果', occurrence: 0, change: 'changed' }], header: ['outcome'] }) }, report),
      p,
    );
    expect(html).toContain('report-ov');
    const n = note(html);
    expect(n).toContain('<p class="vd-changes">补上了监控截图</p>');
    expect(n).toContain(`和第 2 版比：改了<a class="vd-sec" href="#h-${p.toc[1]!.blockId}">「结果」</a>一节，结果也改了`);
    expect(html.indexOf('vd-note')).toBeLessThan(html.indexOf('汇报了什么'));
  });
});
