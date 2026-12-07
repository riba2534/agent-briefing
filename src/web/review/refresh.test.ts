import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { PageDetailResponse, ReviewDTO } from '../../shared/web-api';
import { planRefresh, refreshPath, type RefreshLocal } from './refresh';

const VERSIONS = [1, 2, 3].map((v) => ({ version: v, createdAt: `2026-12-0${v}T02:42:00Z`, keyName: 'laptop-agent' }));

/** 取回的详情：看第 view 版，最新是 current。 */
function fresh(view: number, current: number, over: Partial<PageDetailResponse> = {}, status: PageDetailResponse['page']['status'] = 'pending'): PageDetailResponse {
  return {
    page: {
      id: 'pg_1',
      slug: null,
      title: '数据库每日备份方案',
      summary: '摘要',
      status,
      version: current,
      folderId: null,
      path: '/',
      requiredCount: 2,
      keyName: 'laptop-agent',
      updatedAt: '2026-12-05T02:42:00Z',
      space: { id: 'sp_1', name: '个人基础设施' },
      breadcrumbs: [],
      versions: VERSIONS.filter((v) => v.version <= current),
      currentVersion: current,
    },
    version: { version: view, source: '# 标题', keyName: 'laptop-agent', createdAt: '2026-12-02T02:42:00Z', isCurrent: view === current },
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
    version: 2,
    state: 'draft',
    verdict: null,
    comment: '',
    answers: {},
    updatedAt: '2026-12-04T03:00:00Z',
    submittedAt: null,
    collectedAt: null,
    collectedByKeyName: null,
    ...over,
  };
}

const submitted = (over: Partial<ReviewDTO> = {}) =>
  review({ state: 'submitted', verdict: 'approve', submittedAt: '2026-12-04T03:10:00Z', updatedAt: '2026-12-04T03:10:00Z', ...over });

/** 正在第 2 版（最新）上批阅：写了草稿，没有打开的编辑框，草稿都存上了。 */
function local(over: Partial<RefreshLocal> = {}): RefreshLocal {
  return {
    version: 2,
    isCurrent: true,
    conflict: null,
    review: review({ answers: { storage: { selected: ['s3'], other: null, text: null, note: null } }, comment: '本机写的总评' }),
    pageStatus: 'pending',
    editing: false,
    draftUnsaved: false,
    isReport: false,
    ...over,
  };
}

describe('批阅页回到前台时取哪个地址', () => {
  it('看最新版时取最新版（不带版本号，才看得出发了新版本）；看旧版本时取那一版', () => {
    expect(refreshPath('pg_1', 2, true)).toBe('/api/web/pages/pg_1');
    expect(refreshPath('pg_1', 1, false)).toBe('/api/web/pages/pg_1?version=1');
  });
});

describe('批阅页回到前台时怎么更新（planRefresh）', () => {
  it('Agent 发了新版本：显示冲突横幅（新版本上有没有批阅记录照实写）', () => {
    expect(planRefresh(local(), fresh(3, 3))).toEqual({ kind: 'newer', conflict: { latest: 3, latestHasReview: false, latestSubmitted: false } });
    expect(planRefresh(local(), fresh(3, 3, { review: review({ version: 3 }) }))).toEqual({
      kind: 'newer',
      conflict: { latest: 3, latestHasReview: true, latestSubmitted: false },
    });
    // 自己已经提交了这一版也一样（和提交后收到 409 时一样显示）
    expect(planRefresh(local({ review: submitted() }), fresh(3, 3)).kind).toBe('newer');
  });

  it('已经在显示同一个冲突时不再处理；又发了一版时换成更新的版本号', () => {
    const shown = { latest: 3, latestHasReview: false, latestSubmitted: false };
    expect(planRefresh(local({ conflict: shown }), fresh(3, 3))).toEqual({ kind: 'skip' });
    expect(planRefresh(local({ conflict: shown }), fresh(4, 4))).toEqual({ kind: 'newer', conflict: { latest: 4, latestHasReview: false, latestSubmitted: false } });
  });

  it('看旧版本时只更新只读信息，不算冲突', () => {
    const plan = planRefresh(local({ version: 1, isCurrent: false, review: null }), fresh(1, 3));
    expect(plan).toEqual({ kind: 'update', takeReview: false, message: null });
  });

  it('同一版、没变化：原地更新，草稿不动', () => {
    expect(planRefresh(local(), fresh(2, 2, { review: local().review }))).toEqual({ kind: 'update', takeReview: false, message: null });
  });

  it('别处存了不一样的草稿：原地更新，不换批阅，本机的答案和总评不被覆盖', () => {
    const other = review({ answers: { storage: { selected: ['nas'], other: null, text: null, note: null } }, comment: '另一台设备写的', updatedAt: '2026-12-04T04:00:00Z' });
    expect(planRefresh(local(), fresh(2, 2, { review: other }))).toEqual({ kind: 'update', takeReview: false, message: null });
    // 打开时还没有批阅记录、别处开了头也一样
    expect(planRefresh(local({ review: null }), fresh(2, 2, { review: other }))).toEqual({ kind: 'update', takeReview: false, message: null });
    // 编辑框开着、草稿没存上时也一样，什么都不提示
    expect(planRefresh(local({ editing: true, draftUnsaved: true }), fresh(2, 2, { review: other }))).toEqual({ kind: 'update', takeReview: false, message: null });
  });

  it('自己提交过的被 Agent 取走了：原地换上批阅（取走的时间），不重建', () => {
    const mine = submitted();
    const plan = planRefresh(local({ review: mine, pageStatus: 'reviewed' }), fresh(2, 2, { review: { ...mine, collectedAt: '2026-12-04T05:00:00Z', collectedByKeyName: 'laptop-agent' } }, 'collected'));
    expect(plan).toEqual({ kind: 'update', takeReview: true, message: null });
  });

  it('在别处提交了：提示并重建（和写操作收到 review_submitted 时一样）', () => {
    expect(planRefresh(local(), fresh(2, 2, { review: submitted() }, 'reviewed'))).toEqual({ kind: 'rebuild', message: '这份批阅已经在别处提交，页面已刷新' });
    expect(planRefresh(local({ isReport: true }), fresh(2, 2, { review: submitted() }, 'reviewed'))).toEqual({
      kind: 'rebuild',
      message: '这份汇报已经在别处点了「已阅」，页面已刷新',
    });
    // 别处提交、Agent 也取走了
    expect(planRefresh(local(), fresh(2, 2, { review: submitted({ collectedAt: '2026-12-04T05:00:00Z' }) }, 'collected')).kind).toBe('rebuild');
  });

  it('在别处提交了，但这里有打开的批注编辑框或没存上的草稿：先不重建，只提示', () => {
    const remote = fresh(2, 2, { review: submitted() }, 'reviewed');
    for (const over of [{ editing: true }, { draftUnsaved: true }]) {
      const plan = planRefresh(local(over), remote);
      expect(plan.kind).toBe('hold');
      if (plan.kind === 'hold') {
        expect(plan.message).toBe('这份批阅已经在别处提交。这里还有没保存的内容，页面先不刷新，需要的话先复制下来');
        // 同一次别处的提交，key 不变（只提示一次）
        expect(plan.key).toBe((planRefresh(local({ editing: true, draftUnsaved: true }), remote) as { key: string }).key);
      }
    }
  });

  it('在别处撤回、重新提交了：提示并重建（这里是只读的，没有没保存的内容）', () => {
    const mine = submitted();
    expect(planRefresh(local({ review: mine, pageStatus: 'reviewed' }), fresh(2, 2, { review: review() }))).toEqual({
      kind: 'rebuild',
      message: '这份批阅在别处撤回了提交，页面已刷新',
    });
    expect(planRefresh(local({ review: mine, pageStatus: 'reviewed' }), fresh(2, 2, { review: submitted({ submittedAt: '2026-12-04T06:00:00Z', verdict: 'revise' }) }, 'reviewed'))).toEqual({
      kind: 'rebuild',
      message: '这份批阅在别处重新提交过，页面已刷新',
    });
  });

  it('在别处归档后又恢复并提交了：归档时特意留着的批注编辑框还开着，先不重建；只有没存上的草稿时不算（归档后本来就改不了）', () => {
    const remote = fresh(2, 2, { review: submitted() }, 'reviewed');
    expect(planRefresh(local({ pageStatus: 'archived', editing: true }), remote).kind).toBe('hold');
    expect(planRefresh(local({ pageStatus: 'archived', draftUnsaved: true }), remote).kind).toBe('rebuild');
  });

  it('在别处归档、恢复了：原地更新并提示；打开的编辑框也不算没保存（归档后照样能存批注，编辑框不收起）', () => {
    expect(planRefresh(local({ editing: true }), fresh(2, 2, { review: local().review }, 'archived'))).toEqual({
      kind: 'update',
      takeReview: false,
      message: '这个页面已经在别处归档，恢复后才能提交；填的内容都还在',
    });
    expect(planRefresh(local({ pageStatus: 'archived' }), fresh(2, 2, { review: local().review }))).toEqual({
      kind: 'update',
      takeReview: false,
      message: '这个页面已经在别处恢复，可以接着批阅',
    });
    // 已经提交过的页面归档：只是状态标签变一下，不提示
    expect(planRefresh(local({ review: submitted(), pageStatus: 'reviewed' }), fresh(2, 2, { review: submitted() }, 'archived'))).toEqual({
      kind: 'update',
      takeReview: true,
      message: null,
    });
  });
});

describe('ReviewView：回到前台的刷新不覆盖草稿', () => {
  // 测试环境没有浏览器，没法挂载后再刷新；这里按文本检查刷新那一段代码不碰草稿，行为由 e2e/refresh.spec.ts 在浏览器里查
  const view = readFileSync(fileURLToPath(new URL('./ReviewView.tsx', import.meta.url)), 'utf8');
  const start = view.indexOf('const refreshDetail = async () => {');
  const end = view.indexOf('useForegroundRefresh(', start);
  const body = view.slice(start, end);

  it('刷新那一段不改答案、总评，不写、不删本机草稿，也不发草稿', () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    for (const touch of ['setDraft(', 'draftRef.current =', 'commit(', 'writeLocalDraft(', 'clearLocalDraft(', 'schedule(', 'flush(']) {
      expect(body, touch).not.toContain(touch);
    }
  });

  it('草稿只在挂载时按详情初始化一次（useState 的初始化函数），详情换成新的也不重算', () => {
    expect(view).toContain('const [init] = useState(() => {');
    expect(view).toContain('const [draft, setDraft] = useState<DraftState>({ answers: init.answers, comment: init.comment });');
  });
});
