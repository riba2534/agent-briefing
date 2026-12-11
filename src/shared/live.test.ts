import { describe, expect, it } from 'vitest';
import { boardColumns, dueText, durationText, isStale } from './live';

const NOW = new Date('2026-12-11T10:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

describe('可能过时', () => {
  it('写了 refresh：超过 1.5 倍没更新', () => {
    const card = { type: 'display' as const, state: null, refreshMinutes: 240 };
    expect(isStale({ ...card, lastUpdate: hoursAgo(6) }, NOW)).toBe(false);
    expect(isStale({ ...card, lastUpdate: hoursAgo(6.1) }, NOW)).toBe(true);
  });

  it('事项没写 refresh：等你、在做、等外部超过 72 小时；先放着、已完结不算（写了 refresh 也不算）；展示页没写 refresh 不算', () => {
    for (const state of ['needs_you', 'working', 'waiting'] as const) {
      expect(isStale({ type: 'item', state, refreshMinutes: null, lastUpdate: hoursAgo(72) }, NOW), state).toBe(false);
      expect(isStale({ type: 'item', state, refreshMinutes: null, lastUpdate: hoursAgo(73) }, NOW), state).toBe(true);
    }
    for (const state of ['on_hold', 'done'] as const) {
      expect(isStale({ type: 'item', state, refreshMinutes: null, lastUpdate: hoursAgo(1000) }, NOW), state).toBe(false);
      expect(isStale({ type: 'item', state, refreshMinutes: 60, lastUpdate: hoursAgo(1000) }, NOW), state).toBe(false);
    }
    expect(isStale({ type: 'display', state: null, refreshMinutes: null, lastUpdate: hoursAgo(1000) }, NOW)).toBe(false);
  });
});

describe('截止和时长的说法', () => {
  it('按 now 所在时区的日历算天数；3 天内和逾期警示，已完结不警示', () => {
    const now = new Date(2026, 11, 11, 23, 30);
    expect(dueText('2026-12-11', now)).toEqual({ text: '今天截止', soon: true });
    expect(dueText('2026-12-14', now)).toEqual({ text: '还有 3 天', soon: true });
    expect(dueText('2026-12-15', now)).toEqual({ text: '还有 4 天', soon: false });
    expect(dueText('2026-12-09', now)).toEqual({ text: '已逾期 2 天', soon: true });
    expect(dueText('2026-12-09', now, 'done')).toEqual({ text: '已逾期 2 天', soon: false });
    expect(dueText('明天', now)).toBeNull();
  });

  it('时长：不到 1 小时、N 小时（两天以内）、N 天', () => {
    expect(durationText(30 * 60_000)).toBe('不到 1 小时');
    expect(durationText(5 * 3_600_000)).toBe('5 小时');
    expect(durationText(47 * 3_600_000)).toBe('47 小时');
    expect(durationText(72 * 3_600_000)).toBe('3 天');
  });
});

describe('看板分列和排序', () => {
  const card = (id: string, state: 'needs_you' | 'working' | 'waiting' | 'on_hold' | 'done' | null, extra: { due?: string; since?: number; updated?: number } = {}) => ({
    id,
    state,
    due: extra.due ?? null,
    stateSince: extra.since === undefined ? null : hoursAgo(extra.since),
    lastUpdate: hoursAgo(extra.updated ?? 0),
  });

  it('等你：有截止的在前、从近到远；没截止的等得最久在前', () => {
    const { columns } = boardColumns([
      card('a', 'needs_you', { since: 1 }),
      card('b', 'needs_you', { due: '2026-12-30', since: 2 }),
      card('c', 'needs_you', { since: 50 }),
      card('d', 'needs_you', { due: '2026-12-12', since: 1 }),
    ]);
    expect(columns.needs_you.map((c) => c.id)).toEqual(['d', 'b', 'c', 'a']);
  });

  it('其余各列和已完结：最近更新的在前；没有 state 的放进 Agent 在做', () => {
    const { columns, done } = boardColumns([
      card('w1', 'working', { updated: 5 }),
      card('w2', 'working', { updated: 1 }),
      card('x', null, { updated: 3 }),
      card('h', 'on_hold'),
      card('e', 'waiting'),
      card('d1', 'done', { updated: 9 }),
      card('d2', 'done', { updated: 2 }),
    ]);
    expect(columns.working.map((c) => c.id)).toEqual(['w2', 'x', 'w1']);
    expect(columns.waiting.map((c) => c.id)).toEqual(['e']);
    expect(columns.on_hold.map((c) => c.id)).toEqual(['h']);
    expect(done.map((c) => c.id)).toEqual(['d2', 'd1']);
  });
});
