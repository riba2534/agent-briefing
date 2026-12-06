/**
 * 沿用上一版答案的题在界面上的样子：概要卡的「沿用第 N 版」「推荐已改为 …」、「全部按推荐」可不可用、
 * 上一版的选项已经没有了、提交栏的完成态，以及确认提交弹窗里没采纳推荐的题。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { DecisionAnswer } from '../../shared/briefing/types';
import type { PageDetailResponse, PreviousReviewDTO, ReviewDTO } from '../../shared/web-api';
import { carryByDecision } from './carry';

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('./PageQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PageQueue')>()),
  useReviewQueue: () => ({ queue: null, others: [], fresh: false, reload: () => {}, adopt: () => {} }),
}));

const { ReviewView } = await import('./ReviewView');
const { RecapDecision } = await import('./RecapDecision');

const source = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/example.md', import.meta.url)), 'utf8');
const parsed = parseBriefing(source);

function detail(over: Partial<PageDetailResponse> = {}): PageDetailResponse {
  const versions = [
    { version: 1, createdAt: '2026-12-03T02:42:00Z', keyName: 'laptop-agent' },
    { version: 2, createdAt: '2026-12-04T02:42:00Z', keyName: 'laptop-agent' },
  ];
  return {
    page: {
      id: 'pg_1',
      slug: null,
      title: '数据库每日备份方案',
      summary: '摘要',
      status: 'pending',
      version: 2,
      folderId: null,
      path: '/',
      requiredCount: 2,
      keyName: 'laptop-agent',
      updatedAt: '2026-12-04T02:42:00Z',
      space: { id: 'sp_1', name: '个人基础设施' },
      breadcrumbs: [],
      versions,
      currentVersion: 2,
    },
    version: { version: 2, source, keyName: 'laptop-agent', createdAt: '2026-12-04T02:42:00Z', isCurrent: true },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
    ...over,
  };
}

function render(data: PageDetailResponse): string {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/p/pg_1']}>
      <ReviewView data={data} parsed={parsed} onReload={() => {}} onGoVersion={() => {}} />
    </MemoryRouter>,
  );
}

const pick = (selected: string[], extra: Partial<DecisionAnswer> = {}): DecisionAnswer => ({ selected, other: null, text: null, note: null, ...extra });

const storageNames = { s3: '对象存储（S3 兼容）', nas: '家里的 NAS', disk: '服务器上另一块盘' };
const dayNames = { o1: '7 天', o2: '30 天', o3: '90 天' };
const notifyNames = { o1: '发邮件', o2: '在这个空间建一个待批阅页面', o3: '不用通知，我每周自己看日志' };

/** 第 1 版：storage 推荐 storageRec（这一版推荐 s3）、retention 推荐 30 天、notify 推荐发邮件（这两题没变）。 */
function previous(storageRec: string[], over: Partial<PreviousReviewDTO> = {}): PreviousReviewDTO {
  return {
    version: 1,
    comment: '',
    submitted: true,
    // storage 当时按推荐选了 NAS；retention 当时有意没按推荐；notify 按推荐
    answers: { storage: pick(['nas']), retention: pick(['o1']), notify: pick(['o1']) },
    decisions: {
      storage: { question: '备份存到哪里？', recommended: storageRec, options: storageNames },
      retention: { question: '备份保留多久？', recommended: ['o2'], options: dayNames },
      notify: { question: '备份失败时怎么通知你？', recommended: ['o1'], options: notifyNames },
    },
    ...over,
  };
}

/** 概要卡里某道题那一行。 */
function row(html: string, n: number): string {
  const start = html.indexOf(`第 ${n} 题，`);
  const end = html.indexOf('</button>', start);
  return html.slice(html.lastIndexOf('<button', start), end);
}

/** 某道题卡片的 HTML。 */
function card(html: string, id: string): string {
  const start = html.indexOf(`id="dec-${id}"`);
  const rest = html.slice(start + 1);
  return rest.slice(0, rest.search(/id="dec-|<\/article>/));
}

describe('概要卡：沿用的题', () => {
  it('推荐改了：标「沿用第 1 版」和「推荐已改为 …」，「全部按推荐」可用，提交栏不给完成态', () => {
    const html = render(detail({ previousReview: previous(['nas']) }));
    const storage = row(html, 1);
    expect(storage).toContain('<span class="ans-side"><span class="ans mine">你选：家里的 NAS</span><span class="chip outline carried" aria-hidden="true">沿用第 1 版</span></span>');
    expect(storage).toContain('<span class="todo-flag" aria-hidden="true">推荐已改为 对象存储（S3 兼容）</span>');
    // 读屏：状态里说沿用和推荐已改；记号是琥珀点（还要看一眼），不是对勾
    expect(storage).toContain('<span class="sr-only">第 1 题，已答，沿用第 1 版，推荐已改为 对象存储（S3 兼容）：</span>');
    expect(storage).toMatch(/^<button type="button" class="todo glass-row answered"><span class="mark needs"/);
    // 推荐没变、上一版有意没按推荐：只标沿用
    const retention = row(html, 2);
    expect(retention).toContain('沿用第 1 版');
    expect(retention).not.toContain('todo-flag');
    expect(retention).toMatch(/<span class="mark done"/);
    expect(html).toMatch(/<button type="button" class="btn accent"><svg[^>]*>.*?<\/svg>全部按推荐<\/button>/);
    expect(html).toContain('需要你决定 · 必答 2/2');
    expect(html).not.toContain('btn primary ready');
    expect(html).not.toContain('ring-check');
    // 题目卡片
    expect(card(html, 'storage')).toContain('<span class="chip outline carried">沿用第 1 版</span><span class="chip rec-changed">推荐已改</span>');
    expect(card(html, 'retention')).not.toContain('rec-changed');
  });

  it('推荐没变：只标「沿用第 1 版」，不显示「推荐已改为」；有推荐的题都答了，「全部按推荐」不可用，提交栏是完成态', () => {
    const html = render(detail({ previousReview: previous(['s3'], { answers: { storage: pick(['nas']), retention: pick(['o1']), notify: pick(['o1']) } }) }));
    expect(row(html, 1)).toContain('沿用第 1 版');
    expect(html).not.toContain('推荐已改');
    expect(html).not.toContain('todo-flag');
    expect(html).toMatch(/<button type="button" class="btn accent" disabled=""><svg[^>]*>.*?<\/svg>全部按推荐<\/button>/);
    expect(html).toContain('class="btn primary ready"');
    expect(html).toContain('ring-check');
  });

  it('上一版拿不到这道题的推荐：按推荐变了处理', () => {
    const html = render(detail({ previousReview: previous(['s3'], { decisions: {} }) }));
    expect(row(html, 1)).toContain('推荐已改为 对象存储（S3 兼容）');
    expect(row(html, 2)).toContain('推荐已改为 30 天');
    expect(row(html, 3)).not.toContain('推荐已改');
  });

  it('换一台设备打开（没有本机草稿）：服务端草稿里的 carriedFrom 照样标沿用；改过的题不标', () => {
    const review: ReviewDTO = {
      id: 'rv_2',
      version: 2,
      state: 'draft',
      verdict: null,
      comment: '',
      answers: { storage: pick(['nas'], { carriedFrom: 1 }), retention: pick(['o3']) },
      updatedAt: '2026-12-04T03:00:00Z',
      submittedAt: null,
      collectedAt: null,
      collectedByKeyName: null,
    };
    const html = render(detail({ review, previousReview: previous(['nas']) }));
    expect(row(html, 1)).toContain('沿用第 1 版');
    expect(row(html, 1)).toContain('推荐已改为 对象存储（S3 兼容）');
    expect(row(html, 2)).toContain('你选：90 天');
    expect(row(html, 2)).not.toContain('沿用');
  });

  it('已提交（只读）：不标沿用', () => {
    const review: ReviewDTO = {
      id: 'rv_2',
      version: 2,
      state: 'submitted',
      verdict: 'approve',
      comment: '',
      answers: { storage: pick(['nas'], { carriedFrom: 1 }), retention: pick(['o2']) },
      updatedAt: '2026-12-04T03:00:00Z',
      submittedAt: '2026-12-04T03:00:00Z',
      collectedAt: null,
      collectedByKeyName: null,
    };
    const html = render(detail({ review, previousReview: previous(['nas']), page: { ...detail().page, status: 'reviewed' } }));
    expect(html).toContain('你选：家里的 NAS');
    expect(html).not.toContain('沿用第');
    expect(html).not.toContain('推荐已改');
  });

  it('上一版没随批阅提交的总评带进这一版', () => {
    const html = render(detail({ previousReview: previous(['s3'], { submitted: false, comment: '上一版写了一半的总评' }) }));
    expect(html).toContain('value="上一版写了一半的总评"');
  });
});

describe('上一版选的选项这一版已经没有了', () => {
  it('整题没答了：概要卡和题目卡片都说明，需要重新选；多选只去掉一部分：题目卡片说明已去掉', () => {
    const html = render(
      detail({
        previousReview: previous(['s3'], {
          answers: { storage: pick(['tape']), notify: pick(['o1', 'sms']) },
          decisions: {
            storage: { question: '备份存到哪里？', recommended: ['s3'], options: { ...storageNames, tape: '磁带' } },
            notify: { question: '备份失败时怎么通知你？', recommended: ['o1'], options: { ...notifyNames, sms: '发短信' } },
          },
        }),
      }),
    );
    const storage = row(html, 1);
    expect(storage).toContain('<span class="todo-flag" aria-hidden="true">第 1 版选的「磁带」这一版已经没有了，需要重新选</span>');
    expect(storage).toContain('第 1 题，必答，未答，第 1 版选的「磁带」这一版已经没有了，需要重新选：');
    expect(storage).toMatch(/<span class="ans rec">.*推荐 对象存储（S3 兼容）/);
    expect(card(html, 'storage')).toMatch(/<div class="gone-tip"><span class="mark needs" aria-hidden="true"><\/span>第 1 版选的「磁带」这一版已经没有了，需要重新选<\/div>/);
    expect(card(html, 'storage')).not.toContain('答案沿用');
    const notify = card(html, 'notify');
    expect(notify).toContain('<div class="prev-ans">第 1 版选的「发短信」这一版已经没有了，已去掉。</div>');
    expect(notify).toContain('沿用第 1 版');
    expect(row(html, 3)).toContain('你选：发邮件');
    expect(row(html, 3)).not.toContain('todo-flag');
  });
});

describe('题目换了、id 没变', () => {
  // 第 1 版的 storage 问的是另一件事（题干不同），当时选了 s3；retention 题干、选项都没变
  const changedStorage = (over: Partial<PreviousReviewDTO> = {}) =>
    previous(['s3'], {
      answers: { storage: pick(['s3']), retention: pick(['o1']) },
      decisions: {
        storage: { question: '日志存到哪里？', recommended: ['s3'], options: storageNames },
        retention: { question: '备份保留多久？', recommended: ['o2'], options: dayNames },
      },
      ...over,
    });
  const tip = '这道题和第 1 版不同，上一版选的是「对象存储（S3 兼容）」';
  const flag = '题目和第 1 版不同，上一版选的是「对象存储（S3 兼容）」';

  it('上一版的答案不预填：题目卡片和概要卡都说明和第 1 版不同、上一版选的是什么，按没答显示；没变的题照常沿用', () => {
    const html = render(detail({ previousReview: changedStorage() }));
    const storage = card(html, 'storage');
    expect(storage).toContain(`<div class="gone-tip changed-tip"><span class="mark needs" aria-hidden="true"></span>${tip}</div>`);
    expect(storage).not.toContain('checked=""');
    expect(storage).not.toContain('沿用第');
    const row1 = row(html, 1);
    expect(row1).toContain(`<span class="todo-flag" aria-hidden="true">${flag}</span>`);
    expect(row1).toContain(`第 1 题，必答，未答，${flag}：`);
    expect(row1).toMatch(/<span class="ans rec">.*推荐 对象存储（S3 兼容）/);
    expect(row(html, 2)).toContain('你选：7 天');
    expect(row(html, 2)).toContain('沿用第 1 版');
    expect(html).toContain('需要你决定 · 必答 1/2');
  });

  it('服务端草稿里早先沿用进来的答案（带 carriedFrom）：再次打开时同样按没答处理；这一版亲手选的不动', () => {
    const review: ReviewDTO = {
      id: 'rv_2',
      version: 2,
      state: 'draft',
      verdict: null,
      comment: '',
      answers: { storage: pick(['s3'], { carriedFrom: 1 }), retention: pick(['o3']) },
      updatedAt: '2026-12-04T03:00:00Z',
      submittedAt: null,
      collectedAt: null,
      collectedByKeyName: null,
    };
    const html = render(detail({ review, previousReview: changedStorage() }));
    expect(card(html, 'storage')).toContain(tip);
    expect(row(html, 1)).toContain('未答');
    expect(row(html, 2)).toContain('你选：90 天');
    expect(row(html, 2)).not.toContain('沿用');
    // 这一版亲手选了 storage：照样显示，不再说明
    const mine = render(detail({ review: { ...review, answers: { storage: pick(['nas']) } }, previousReview: changedStorage() }));
    expect(row(mine, 1)).toContain('你选：家里的 NAS');
    expect(mine).not.toContain('和第 1 版不同');
  });
});

describe('确认提交弹窗：没采纳推荐的题', () => {
  const decisions = parsed.decisions;
  const byId = (id: string) => decisions.find((d) => d.id === id)!;
  const recap = (id: string, answers: Record<string, DecisionAnswer>, prev: PreviousReviewDTO | null) => {
    const carry = carryByDecision(decisions, answers, prev);
    return renderToStaticMarkup(<RecapDecision decision={byId(id)} index={1} answer={answers[id]} carry={carry[id] ?? null} />);
  };
  const answers = {
    storage: pick(['nas'], { carriedFrom: 1 }),
    retention: pick(['o1'], { carriedFrom: 1 }),
    notify: pick(['o1']),
    extra: { selected: [], other: null, text: '/etc/caddy', note: '顺便' },
  };

  it('推荐已改的沿用题：标未采纳推荐和沿用第几版', () => {
    expect(recap('storage', answers, previous(['nas']))).toContain(
      '家里的 NAS<span class="rnote rc-unrec">未采纳推荐（推荐：对象存储（S3 兼容）） · 沿用第 1 版</span>',
    );
  });

  it('有意没按推荐的：只标未采纳推荐；按推荐的、没有推荐的、没答的不标', () => {
    expect(recap('retention', answers, previous(['nas']))).toContain('7 天<span class="rnote rc-unrec">未采纳推荐（推荐：30 天）</span>');
    expect(recap('notify', answers, previous(['nas']))).not.toContain('未采纳推荐');
    expect(recap('extra', answers, previous(['nas']))).not.toContain('未采纳推荐');
    expect(recap('extra', answers, previous(['nas']))).toContain('<span class="rnote">备注：顺便</span>');
    expect(recap('storage', {}, previous(['nas']))).toContain('<span class="faint">未作答</span>');
    expect(recap('storage', {}, previous(['nas']))).not.toContain('未采纳推荐');
  });
});
