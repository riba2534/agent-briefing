import { describe, expect, it } from 'vitest';
import type { Decision, DecisionAnswer, ReviewAnswers } from '../../shared/briefing/types';
import type { PreviousReviewDTO, ReviewDTO } from '../../shared/web-api';
import {
  answersForDraftSave,
  carryAnswers,
  carryMismatch,
  changedCarry,
  clearLocalDraft,
  draftStorageKey,
  dropChangedCarries,
  initialDraft,
  markDraftSaved,
  normalizeAnswer,
  olderUnsyncedDraft,
  patchAnswer,
  readLocalDraft,
  normText,
  readLocalDrafts,
  sanitizeAnswers,
  sameAnswer,
  serverChangedSince,
  writeLocalDraft,
  type LocalDraft,
  type StorageLike,
} from './draft';

function decision(over: Partial<Decision> & Pick<Decision, 'id' | 'type'>): Decision {
  return {
    question: `${over.id}？`,
    options:
      over.type === 'text'
        ? []
        : [
            { id: 'a', label: 'A', detail: null },
            { id: 'b', label: 'B', detail: null },
            { id: 'c', label: 'C', detail: null },
          ],
    recommended: [],
    reason: null,
    allowOther: false,
    required: true,
    min: null,
    max: null,
    placeholder: null,
    line: 1,
    blockId: 'b1',
    ...over,
  };
}

const ans = (selected: string[], extra: Partial<DecisionAnswer> = {}): DecisionAnswer => ({ selected, other: null, text: null, note: null, ...extra });

const decisions: Decision[] = [
  decision({ id: 'storage', type: 'single', allowOther: true }),
  decision({ id: 'notify', type: 'multi', max: 2, required: false }),
  decision({ id: 'extra', type: 'text', required: false }),
];

function review(over: Partial<ReviewDTO> = {}): ReviewDTO {
  return {
    id: 'rv_1',
    version: 2,
    state: 'draft',
    verdict: null,
    comment: '服务端总评',
    answers: { storage: ans(['a']) },
    updatedAt: '2026-12-04T10:00:00.000Z',
    submittedAt: null,
    collectedAt: null,
    collectedByKeyName: null,
    ...over,
  };
}

function local(over: Partial<LocalDraft> = {}): LocalDraft {
  return {
    answers: { storage: ans(['b']) },
    comment: '本机总评',
    savedAt: '2026-12-04T10:05:00.000Z',
    synced: false,
    baseUpdatedAt: '2026-12-04T10:00:00.000Z',
    ...over,
  };
}

describe('sanitizeAnswers', () => {
  it('去掉不存在的题和选项，单选只留一个，多选按上限截断，非填空题清掉 text', () => {
    const out = sanitizeAnswers(decisions, {
      storage: { selected: ['zz', 'b', 'a'], other: 'x', text: 'y', note: '备注' },
      notify: { selected: ['a', 'a', 'b', 'c'], other: null, text: null, note: null },
      extra: { selected: ['a'], other: null, text: '还有 Caddy', note: null },
      removed: ans(['a']),
    });
    expect(out).toEqual({
      storage: ans(['b'], { note: '备注' }),
      notify: ans(['a', 'b']),
      extra: { selected: [], other: null, text: '还有 Caddy', note: null },
    });
  });

  it('「其他」只在开放时保留；整理后什么都没填的题去掉；结构不对的输入不报错', () => {
    expect(sanitizeAnswers(decisions, { storage: ans(['_other'], { other: '放 NAS' }) })).toEqual({ storage: ans(['_other'], { other: '放 NAS' }) });
    expect(sanitizeAnswers(decisions, { notify: ans(['_other'], { other: 'x' }) })).toEqual({});
    expect(sanitizeAnswers(decisions, { storage: ans(['nope']) })).toEqual({});
    expect(sanitizeAnswers(decisions, { storage: 'oops', notify: null })).toEqual({});
    expect(sanitizeAnswers(decisions, null)).toEqual({});
    expect(sanitizeAnswers(decisions, [1, 2])).toEqual({});
  });
});

describe('initialDraft', () => {
  // 浏览器当前时间：比本机草稿的 savedAt（12-04 10:05）晚一天多，12 小时的新鲜期已过
  const base = { decisions, previousReview: null, editable: true, now: Date.parse('2026-12-05T12:00:00.000Z') };

  it('本机有未同步的修改、服务端没被别处改过（updatedAt 等于基准）：用本机的，并需要同步', () => {
    const r = initialDraft({ ...base, review: review(), local: local() });
    expect(r.source).toBe('local');
    expect(r.answers).toEqual({ storage: ans(['b']) });
    expect(r.comment).toBe('本机总评');
    expect(r.needsSync).toBe(true);
  });

  it('浏览器时钟比服务端慢几分钟：较新的本机修改不会被当成旧的丢掉', () => {
    // 服务端 10:00 存过草稿；本机随后又改了，但浏览器时钟慢 7 分钟，记下的是 09:58
    const r = initialDraft({
      ...base,
      review: review({ updatedAt: '2026-12-04T10:00:00.000Z' }),
      local: local({ savedAt: '2026-12-04T09:58:00.000Z', baseUpdatedAt: '2026-12-04T10:00:00.000Z' }),
    });
    expect(r.source).toBe('local');
    expect(r.answers).toEqual({ storage: ans(['b']) });
  });

  it('服务端在本机草稿之后被别处改过：用服务端的，即使浏览器时钟更快、本机时间看起来更新', () => {
    const r = initialDraft({
      ...base,
      review: review({ updatedAt: '2026-12-04T10:10:00.000Z' }),
      local: local({ savedAt: '2026-12-04T11:00:00.000Z', baseUpdatedAt: '2026-12-04T10:00:00.000Z' }),
    });
    expect(r.source).toBe('server');
    expect(r.answers).toEqual({ storage: ans(['a']) });
    expect(r.comment).toBe('服务端总评');
    expect(r.needsSync).toBe(false);
  });

  it('保存的响应没处理页面就崩了（基准停在旧值）：本机 12 小时内改过就用本机的', () => {
    const crashed = {
      review: review({ updatedAt: '2026-12-04T10:06:00.000Z' }),
      local: local({ savedAt: '2026-12-04T10:05:00.000Z', baseUpdatedAt: '2026-12-04T10:00:00.000Z' }),
    };
    const hourLater = Date.parse('2026-12-04T11:05:00.000Z');
    expect(initialDraft({ ...base, ...crashed, now: hourLater }).source).toBe('local');
    expect(initialDraft({ ...base, ...crashed, now: hourLater }).needsSync).toBe(true);
    // 刚好 12 小时：不再优先本机
    expect(initialDraft({ ...base, ...crashed, now: Date.parse('2026-12-04T22:05:00.000Z') }).source).toBe('server');
    expect(initialDraft({ ...base, ...crashed, now: Date.parse('2026-12-04T22:04:59.999Z') }).source).toBe('local');
    // 本机已同步过：仍以服务端为准
    expect(initialDraft({ ...base, ...crashed, local: { ...crashed.local, synced: true }, now: hourLater }).source).toBe('server');
    // savedAt 坏掉时不当成新鲜
    expect(initialDraft({ ...base, ...crashed, local: { ...crashed.local, savedAt: 'bad' }, now: hourLater }).source).toBe('server');
  });

  it('本机草稿没有基准（当时服务端还没有批阅）而服务端现在有了：用服务端的', () => {
    const r = initialDraft({ ...base, review: review(), local: local({ baseUpdatedAt: null }) });
    expect(r.source).toBe('server');
  });

  it('本机的已经同步过：即使时间更新也以服务端为准（别的设备可能改过）', () => {
    const r = initialDraft({ ...base, review: review(), local: local({ synced: true }) });
    expect(r.source).toBe('server');
  });

  it('服务端还没有批阅：用本机的', () => {
    const r = initialDraft({ ...base, review: null, local: local({ synced: true }) });
    expect(r.source).toBe('local');
    expect(r.needsSync).toBe(true);
  });

  it('都没有：按上一版答案预填，答案标 carriedFrom；上一版里已经不存在的题不预填', () => {
    const r = initialDraft({
      ...base,
      review: null,
      local: null,
      previousReview: { comment: '', submitted: true, decisions: {}, version: 1, answers: { storage: ans(['a']), gone: ans(['x']), notify: ans(['zz']) } },
    });
    expect(r.source).toBe('previous');
    expect(r.answers).toEqual({ storage: ans(['a'], { carriedFrom: 1 }) });
    expect(r.fromVersion).toBe(1);
    expect(r.comment).toBe('');
    expect(r.needsSync).toBe(false);
  });

  it('上一版的答案本来就是沿用的：保留最早那一版（链式沿用）', () => {
    const r = initialDraft({
      ...base,
      review: null,
      local: null,
      previousReview: { comment: '', submitted: true, decisions: {}, version: 3, answers: { storage: ans(['a'], { carriedFrom: 1 }), notify: ans(['b']) } },
    });
    expect(r.answers).toEqual({ storage: ans(['a'], { carriedFrom: 1 }), notify: ans(['b'], { carriedFrom: 3 }) });
  });

  it('上一版没随批阅提交的总评带进这一版的草稿；只有总评、没有答案也算预填', () => {
    const draftOnly = { submitted: false, decisions: {}, version: 1 };
    const r = initialDraft({ ...base, review: null, local: null, previousReview: { ...draftOnly, comment: '还没想好', answers: { storage: ans(['a']) } } });
    expect(r.comment).toBe('还没想好');
    expect(r.source).toBe('previous');
    const commentOnly = initialDraft({ ...base, review: null, local: null, previousReview: { ...draftOnly, comment: '只写了总评', answers: {} } });
    expect(commentOnly).toMatchObject({ answers: {}, comment: '只写了总评', source: 'previous', fromVersion: 1 });
    const nothing = initialDraft({ ...base, review: null, local: null, previousReview: { ...draftOnly, comment: '', answers: {} } });
    expect(nothing).toMatchObject({ comment: '', source: 'empty', fromVersion: null });
  });

  it('本机草稿优先于上一版答案（例如 409 后带过来的答案）；答案里的沿用标记照旧', () => {
    const r = initialDraft({
      ...base,
      review: null,
      local: local({ answers: { storage: ans(['b'], { carriedFrom: 2 }), notify: ans(['a']) } }),
      previousReview: { comment: '', submitted: true, decisions: {}, version: 1, answers: { storage: ans(['a']) } },
    });
    expect(r.answers).toEqual({ storage: ans(['b'], { carriedFrom: 2 }), notify: ans(['a']) });
    expect(r.fromVersion).toBeNull();
  });

  it('换一台设备打开：本机没有草稿，服务端草稿里的 carriedFrom 照样读出', () => {
    const r = initialDraft({ ...base, review: review({ answers: { storage: ans(['a'], { carriedFrom: 1 }), notify: ans(['b']) } }), local: null });
    expect(r.source).toBe('server');
    expect(r.answers).toEqual({ storage: ans(['a'], { carriedFrom: 1 }), notify: ans(['b']) });
  });

  it('服务端草稿没带 carriedFrom、本机（旧格式）记着沿用：答案没改过才继续标沿用', () => {
    const legacy = (answers: LocalDraft['answers']) => ({ ...local({ answers, synced: true }), carried: ['storage'], carriedFrom: 1 });
    const store = new Map<string, string>();
    const s: StorageLike = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) };
    store.set(draftStorageKey('pg_1', 2), JSON.stringify(legacy({ storage: ans(['a']) })));
    const same = initialDraft({ ...base, review: review(), local: readLocalDraft(s, 'pg_1', 2) });
    expect(same.answers).toEqual({ storage: ans(['a'], { carriedFrom: 1 }) });
    store.set(draftStorageKey('pg_1', 2), JSON.stringify(legacy({ storage: ans(['c']) })));
    const changed = initialDraft({ ...base, review: review(), local: readLocalDraft(s, 'pg_1', 2) });
    expect(changed.answers).toEqual({ storage: ans(['a']) });
  });

  it('只读（已提交或旧版本）：只用服务端数据，忽略本机', () => {
    const r = initialDraft({ ...base, editable: false, review: review({ state: 'submitted' }), local: local() });
    expect(r.source).toBe('server');
    expect(r.answers).toEqual({ storage: ans(['a']) });
    expect(r.needsSync).toBe(false);
    const empty = initialDraft({ ...base, editable: false, review: null, local: local(), previousReview: { comment: '没提交的总评', submitted: false, decisions: {}, version: 1, answers: { storage: ans(['a']) } } });
    expect(empty.answers).toEqual({});
    expect(empty.comment).toBe('');
  });
});

describe('markDraftSaved / serverChangedSince', () => {
  it('保存成功：基准换成服务端返回的 updatedAt；内容就是这次发出的才标为已同步', () => {
    const l = local({ savedAt: 'S1', baseUpdatedAt: '2026-12-04T10:00:00.000Z' });
    expect(markDraftSaved(l, 'S1', '2026-12-04T10:01:00.000Z')).toEqual({ ...l, synced: true, baseUpdatedAt: '2026-12-04T10:01:00.000Z' });
    // 发出后本机又改了：基准前进，但仍是未同步
    expect(markDraftSaved(l, 'S0', '2026-12-04T10:01:00.000Z')).toEqual({ ...l, synced: false, baseUpdatedAt: '2026-12-04T10:01:00.000Z' });
    // 乱序到达的旧响应不会把基准改回去
    const later = local({ baseUpdatedAt: '2026-12-04T10:05:00.000Z' });
    expect(markDraftSaved(later, 'x', '2026-12-04T10:01:00.000Z').baseUpdatedAt).toBe('2026-12-04T10:05:00.000Z');
    expect(markDraftSaved(local({ baseUpdatedAt: null }), 'x', '2026-12-04T10:01:00.000Z').baseUpdatedAt).toBe('2026-12-04T10:01:00.000Z');
  });

  it('只比较服务端自己的两个时间', () => {
    expect(serverChangedSince(review({ updatedAt: '2026-12-04T10:00:00.000Z' }), '2026-12-04T10:00:00.000Z')).toBe(false);
    expect(serverChangedSince(review({ updatedAt: '2026-12-04T10:00:00.001Z' }), '2026-12-04T10:00:00.000Z')).toBe(true);
    expect(serverChangedSince(review(), null)).toBe(true);
  });
});

describe('本机缓存读写', () => {
  function memoryStorage(): StorageLike & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
  }

  it('键里带页面 id 和版本号；写入后能读回；清掉后为空', () => {
    const s = memoryStorage();
    writeLocalDraft(s, 'pg_1', 2, local());
    expect([...s.data.keys()]).toEqual([draftStorageKey('pg_1', 2)]);
    expect(draftStorageKey('pg_1', 2)).toContain('pg_1');
    expect(draftStorageKey('pg_1', 2)).toContain('2');
    expect(readLocalDraft(s, 'pg_1', 2)).toEqual(local());
    expect(readLocalDraft(s, 'pg_1', 3)).toBeNull();
    clearLocalDraft(s, 'pg_1', 2);
    expect(readLocalDraft(s, 'pg_1', 2)).toBeNull();
  });

  it('坏数据和不可用的存储返回 null，不抛错', () => {
    const s = memoryStorage();
    s.data.set(draftStorageKey('pg_1', 1), '{not json');
    expect(readLocalDraft(s, 'pg_1', 1)).toBeNull();
    s.data.set(draftStorageKey('pg_1', 1), JSON.stringify({ answers: [], savedAt: 1 }));
    expect(readLocalDraft(s, 'pg_1', 1)).toBeNull();
    s.data.set(draftStorageKey('pg_1', 1), JSON.stringify({ answers: {}, savedAt: 'S' }));
    expect(readLocalDraft(s, 'pg_1', 1)?.baseUpdatedAt).toBeNull();
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(readLocalDraft(broken, 'pg_1', 1)).toBeNull();
    expect(() => writeLocalDraft(broken, 'pg_1', 1, local())).not.toThrow();
    expect(() => clearLocalDraft(broken, 'pg_1', 1)).not.toThrow();
    expect(readLocalDraft(null, 'pg_1', 1)).toBeNull();
  });
});

describe('answersForDraftSave', () => {
  it('去掉结构暂不合法的题，其余照常保存', () => {
    const ds = [decision({ id: 'm', type: 'multi', max: 1 }), decision({ id: 's', type: 'single' })];
    const answers = { m: ans(['a', 'b']), s: ans(['a']) };
    expect(answersForDraftSave(ds, answers)).toEqual({ s: ans(['a']) });
    expect(answersForDraftSave(ds, { s: ans(['a']) })).toEqual({ s: ans(['a']) });
  });

  it('多选少于下限在草稿里允许', () => {
    const ds = [decision({ id: 'm', type: 'multi', min: 2 })];
    expect(answersForDraftSave(ds, { m: ans(['a']) })).toEqual({ m: ans(['a']) });
  });
});

describe('沿用标记 carriedFrom', () => {
  const single = decisions[0]!;

  it('normalizeAnswer / sanitizeAnswers：保留合法的（正整数），丢掉非法的；整理后没内容的题照样去掉', () => {
    expect(normalizeAnswer(single, ans(['a'], { carriedFrom: 3 }))).toEqual(ans(['a'], { carriedFrom: 3 }));
    for (const bad of [0, -1, 1.5, '2', null, Number.NaN, Infinity]) {
      expect(normalizeAnswer(single, { ...ans(['a']), carriedFrom: bad })).toEqual(ans(['a']));
    }
    expect(normalizeAnswer(single, ans(['zz'], { carriedFrom: 1 }))).toBeNull();
    expect(normalizeAnswer(decisions[2]!, { selected: [], other: null, text: '内容', note: null, carriedFrom: 2 })).toEqual({ selected: [], other: null, text: '内容', note: null, carriedFrom: 2 });
    expect(sanitizeAnswers(decisions, { storage: ans(['a'], { carriedFrom: 1 }), notify: { ...ans(['b']), carriedFrom: 'x' } })).toEqual({
      storage: ans(['a'], { carriedFrom: 1 }),
      notify: ans(['b']),
    });
  });

  it('patchAnswer：改了选项或填写的内容才去掉沿用标记，只改备注时保留（推荐已改的提示还要在）', () => {
    expect(patchAnswer(single, ans(['a'], { carriedFrom: 1 }), { selected: ['b'] })).toEqual(ans(['b']));
    expect(patchAnswer(single, ans(['a'], { carriedFrom: 1 }), { note: '补一句' })).toEqual(ans(['a'], { note: '补一句', carriedFrom: 1 }));
    expect(patchAnswer(single, ans(['a'], { carriedFrom: 1 }), { selected: [] })).toBeNull();
  });

  it('carryAnswers：没带的补上版本号，带了的保留更早的；sameAnswer 只比内容', () => {
    expect(carryAnswers({ storage: ans(['a']), notify: ans(['b'], { carriedFrom: 1 }) }, 3)).toEqual({
      storage: ans(['a'], { carriedFrom: 3 }),
      notify: ans(['b'], { carriedFrom: 1 }),
    });
    expect(sameAnswer(ans(['a'], { carriedFrom: 1 }), ans(['a']))).toBe(true);
  });

  it('readLocalDraft：旧格式（carried / carriedFrom 另记）读出时并进答案，答案里已经带了的不覆盖', () => {
    const store = new Map<string, string>();
    const s: StorageLike = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) };
    const old = {
      answers: { storage: ans(['a']), notify: ans(['b'], { carriedFrom: 1 }), extra: { selected: [], other: null, text: 'x', note: null } },
      comment: '',
      carried: ['storage', 'notify', 'missing', 7],
      carriedFrom: 2,
      savedAt: 'S',
      synced: true,
      baseUpdatedAt: null,
    };
    store.set(draftStorageKey('pg_1', 3), JSON.stringify(old));
    expect(readLocalDraft(s, 'pg_1', 3)).toEqual({
      answers: { storage: ans(['a'], { carriedFrom: 2 }), notify: ans(['b'], { carriedFrom: 1 }), extra: { selected: [], other: null, text: 'x', note: null } },
      comment: '',
      savedAt: 'S',
      synced: true,
      baseUpdatedAt: null,
    });
    // 旧格式里没记版本号：不补
    store.set(draftStorageKey('pg_1', 3), JSON.stringify({ ...old, carriedFrom: null }));
    expect(readLocalDraft(s, 'pg_1', 3)?.answers.storage).toEqual(ans(['a']));
    // 新格式：写进去的就是答案里的 carriedFrom
    writeLocalDraft(s, 'pg_1', 4, local({ answers: { storage: ans(['a'], { carriedFrom: 1 }) } }));
    expect(JSON.parse(store.get(draftStorageKey('pg_1', 4))!)).not.toHaveProperty('carried');
    expect(readLocalDraft(s, 'pg_1', 4)?.answers).toEqual({ storage: ans(['a'], { carriedFrom: 1 }) });
  });
});

describe('patchAnswer', () => {
  const single = decisions[0]!;
  const text = decisions[2]!;
  it('改选项时去掉「其他」的内容；全部清空时返回 null', () => {
    const withOther = patchAnswer(single, undefined, { selected: ['_other'] })!;
    expect(withOther).toEqual(ans(['_other'], { other: '' }));
    expect(patchAnswer(single, { ...withOther, other: '放 NAS' }, { selected: ['a'] })).toEqual(ans(['a']));
    expect(patchAnswer(single, ans(['a']), { selected: [] })).toBeNull();
    expect(patchAnswer(single, ans(['a'], { note: '备注' }), { selected: [] })).toEqual(ans([], { note: '备注' }));
    expect(patchAnswer(single, ans([], { note: '备注' }), { note: '' })).toBeNull();
  });
  it('填空题只保留 text 和 note', () => {
    expect(patchAnswer(text, undefined, { text: '内容' })).toEqual({ selected: [], other: null, text: '内容', note: null });
    expect(patchAnswer(text, undefined, { text: '' })).toBeNull();
  });
});

describe('断网时在旧版本填的草稿：联网前 Agent 发了新版本', () => {
  const offline = (over: Partial<LocalDraft> = {}) => local({ answers: { storage: ans(['b']), gone: ans(['x']) }, comment: '离线写的总评', ...over });

  it('olderUnsyncedDraft：取版本最新的一份没同步、有内容的旧草稿', () => {
    const v1 = { version: 1, draft: offline() };
    const v2 = { version: 2, draft: offline({ comment: '第 2 版' }) };
    expect(olderUnsyncedDraft([v1, v2], null)).toBe(v2);
    expect(olderUnsyncedDraft([v2, v1], null)).toBe(v2);
    // 已经同步过、或什么都没填的不带
    expect(olderUnsyncedDraft([v1, { version: 2, draft: offline({ synced: true }) }], null)).toBe(v1);
    expect(olderUnsyncedDraft([{ version: 2, draft: offline({ answers: {}, comment: '  ' }) }], null)).toBeNull();
    expect(olderUnsyncedDraft([], null)).toBeNull();
  });

  it('olderUnsyncedDraft：服务端的上一版批阅来自更晚的版本时以服务端为准；同一版时用本机没同步的', () => {
    const v1 = { version: 1, draft: offline() };
    expect(olderUnsyncedDraft([v1], { comment: '', submitted: true, decisions: {}, version: 2, answers: { storage: ans(['a']) } })).toBeNull();
    expect(olderUnsyncedDraft([v1], { comment: '', submitted: true, decisions: {}, version: 1, answers: { storage: ans(['a']) } })).toBe(v1);
    const v2 = { version: 2, draft: offline() };
    expect(olderUnsyncedDraft([v2], { comment: '', submitted: true, decisions: {}, version: 1, answers: { storage: ans(['a']) } })).toBe(v2);
  });

  it('initialDraft：新版本没有本机草稿、服务端也没有批阅时，用旧版本没同步的草稿按题目预填，标沿用并需要同步', () => {
    const r = initialDraft({
      decisions,
      review: null,
      previousReview: { comment: '', submitted: true, decisions: {}, version: 1, answers: { storage: ans(['a']) } },
      local: null,
      olderLocal: { version: 2, draft: offline({ answers: { storage: ans(['b']), notify: ans(['a'], { carriedFrom: 1 }), gone: ans(['x']) } }) },
      editable: true,
    });
    expect(r).toEqual({
      answers: { storage: ans(['b'], { carriedFrom: 2 }), notify: ans(['a'], { carriedFrom: 1 }) },
      comment: '离线写的总评',
      fromVersion: 2,
      source: 'older-local',
      needsSync: true,
      changed: {},
    });
  });

  it('initialDraft：这一版已经有本机草稿或服务端批阅时，不再带旧版本的；只读时也不带', () => {
    const olderLocal = { version: 1, draft: offline() };
    const common = { decisions, previousReview: null, olderLocal, editable: true };
    expect(initialDraft({ ...common, review: null, local: local({ comment: '这一版' }) }).source).toBe('local');
    expect(initialDraft({ ...common, review: review(), local: null }).source).toBe('server');
    expect(initialDraft({ ...common, review: null, local: null, editable: false }).source).toBe('empty');
  });

  it('readLocalDrafts：按版本读出本机草稿，没有的跳过', () => {
    const store = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    };
    writeLocalDraft(storage, 'pg_1', 1, offline());
    writeLocalDraft(storage, 'pg_1', 3, offline({ synced: true }));
    expect(readLocalDrafts(storage, 'pg_1', [1, 2, 3]).map((d) => [d.version, d.draft.synced])).toEqual([
      [1, false],
      [3, true],
    ]);
    expect(readLocalDrafts(null, 'pg_1', [1])).toEqual([]);
  });
});

describe('题目换了、id 没变：沿用前比较题干和所选选项的文字', () => {
  const [storage, notify, extra] = decisions as [Decision, Decision, Decision];
  const names = { a: 'A', b: 'B', c: 'C' };
  const text = (t: string, extra: Partial<DecisionAnswer> = {}): DecisionAnswer => ({ selected: [], other: null, text: t, note: null, ...extra });
  type PrevDecision = PreviousReviewDTO['decisions'][string];
  /** 上一版（默认第 1 版）：题干和选项名默认和这一版一样，over 改其中几道题。 */
  function prevReview(answers: ReviewAnswers, over: Record<string, Partial<PrevDecision>> = {}, version = 1): PreviousReviewDTO {
    const one = (id: string, options: Record<string, string>): PrevDecision => ({ question: `${id}？`, recommended: [], options, ...over[id] });
    return { version, answers, comment: '', submitted: true, decisions: { storage: one('storage', names), notify: one('notify', names), extra: one('extra', {}) } };
  }

  it('normText：去掉首尾空白，连续空白（含换行、全角空格）合成一个空格', () => {
    expect(normText('  备份\n  存到   哪里？　')).toBe('备份 存到 哪里？');
  });

  it('carryMismatch：题干或所选选项的文字变了才算；没选的选项改名、空白不同不算', () => {
    const same = prevReview({});
    expect(carryMismatch(storage, ans(['a']), same)).toBe(false);
    expect(carryMismatch(storage, ans(['a']), prevReview({}, { storage: { question: '日志保留多久？' } }))).toBe(true);
    expect(carryMismatch(storage, ans(['a']), prevReview({}, { storage: { question: ' \n storage？  ' } }))).toBe(false);
    // 所选的选项改了名；没选的改名不算；名字只差空白不算
    expect(carryMismatch(storage, ans(['a']), prevReview({}, { storage: { options: { ...names, a: '甲' } } }))).toBe(true);
    expect(carryMismatch(storage, ans(['a']), prevReview({}, { storage: { options: { ...names, b: '乙' } } }))).toBe(false);
    expect(carryMismatch(storage, ans(['a']), prevReview({}, { storage: { options: { ...names, a: ' A ' } } }))).toBe(false);
    // 这一版有、上一版没有的选项：算不同
    expect(carryMismatch(storage, ans(['c']), prevReview({}, { storage: { options: { a: 'A', b: 'B' } } }))).toBe(true);
    // 「其他」不比；这一版已经没有的选项不在这里算（另有「已经没有了」的说明）
    expect(carryMismatch(storage, ans(['_other'], { other: '放 U 盘' }), same)).toBe(false);
    expect(carryMismatch(storage, ans(['zz']), same)).toBe(false);
    // 多选：任一所选选项改了名就算
    expect(carryMismatch(notify, ans(['a', 'b']), prevReview({}, { notify: { options: { ...names, b: '乙' } } }))).toBe(true);
    expect(carryMismatch(notify, ans(['a', 'c']), prevReview({}, { notify: { options: { ...names, b: '乙' } } }))).toBe(false);
    // 填空只比题干
    expect(carryMismatch(extra, text('/etc/caddy'), prevReview({}, { extra: { question: '还要备份什么？' } }))).toBe(true);
    expect(carryMismatch(extra, text('/etc/caddy'), same)).toBe(false);
  });

  it('carryMismatch：拿不到上一版这道题的题干（没有上一版、上一版没有这道题、旧服务端没给 question）时按对得上处理', () => {
    expect(carryMismatch(storage, ans(['a']), null)).toBe(false);
    expect(carryMismatch(storage, ans(['a']), { ...prevReview({}), decisions: {} })).toBe(false);
    const oldServer = prevReview({});
    const { question: _q, ...noQuestion } = oldServer.decisions.storage!;
    oldServer.decisions.storage = noQuestion as PrevDecision;
    expect(carryMismatch(storage, ans(['a']), oldServer)).toBe(false);
  });

  it('changedCarry：对不上时说明答的是什么——选项用上一版的名字、「其他：…」、填空写填的内容；只有备注时为 null', () => {
    const p = prevReview({}, { storage: { question: '存储放哪里？', options: { ...names, a: '旧的 A' } }, extra: { question: '还要备份什么？' } });
    expect(changedCarry(storage, ans(['a']), p)).toEqual({ version: 1, kind: 'choice', items: ['旧的 A'] });
    expect(changedCarry(storage, ans(['_other'], { other: ' 放 U 盘 ' }), p)).toEqual({ version: 1, kind: 'choice', items: ['其他：放 U 盘'] });
    expect(changedCarry(extra, text(' /etc/caddy '), p)).toEqual({ version: 1, kind: 'text', items: ['/etc/caddy'] });
    expect(changedCarry(storage, ans([], { note: '备注' }), p)).toBeNull();
    expect(changedCarry(storage, ans(['a']), prevReview({}))).toBeNull();
    expect(changedCarry(storage, undefined, p)).toBeNull();
  });

  // 浏览器当前时间：本机草稿的 12 小时新鲜期已过
  const base = { decisions, editable: true, now: Date.parse('2026-12-05T12:00:00.000Z') };
  /** 第 1 版：storage 换了题干，notify 选的 b 改了名，extra 换了题干。 */
  const changedPrev = (answers: ReviewAnswers, version = 1) =>
    prevReview(answers, { storage: { question: '存储放哪里？' }, notify: { options: { ...names, b: '旧的 B' } }, extra: { question: '还要备份什么？' } }, version);

  it('预填：题干变了、所选选项改了名的题不预填，changed 记下上一版答的是什么；其余照常预填', () => {
    const p = changedPrev({ storage: ans(['_other'], { other: '放 U 盘' }), notify: ans(['a', 'b']), extra: text('/etc/caddy') });
    const r = initialDraft({ ...base, review: null, local: null, previousReview: p });
    expect(r.answers).toEqual({});
    expect(r.changed).toEqual({
      storage: { version: 1, kind: 'choice', items: ['其他：放 U 盘'] },
      notify: { version: 1, kind: 'choice', items: ['A', '旧的 B'] },
      extra: { version: 1, kind: 'text', items: ['/etc/caddy'] },
    });
    // 都没预填、也没有总评：按空白处理
    expect(r).toMatchObject({ source: 'empty', fromVersion: null });
    // 多选里没改名的选项（a、c）照常预填
    const ok = initialDraft({ ...base, review: null, local: null, previousReview: changedPrev({ notify: ans(['a', 'c']) }) });
    expect(ok).toMatchObject({ answers: { notify: ans(['a', 'c'], { carriedFrom: 1 }) }, changed: {}, source: 'previous', fromVersion: 1 });
  });

  it('预填：只是补充说明、推荐理由、推荐项变了，照常沿用', () => {
    const now = [
      decision({ id: 'storage', type: 'single', options: [{ id: 'a', label: 'A', detail: '新的补充说明' }, { id: 'b', label: 'B', detail: null }], recommended: ['b'], reason: '新的推荐理由' }),
    ];
    const p = prevReview({ storage: ans(['a']) }, { storage: { recommended: ['a'] } });
    const r = initialDraft({ ...base, decisions: now, review: null, local: null, previousReview: p });
    expect(r.answers).toEqual({ storage: ans(['a'], { carriedFrom: 1 }) });
    expect(r.changed).toEqual({});
  });

  it('载入：服务端草稿里带 carriedFrom、和上一版对不上的答案按没答处理；这一版亲手改过的（没有 carriedFrom）不动', () => {
    const p = changedPrev({ storage: ans(['a']), notify: ans(['b']) });
    const r = initialDraft({
      ...base,
      review: review({ answers: { storage: ans(['a'], { carriedFrom: 1 }), notify: ans(['b']), extra: text('mine') } }),
      local: null,
      previousReview: p,
    });
    expect(r.source).toBe('server');
    expect(r.answers).toEqual({ notify: ans(['b']), extra: text('mine') });
    expect(r.changed).toEqual({ storage: { version: 1, kind: 'choice', items: ['A'] } });
    expect(r.needsSync).toBe(false);
    // 链式沿用（第 1 版的答案经第 2 版带到第 3 版，上一版是第 2 版）：照样和上一版比
    const chain = initialDraft({ ...base, review: review({ version: 3, answers: { storage: ans(['a'], { carriedFrom: 1 }) } }), local: null, previousReview: changedPrev({}, 2) });
    expect(chain.answers).toEqual({});
    expect(chain.changed.storage?.version).toBe(2);
  });

  it('载入：本机没同步的草稿同样去掉对不上的沿用答案，并照常同步', () => {
    const p = changedPrev({ storage: ans(['a']) });
    const r = initialDraft({ ...base, review: null, local: local({ answers: { storage: ans(['a'], { carriedFrom: 1 }), notify: ans(['c'], { carriedFrom: 1 }) } }), previousReview: p });
    expect(r).toMatchObject({ source: 'local', needsSync: true, answers: { notify: ans(['c'], { carriedFrom: 1 }) } });
    expect(Object.keys(r.answers)).toEqual(['notify']);
  });

  it('去掉的题：这一版写的备注留下（不再算沿用），上一版带过来的备注一起去掉', () => {
    const p = changedPrev({ storage: ans(['a'], { note: '上一版的备注' }) });
    const mine = initialDraft({ ...base, review: review({ answers: { storage: ans(['a'], { carriedFrom: 1, note: '这一版写的' }) } }), local: null, previousReview: p });
    expect(mine.answers).toEqual({ storage: ans([], { note: '这一版写的' }) });
    const carried = initialDraft({ ...base, review: review({ answers: { storage: ans(['a'], { carriedFrom: 1, note: '上一版的备注' }) } }), local: null, previousReview: p });
    expect(carried.answers).toEqual({});
  });

  it('沿用自比上一版还新的版本（本机没同步的旧草稿，那一版没有批阅记录）：拿不到那一版的题目，不比', () => {
    const p = changedPrev({ storage: ans(['b']) });
    const offline = local({ answers: { storage: ans(['a']) }, comment: '' });
    const r = initialDraft({ ...base, review: null, local: null, previousReview: p, olderLocal: { version: 2, draft: offline } });
    expect(r.answers).toEqual({ storage: ans(['a'], { carriedFrom: 2 }) });
    expect(dropChangedCarries(decisions, { storage: ans(['a'], { carriedFrom: 2 }) }, p).answers).toEqual({ storage: ans(['a'], { carriedFrom: 2 }) });
  });

  it('只读（已提交、旧版本）：原样显示，不比', () => {
    const r = initialDraft({ ...base, editable: false, review: review({ state: 'submitted', answers: { storage: ans(['a'], { carriedFrom: 1 }) } }), local: null, previousReview: changedPrev({}) });
    expect(r.answers).toEqual({ storage: ans(['a'], { carriedFrom: 1 }) });
    expect(r.changed).toEqual({});
  });
});
