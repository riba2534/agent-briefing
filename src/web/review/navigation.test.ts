import { describe, expect, it } from 'vitest';
import type { Decision, DecisionAnswer, ReviewAnswers } from '../../shared/briefing/types';
import { arrivedAt, type PageListItemDTO, type PageListResponse, type SpaceDTO } from '../../shared/web-api';
import { buildQueue, isTypingTarget, nextUnanswered, otherPendingSpaces, previousDecision } from './navigation';

function dec(id: string, required = true): Decision {
  return {
    id,
    question: `${id}？`,
    type: 'single',
    options: [
      { id: 'a', label: 'A', detail: null },
      { id: 'b', label: 'B', detail: null },
    ],
    recommended: [],
    reason: null,
    allowOther: false,
    required,
    min: null,
    max: null,
    placeholder: null,
    line: 1,
    blockId: `b-${id}`,
  };
}

const done: DecisionAnswer = { selected: ['a'], other: null, text: null, note: null };
const answered = (...ids: string[]): ReviewAnswers => Object.fromEntries(ids.map((id) => [id, done]));

// q1 必答、q2 必答、q3 可不答、q4 必答、q5 可不答
const DECS = [dec('q1'), dec('q2'), dec('q3', false), dec('q4'), dec('q5', false)];

describe('nextUnanswered：下一题', () => {
  const ids = (from: string | null, answers: ReviewAnswers) => nextUnanswered(DECS, answers, from)?.id ?? null;

  it('还没到过任何题：从第一道没答的必答题开始', () => {
    expect(ids(null, {})).toBe('q1');
    expect(ids(null, answered('q1'))).toBe('q2');
  });

  it('从当前题往后找没答的必答题，跳过已答的和可不答的', () => {
    expect(ids('q1', answered('q1'))).toBe('q2');
    expect(ids('q2', answered('q1', 'q2'))).toBe('q4');
  });

  it('后面没有了就绕回前面没答的必答题；必答优先于排在前面的可不答题', () => {
    expect(ids('q4', answered('q2', 'q4'))).toBe('q1');
    // q3（可不答）就在 q2 后面，但 q1 还没答：先回 q1
    expect(ids('q2', answered('q2', 'q4'))).toBe('q1');
  });

  it('必答都答了，再按同样的顺序找可不答的题', () => {
    expect(ids('q1', answered('q1', 'q2', 'q4'))).toBe('q3');
    expect(ids('q4', answered('q1', 'q2', 'q4'))).toBe('q5');
    expect(ids('q5', answered('q1', 'q2', 'q4', 'q5'))).toBe('q3');
  });

  it('当前题自己没答、又是唯一没答的：停在它上面；全部答完返回 null（该去提交了）', () => {
    expect(ids('q2', answered('q1', 'q3', 'q4', 'q5'))).toBe('q2');
    expect(ids('q3', answered('q1', 'q2', 'q3', 'q4', 'q5'))).toBeNull();
    expect(nextUnanswered([], {}, null)).toBeNull();
  });

  it('选了「其他」却没写内容不算答过', () => {
    const d = { ...dec('o'), allowOther: true };
    expect(nextUnanswered([d], { o: { selected: ['_other'], other: '', text: null, note: null } }, null)?.id).toBe('o');
  });

  it('找不到 fromId（例如题目被删了）按从头找处理', () => {
    expect(ids('gone', answered('q1'))).toBe('q2');
  });
});

describe('previousDecision：上一题', () => {
  it('文档顺序里的前一题，不管答没答；第一题没有上一题', () => {
    expect(previousDecision(DECS, 'q4')?.id).toBe('q3');
    expect(previousDecision(DECS, 'q2')?.id).toBe('q1');
    expect(previousDecision(DECS, 'q1')).toBeNull();
    expect(previousDecision(DECS, 'gone')).toBeNull();
  });
});

describe('isTypingTarget：在哪里按 J / K 不当快捷键', () => {
  it('文本框、多行文本、下拉框、可编辑区域算打字', () => {
    expect(isTypingTarget({ tagName: 'INPUT', type: 'text' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'input' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'INPUT', type: 'search' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true);
  });

  it('单选框、多选框、按钮、普通元素不算：选完一项可以直接按 J 去下一题', () => {
    expect(isTypingTarget({ tagName: 'INPUT', type: 'radio' } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget({ tagName: 'INPUT', type: 'checkbox' } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget({ tagName: 'BUTTON' } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget({ tagName: 'BODY', isContentEditable: false } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

function item(id: string, publishedAt: string, title = `页面 ${id}`): PageListItemDTO {
  // updatedAt 故意和发布时间不同（取走、移动、归档会改它），队列只看 publishedAt
  return { id, slug: null, title, summary: '', status: 'pending', version: 1, folderId: null, path: '/', requiredCount: 1, keyName: null, updatedAt: '2026-12-05T00:00:00.000Z', publishedAt };
}

function list(items: PageListItemDTO[], pending = items.length): PageListResponse {
  return { items, counts: { all: pending, pending, reviewed: 0, collected: 0, archived: 0 } };
}

describe('arrivedAt：来到队列的时间', () => {
  it('用发布当前版本的时间；旧服务端没有 publishedAt 时用 updatedAt', () => {
    expect(arrivedAt({ publishedAt: '2026-12-04T01:00:00.000Z', updatedAt: '2026-12-05T00:00:00.000Z' })).toBe('2026-12-04T01:00:00.000Z');
    expect(arrivedAt({ updatedAt: '2026-12-05T00:00:00.000Z' })).toBe('2026-12-05T00:00:00.000Z');
  });
});

describe('buildQueue：待处理队列里的上一份、下一份', () => {
  // 和「待处理」列表一样按发布时间从早到晚：p1 最早来
  const items = [item('pg_1', '2026-12-04T01:00:00.000Z'), item('pg_2', '2026-12-04T02:00:00.000Z'), item('pg_3', '2026-12-04T03:00:00.000Z')];
  const at = (id: string, arrivedAt: string) => ({ id, arrivedAt });

  it('队列里有汇报时标 mixed（界面上叫「待处理」）；只有方案时不设，和以前一样', () => {
    const a = at('pg_2', '2026-12-04T02:00:00.000Z');
    expect(buildQueue(list(items), a)).not.toHaveProperty('mixed');
    const withReport = items.map((p, i) => (i === 2 ? { ...p, type: 'report' as const } : { ...p, type: 'plan' as const }));
    expect(buildQueue(list(withReport), a)).toMatchObject({ mixed: true, position: 2 });
    // 列表被截断、汇报不在这一页里：按 typeCounts 认
    expect(buildQueue({ ...list(items), typeCounts: { plan: 3, report: 1 } }, a).mixed).toBe(true);
  });

  it('当前页在队列里：位置、相邻的前后两份，首尾不绕回', () => {
    expect(buildQueue(list(items), at('pg_2', '2026-12-04T02:00:00.000Z'))).toEqual({
      total: 3,
      position: 2,
      prev: { id: 'pg_1', title: '页面 pg_1' },
      next: { id: 'pg_3', title: '页面 pg_3' },
    });
    const first = buildQueue(list(items), at('pg_1', '2026-12-04T01:00:00.000Z'));
    expect(first).toMatchObject({ position: 1, prev: null, next: { id: 'pg_2' } });
    const last = buildQueue(list(items), at('pg_3', '2026-12-04T03:00:00.000Z'));
    expect(last).toMatchObject({ position: 3, prev: { id: 'pg_2' }, next: null });
  });

  it('刚提交（已不在队列里）：按它来的时间找排在它后面（来得更晚）的第一份', () => {
    // pg_2 排在 pg_1 和 pg_3 之间，提交后列表里只剩 pg_1、pg_3
    const rest = [items[0]!, items[2]!];
    expect(buildQueue(list(rest), at('pg_2', '2026-12-04T02:00:00.000Z'))).toEqual({
      total: 2,
      position: null,
      prev: null,
      next: { id: 'pg_3', title: '页面 pg_3' },
    });
  });

  it('后面没有了就绕回队首；队列空了 next 为 null', () => {
    const rest = [items[0]!, items[1]!];
    expect(buildQueue(list(rest), at('pg_3', '2026-12-04T03:00:00.000Z')).next?.id).toBe('pg_1');
    expect(buildQueue(list([]), at('pg_1', '2026-12-04T01:00:00.000Z'))).toEqual({ total: 0, position: null, prev: null, next: null });
  });

  it('发布时间相同时和列表一样按 id 排', () => {
    const t = '2026-12-04T02:00:00.000Z';
    const same = [item('pg_a', t), item('pg_c', t)];
    expect(buildQueue(list(same), at('pg_b', t)).next?.id).toBe('pg_c');
    expect(buildQueue(list(same), at('pg_0', t)).next?.id).toBe('pg_a');
  });

  it('总数用接口的计数（列表超过上限只返回一部分时也准确）；列表被截断时不绕回队首', () => {
    expect(buildQueue(list(items, 900), at('pg_2', '2026-12-04T02:00:00.000Z')).total).toBe(900);
    // 当前页排在接口返回的 500 条之后：不知道它后面是谁，不给下一份，也不跳回队首
    expect(buildQueue(list(items, 900), at('pg_9', '2026-12-04T09:00:00.000Z'))).toEqual({ total: 900, position: null, prev: null, next: null });
  });
});

describe('otherPendingSpaces', () => {
  const space = (id: string, name: string, pending: number): SpaceDTO => ({
    id,
    name,
    description: '',
    createdAt: '',
    updatedAt: '',
    counts: { pages: pending, pending, reviewed: 0, archived: 0, folders: 0, keys: 0 },
  });

  it('只列别的空间里还有待批阅的，保持接口顺序', () => {
    const spaces = [space('sp_1', '当前', 2), space('sp_2', '运维', 0), space('sp_3', '前端', 3), space('sp_4', '数据', 1)];
    expect(otherPendingSpaces(spaces, 'sp_1')).toEqual([
      { id: 'sp_3', name: '前端', pending: 3 },
      { id: 'sp_4', name: '数据', pending: 1 },
    ]);
  });
});
