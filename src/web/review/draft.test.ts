import { describe, expect, it } from 'vitest';
import type { Decision, DecisionAnswer } from '../../shared/briefing/types';
import type { ReviewDTO } from '../../shared/web-api';
import {
  answersForDraftSave,
  clearLocalDraft,
  draftStorageKey,
  initialDraft,
  patchAnswer,
  readLocalDraft,
  sanitizeAnswers,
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
    carried: [],
    carriedFrom: null,
    savedAt: '2026-12-04T10:05:00.000Z',
    synced: false,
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
  const base = { decisions, previousReview: null, editable: true };

  it('本机有未同步的修改且比服务端新：用本机的，并需要同步', () => {
    const r = initialDraft({ ...base, review: review(), local: local() });
    expect(r.source).toBe('local');
    expect(r.answers).toEqual({ storage: ans(['b']) });
    expect(r.comment).toBe('本机总评');
    expect(r.needsSync).toBe(true);
  });

  it('本机的比服务端旧：用服务端的', () => {
    const r = initialDraft({ ...base, review: review(), local: local({ savedAt: '2026-12-04T09:00:00.000Z' }) });
    expect(r.source).toBe('server');
    expect(r.answers).toEqual({ storage: ans(['a']) });
    expect(r.comment).toBe('服务端总评');
    expect(r.needsSync).toBe(false);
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

  it('都没有：按上一版答案预填，标沿用；上一版里已经不存在的题不预填', () => {
    const r = initialDraft({
      ...base,
      review: null,
      local: null,
      previousReview: { version: 1, answers: { storage: ans(['a']), gone: ans(['x']), notify: ans(['zz']) } },
    });
    expect(r.source).toBe('previous');
    expect(r.answers).toEqual({ storage: ans(['a']) });
    expect(r.carried).toEqual(['storage']);
    expect(r.carriedFrom).toBe(1);
    expect(r.comment).toBe('');
    expect(r.needsSync).toBe(false);
  });

  it('本机草稿优先于上一版答案（例如 409 后带过来的答案）', () => {
    const r = initialDraft({
      ...base,
      review: null,
      local: local({ carried: ['storage', 'gone'], carriedFrom: 2 }),
      previousReview: { version: 1, answers: { storage: ans(['a']) } },
    });
    expect(r.answers).toEqual({ storage: ans(['b']) });
    expect(r.carried).toEqual(['storage']);
    expect(r.carriedFrom).toBe(2);
  });

  it('服务端草稿和本机记的沿用标记：答案没改过才继续显示', () => {
    const same = initialDraft({ ...base, review: review(), local: local({ answers: { storage: ans(['a']) }, carried: ['storage'], carriedFrom: 1, synced: true }) });
    expect(same.carried).toEqual(['storage']);
    expect(same.carriedFrom).toBe(1);
    const changed = initialDraft({ ...base, review: review(), local: local({ answers: { storage: ans(['c']) }, carried: ['storage'], carriedFrom: 1, synced: true }) });
    expect(changed.carried).toEqual([]);
  });

  it('只读（已提交或旧版本）：只用服务端数据，忽略本机', () => {
    const r = initialDraft({ ...base, editable: false, review: review({ state: 'submitted' }), local: local() });
    expect(r.source).toBe('server');
    expect(r.answers).toEqual({ storage: ans(['a']) });
    expect(r.needsSync).toBe(false);
    const empty = initialDraft({ ...base, editable: false, review: null, local: local(), previousReview: { version: 1, answers: { storage: ans(['a']) } } });
    expect(empty.answers).toEqual({});
    expect(empty.carried).toEqual([]);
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
