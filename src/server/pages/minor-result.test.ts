/**
 * 细项（minor: true）在给 Agent 的结果里：没展开的和「没作答的普通题」分得开（minor、by_recommendation 两个字段，摘要写「细项，没展开」），
 * next 说照推荐执行、不用再问；按题提交时没交的细项列在 undecided 里、标 minor，不算「还剩几题」；没有细项的页面结果和以前一样。
 */
import { describe, expect, it, vi } from 'vitest';
import { agentRequest, answer, call, EXAMPLE_MD, handOver, publish, RECOMMENDED_ANSWERS, setup, submit, webRequest, type Actor } from './test-fixtures';
import type { TestContext } from '../test/helpers';
import { undecidedCountText } from './result';

const SLUG = 'minor-page';

/** 两道主要的题（存哪、保留多久）、一道单选细项（压缩格式）、一道填空细项（备注）。 */
const MINOR_MD = [
  '---',
  'title: 备份方案',
  'summary: 要你定存哪、保留多久，其余细节按推荐办。',
  `slug: ${SLUG}`,
  '---',
  '',
  '要你定两件事：存哪、保留多久。',
  '',
  '## 需要你决定',
  '```decision',
  'id: storage',
  'question: 备份存到哪里？',
  'type: single',
  'options: [对象存储, 家里的 NAS]',
  'recommended: 对象存储',
  '```',
  '',
  '```decision',
  'id: retention',
  'question: 保留多久？',
  'type: single',
  'options: [7 天, 30 天]',
  'recommended: 30 天',
  '```',
  '',
  '```decision',
  'id: format',
  'question: 压缩格式？',
  'type: single',
  'options: [zstd, gzip]',
  'recommended: zstd',
  'minor: true',
  '```',
  '',
  '```decision',
  'id: label',
  'question: 备份文件名前缀？',
  'type: text',
  'minor: true',
  '```',
  '',
].join('\n');

const MAIN_ANSWERS = { storage: answer(['o1']), retention: answer(['o2']) };

async function minorPage(t: TestContext, a: Actor): Promise<string> {
  return (await publish(t, a.key.secret, MINOR_MD)).page.id;
}

function collect(t: TestContext, a: Actor, ref = SLUG) {
  return call(agentRequest(t, a.key.secret, 'GET', `/api/v1/pages/${ref}/review`));
}

function byId(decisions: { id: string }[], id: string) {
  return decisions.find((d) => d.id === id) as Record<string, unknown>;
}

describe('细项：发布', () => {
  it('细项不算必答：列表里的「n 项必答」只数主要的题', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    const r = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?status=pending`));
    expect(r.body.items.find((p: { id: string }) => p.id === pageId)).toMatchObject({ requiredCount: 2 });
  });
});

describe('细项：整页结论', () => {
  it('同意、细项没动：没展开的单选细项 by_recommendation 为 true，填空细项为 false；主要的题没有新字段；摘要和 next 写清', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    expect((await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers: MAIN_ANSWERS })).status).toBe(200);
    const r = await collect(t, alice);
    expect(r.status).toBe(200);
    const ds = r.body.review.decisions;
    expect(Object.keys(byId(ds, 'storage')).sort()).toEqual(
      ['answer', 'answer_labels', 'followed_recommendation', 'id', 'note', 'other', 'question', 'recommended', 'skipped', 'text', 'type'],
    );
    expect(byId(ds, 'format')).toEqual({
      id: 'format',
      question: '压缩格式？',
      type: 'single',
      answer: null,
      answer_labels: null,
      other: null,
      text: null,
      note: null,
      recommended: ['o1'],
      followed_recommendation: null,
      skipped: true,
      minor: true,
      by_recommendation: true,
    });
    expect(byId(ds, 'label')).toMatchObject({ type: 'text', skipped: true, minor: true, by_recommendation: false });

    const md: string = r.body.markdown;
    expect(md).toContain('3. format 压缩格式？→ 细项，没展开：按推荐办（zstd）');
    expect(md).toContain('4. label 备份文件名前缀？→ 细项，没展开，没填');
    expect(md).not.toContain('format 压缩格式？→ 未作答');
    expect(r.body.next).toBe(
      '用户同意了方案：按方案和 decisions 里的选择开始执行；细项里 by_recommendation 为 true 的（用户没展开）照推荐执行，不用再问；其余没作答的题按推荐或你的判断处理，并在汇报里说明。',
    );
  });

  it('机主作答过的细项和普通题一样：没采纳推荐照样标出，by_recommendation 为 false；只写了备注的按备注办', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    const answers = { ...MAIN_ANSWERS, format: answer(['o2']), label: answer([], { note: '用主机名做前缀' }) };
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers });
    const r = await collect(t, alice);
    const ds = r.body.review.decisions;
    expect(byId(ds, 'format')).toMatchObject({ answer: ['o2'], answer_labels: ['gzip'], followed_recommendation: false, skipped: false, minor: true, by_recommendation: false });
    expect(byId(ds, 'label')).toMatchObject({ skipped: true, note: '用主机名做前缀', minor: true, by_recommendation: false });
    const md: string = r.body.markdown;
    expect(md).toContain('3. format 压缩格式？→ gzip［没有采纳推荐］');
    expect(md).toContain('4. label 备份文件名前缀？→ 没填，只写了备注：');
    // 没有用户没展开的细项：next 和没有细项的页面一样（只多了按备注办那一句）
    expect(r.body.next).not.toContain('by_recommendation');
    expect(r.body.next).toContain('只写了备注、没选也没填的题');
  });

  it('要求修改：next 说没展开的细项照推荐办、新版里不再拿它们出题', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: MAIN_ANSWERS, comment: '保留期再想想' });
    const r = await collect(t, alice);
    expect(r.body.markdown).toContain('→ 细项，没展开：按推荐办（zstd）');
    expect(r.body.next).toContain('细项里 by_recommendation 为 true 的（用户没展开）照推荐执行，不用再问，新版里不要再拿它们出题。');
  });

  it.each(['reject', 'on_hold', 'not_mine'] as const)('%s：细项只列出推荐，不说按推荐办，next 不提细项；总评照样交出去', async (verdict) => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    await submit(t, alice.auth, pageId, { version: 1, verdict, comment: '这件事交给运维组' });
    const r = await collect(t, alice);
    expect(r.body.review).toMatchObject({ verdict, comment: '这件事交给运维组' });
    expect(byId(r.body.review.decisions, 'format')).toMatchObject({ minor: true, by_recommendation: true, skipped: true });
    expect(r.body.markdown).toContain('3. format 压缩格式？→ 细项，没展开：推荐的是「zstd」');
    expect(r.body.markdown).not.toContain('按推荐办');
    expect(r.body.markdown).toContain('> 这件事交给运维组');
    expect(r.body.next).not.toContain('细项');
  });

  it('没有细项的页面：decisions 里没有 minor、by_recommendation，next 和以前逐字相同', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret, EXAMPLE_MD)).page.id;
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    const r = await collect(t, alice, 'db-daily-backup');
    for (const d of r.body.review.decisions) {
      expect(d).not.toHaveProperty('minor');
      expect(d).not.toHaveProperty('by_recommendation');
    }
    expect(r.body.next).toBe('用户同意了方案：按方案和 decisions 里的选择开始执行；没作答的题按推荐或你的判断处理，并在汇报里说明。');
  });
});

describe('细项：按题提交', () => {
  it('先交一道主要的题：没交的细项在 undecided 里标 minor，摘要和 next 说整页结论时没展开就按推荐办；「已交」只数主要的题', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    const h = await handOver(t, alice.auth, pageId, { version: 1, ids: ['storage'], answers: MAIN_ANSWERS });
    expect(h.status, JSON.stringify(h.body)).toBe(200);
    // 2 道主要的题交了 1 道；两道细项没交，不算「还剩」
    expect(h.body.page.handover).toEqual({ done: 1, total: 2, batches: 1 });

    const r = await collect(t, alice);
    expect(r.body.review.verdict).toBe('partial');
    expect(r.body.review.undecided).toEqual([
      { id: 'retention', question: '保留多久？', required: true },
      { id: 'format', question: '压缩格式？', required: false, minor: true },
      { id: 'label', question: '备份文件名前缀？', required: false, minor: true },
    ]);
    expect(r.body.markdown).toContain('2. format 压缩格式？（细项：整页结论时用户没展开就按推荐办）');
    expect(r.body.next).toMatch(/^这只是其中 1 题的决定，还有 1 题和 2 项细项用户没定，整页还没有结论。/);
    expect(r.body.next).toContain('其中 2 题是细项（minor 为 true）：整页结论时用户没展开的会标 by_recommendation 为 true，到那时照推荐办。');

    // 整页同意：细项没动的照推荐办
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers: MAIN_ANSWERS });
    const fin = await collect(t, alice);
    expect(byId(fin.body.review.decisions, 'format')).toMatchObject({ minor: true, by_recommendation: true, batch: 2 });
    expect(fin.body.markdown).toContain('format 压缩格式？→ 细项，没展开：按推荐办（zstd）');
    expect(fin.body.next).toContain('细项里 by_recommendation 为 true 的（用户没展开）照推荐执行，不用再问');
  });

  it('交了的细项算进「已交」，和普通题一样', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    const answers = { ...MAIN_ANSWERS, format: answer(['o2']) };
    const h = await handOver(t, alice.auth, pageId, { version: 1, ids: ['storage', 'format'], answers });
    expect(h.body.page.handover).toEqual({ done: 2, total: 3, batches: 1 });
    const r = await collect(t, alice);
    expect(byId(r.body.review.decisions, 'format')).toMatchObject({ answer: ['o2'], skipped: false, minor: true, by_recommendation: false, batch: 1 });
  });
});

/** 把 MINOR_MD 里细项 format 的推荐、选项改掉，再加一个标记（让内容不同、成为新版本）。 */
function minorVersion(opts: { formatOptions?: string; formatRec?: string; tag: string }): string {
  let md = MINOR_MD.replace('options: [zstd, gzip]\nrecommended: zstd', `options: ${opts.formatOptions ?? '[zstd, gzip]'}\nrecommended: ${opts.formatRec ?? 'zstd'}`);
  md = md.replace('要你定两件事：存哪、保留多久。', `要你定两件事：存哪、保留多久。（${opts.tag}）`);
  return md;
}

async function put(t: TestContext, a: Actor, md: string) {
  const r = await call(agentRequest(t, a.key.secret, 'PUT', `/api/v1/pages/${SLUG}`, md));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

function saveDraft(t: TestContext, a: Actor, pageId: string, version: number, answers: Record<string, unknown>) {
  return call(webRequest(t, a.auth, 'PUT', `/api/web/pages/${pageId}/review/draft`, { version, answers, comment: '' }));
}

describe('细项：要机主看一眼的（推荐变了、他以前答过）', () => {
  it('场景 A：第 1 版没展开（推荐 zstd）提交过，第 2 版改推荐、第 3 版只改错字：第 3 版没动就同意时带 minor_notice，摘要注明', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: MAIN_ANSWERS, comment: '再想想' });
    await collect(t, alice);
    await put(t, alice, minorVersion({ formatRec: 'gzip', tag: 'v2' }));
    await put(t, alice, minorVersion({ formatRec: 'gzip', tag: 'v3' }));
    // 网页详情：上一版就是第 1 版（第 2 版没有批阅记录）
    const detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(detail.body.previousReview).toMatchObject({ version: 1, submitted: true });
    expect(detail.body.previousReview).not.toHaveProperty('lastSubmitted');

    await submit(t, alice.auth, pageId, { version: 3, verdict: 'approve', answers: MAIN_ANSWERS });
    const r = await collect(t, alice);
    expect(byId(r.body.review.decisions, 'format')).toMatchObject({
      minor: true,
      by_recommendation: true,
      skipped: true,
      minor_notice: { reason: 'recommendation_changed', version: 1, before: ['zstd'] },
    });
    expect(byId(r.body.review.decisions, 'label')).not.toHaveProperty('minor_notice');
    expect(r.body.markdown).toContain('3. format 压缩格式？→ 细项，没展开：按推荐办（gzip）（推荐和用户在第 1 版见到的不同，当时是「zstd」，页面上提示过用户）');
  });

  it('场景 A：中间那一版只存了草稿，也和最近提交过的那一版比（网页详情带 lastSubmitted）', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: MAIN_ANSWERS, comment: '再想想' });
    await collect(t, alice);
    await put(t, alice, minorVersion({ formatRec: 'gzip', tag: 'v2' }));
    expect((await saveDraft(t, alice, pageId, 2, MAIN_ANSWERS)).status).toBe(200);
    await put(t, alice, minorVersion({ formatRec: 'gzip', tag: 'v3' }));
    const detail = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect(detail.body.previousReview).toMatchObject({ version: 2, submitted: false, lastSubmitted: { version: 1 } });
    expect(detail.body.previousReview.lastSubmitted.decisions.format.recommended).toEqual(['o1']);

    await submit(t, alice.auth, pageId, { version: 3, verdict: 'approve', answers: MAIN_ANSWERS });
    const r = await collect(t, alice);
    expect(byId(r.body.review.decisions, 'format').minor_notice).toEqual({ reason: 'recommendation_changed', version: 1, before: ['zstd'] });
  });

  it('场景 C：第 1 版亲手选了 zstd，第 2 版删了这个选项：没再作答就提交时带 minor_notice（previous_answer）；否决时摘要不说按推荐办', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: { ...MAIN_ANSWERS, format: answer(['o1']) }, comment: '再想想' });
    await collect(t, alice);
    await put(t, alice, minorVersion({ formatOptions: '[gzip, xz]', formatRec: 'gzip', tag: 'v2' }));
    await submit(t, alice.auth, pageId, { version: 2, verdict: 'reject', answers: MAIN_ANSWERS, comment: '不做了' });
    const r = await collect(t, alice);
    expect(byId(r.body.review.decisions, 'format')).toMatchObject({ by_recommendation: true, minor_notice: { reason: 'previous_answer', version: 1, before: ['zstd'] } });
    expect(r.body.markdown).toContain('format 压缩格式？→ 细项，没展开：推荐的是「gzip」（用户第 1 版选的「zstd」这一版没沿用上，这次没再作答，页面上提示过用户）');
  });

  it('推荐没变、以前也没答过：没有 minor_notice（不展开就按推荐办）', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: MAIN_ANSWERS, comment: '再想想' });
    await collect(t, alice);
    await put(t, alice, minorVersion({ tag: 'v2' }));
    await submit(t, alice.auth, pageId, { version: 2, verdict: 'approve', answers: MAIN_ANSWERS });
    const r = await collect(t, alice);
    for (const id of ['format', 'label']) expect(byId(r.body.review.decisions, id)).not.toHaveProperty('minor_notice');
  });
});

describe('细项：按题提交只剩细项', () => {
  it('主要的题全交、只剩细项：400 handover_all，说清直接给整页结论', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    const h = await handOver(t, alice.auth, pageId, { version: 1, ids: ['storage', 'retention'], answers: MAIN_ANSWERS });
    expect(h.status).toBe(400);
    expect(h.body.error).toMatchObject({ code: 'handover_all', message: '这样主要的题都交了，只剩细项，请直接给整页结论' });
    // 交一道还剩一道主要的题：照常能交
    expect((await handOver(t, alice.auth, pageId, { version: 1, ids: ['storage'], answers: MAIN_ANSWERS })).status).toBe(200);
  });

  it('题数说法：只剩细项时不写「0 题」；查状态的 next 也分开说', async () => {
    expect(undecidedCountText(0, 2)).toBe('2 项细项');
    expect(undecidedCountText(1, 2)).toBe('1 题和 2 项细项');
    expect(undecidedCountText(3, 0)).toBe('3 题');
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    await handOver(t, alice.auth, pageId, { version: 1, ids: ['storage'], answers: MAIN_ANSWERS });
    const s = await call(agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${SLUG}`));
    expect(s.body.next).toContain('用户按题提交了其中 1 题，还有 1 题和 2 项细项没定，整页还没有结论');
  });
});

describe('细项提示：一侧没有推荐、少查库', () => {
  it('上一版这道题没有推荐（普通的可不答题）、这一版变成带推荐的细项：minor_notice.before 为空数组，摘要写「当时这道题没有推荐」', async () => {
    const { t, alice } = await setup();
    const v1 = MINOR_MD.replace('recommended: zstd\nminor: true', 'required: false');
    const pageId = (await publish(t, alice.key.secret, v1)).page.id;
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: MAIN_ANSWERS, comment: '再想想' });
    await collect(t, alice);
    await put(t, alice, minorVersion({ tag: 'v2' }));
    await submit(t, alice.auth, pageId, { version: 2, verdict: 'approve', answers: MAIN_ANSWERS });
    const r = await collect(t, alice);
    expect(byId(r.body.review.decisions, 'format').minor_notice).toEqual({ reason: 'recommendation_changed', version: 1, before: [] });
    expect(r.body.markdown).toContain('→ 细项，没展开：按推荐办（zstd）（推荐和用户在第 1 版见到的不同，当时这道题没有推荐，页面上提示过用户）');
    expect(r.body.markdown).not.toContain('当时是，');
  });

  it('没有细项的页面取结果：不查更早版本的批阅', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret, EXAMPLE_MD)).page.id;
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS });
    const sql: string[] = [];
    const get = t.deps.db.get.bind(t.deps.db);
    const spy = vi.spyOn(t.deps.db, 'get').mockImplementation(((q: string, ...p: unknown[]) => (sql.push(q), get(q, ...(p as [])))) as typeof t.deps.db.get);
    expect((await collect(t, alice, 'db-daily-backup')).status).toBe(200);
    spy.mockRestore();
    expect(sql.filter((q) => q.includes('FROM reviews WHERE page_id = ? AND version < ?'))).toEqual([]);
  });

  it('网页详情的 lastSubmitted 用按版本的缓存：第二次打开不再读那一版的原文', async () => {
    const { t, alice } = await setup();
    const pageId = await minorPage(t, alice);
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: MAIN_ANSWERS, comment: '再想想' });
    await put(t, alice, minorVersion({ tag: 'v2' }));
    expect((await saveDraft(t, alice, pageId, 2, MAIN_ANSWERS)).status).toBe(200);
    await put(t, alice, minorVersion({ tag: 'v3' }));
    const open = () => call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}`));
    expect((await open()).body.previousReview.lastSubmitted.version).toBe(1);
    const reads: unknown[] = [];
    const get = t.deps.db.get.bind(t.deps.db);
    const spy = vi.spyOn(t.deps.db, 'get').mockImplementation(((q: string, ...p: unknown[]) => {
      if (q.includes('FROM page_versions WHERE page_id = ? AND version = ?')) reads.push(p[1]);
      return get(q, ...(p as []));
    }) as typeof t.deps.db.get);
    const again = await open();
    spy.mockRestore();
    expect(again.body.previousReview.lastSubmitted.decisions.format.recommended).toEqual(['o1']);
    expect(reads).not.toContain(1);
  });
});
