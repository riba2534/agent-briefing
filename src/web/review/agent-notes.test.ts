/**
 * Agent 的回复和进展：摆在哪里、默认展开几条、批注下面的回复怎么排、什么时候标为已看。
 */
import { describe, expect, it, vi } from 'vitest';
import type { AgentNoteDTO, AnnotationDTO } from '../../shared/web-api';
import { annotationReplies, clipText, NOTES_SHOWN, placeNotes, seenUpTo, shouldMarkSeen, shownCount, startMarkSeen, type SeenEnv, type SeenProgress } from './agent-notes';

let seq = 0;
function note(over: Partial<AgentNoteDTO> = {}): AgentNoteDTO {
  seq += 1;
  return {
    id: `nt_${seq}`,
    kind: 'progress',
    version: 2,
    text: `进展 ${seq}`,
    links: [],
    comment: null,
    annotation: null,
    keyName: 'laptop-agent',
    createdAt: `2026-12-07T01:${String(seq % 60).padStart(2, '0')}:00Z`,
    seen: true,
    ...over,
  };
}

function annoReply(annotationId: string, over: Partial<AgentNoteDTO> = {}): AgentNoteDTO {
  return note({ kind: 'annotation_reply', annotation: { id: annotationId, version: 1, kind: 'question', quote: '原文', body: '批注内容' }, ...over });
}

function anno(over: Partial<AnnotationDTO> = {}): AnnotationDTO {
  return {
    id: 'an_1',
    version: 1,
    anchor: { type: 'block', block: 'b2', section: '背景' },
    kind: 'question',
    body: '批注内容',
    status: 'open',
    agentReply: null,
    agentReplyVersion: null,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    fromVersion: 1,
    placement: null,
    submitted: true,
    ...over,
  };
}

describe('seenUpTo：标已看用的时间', () => {
  it('旧服务端（undefined）、没有条目、全都看过：null，不发请求', () => {
    expect(seenUpTo(undefined)).toBeNull();
    expect(seenUpTo([])).toBeNull();
    expect(seenUpTo([note(), note()])).toBeNull();
  });

  it('有没看过的：显示出来的最新一条的时间（不管没看过的是哪一条）', () => {
    const a = note({ createdAt: '2026-12-07T01:00:00Z', seen: false });
    const b = note({ createdAt: '2026-12-07T03:00:00Z' });
    const c = note({ createdAt: '2026-12-07T02:00:00Z' });
    expect(seenUpTo([a, b, c])).toBe('2026-12-07T03:00:00Z');
  });
});

describe('shouldMarkSeen', () => {
  it('没有 upTo 不发；没发过就发；发过同一个或更晚的不再发；有更新的再发', () => {
    expect(shouldMarkSeen(null, null)).toBe(false);
    expect(shouldMarkSeen('2026-12-07T01:00:00Z', null)).toBe(true);
    expect(shouldMarkSeen('2026-12-07T01:00:00Z', '2026-12-07T01:00:00Z')).toBe(false);
    expect(shouldMarkSeen('2026-12-07T01:00:00Z', '2026-12-07T02:00:00Z')).toBe(false);
    expect(shouldMarkSeen('2026-12-07T03:00:00Z', '2026-12-07T02:00:00Z')).toBe(true);
  });
});

describe('startMarkSeen：调用时机', () => {
  function env(visible = true, result: () => Promise<unknown> = () => Promise.resolve({ unseen: 0 })) {
    const listeners = new Set<() => void>();
    const state = { visible };
    const post = vi.fn((_upTo: string) => result());
    const e: SeenEnv = {
      visible: () => state.visible,
      onVisible: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      post,
    };
    const show = () => {
      state.visible = true;
      for (const l of [...listeners]) l();
    };
    return { e, post, listeners, show, state };
  }

  it('页面在前台、有没看过的：马上发一次，带上 upTo', () => {
    const { e, post } = env();
    const progress: SeenProgress = { posted: null };
    startMarkSeen('2026-12-07T01:00:00Z', progress, e);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('2026-12-07T01:00:00Z');
    expect(progress.posted).toBe('2026-12-07T01:00:00Z');
  });

  it('全都看过（upTo 为 null）：不发，也不等', () => {
    const { e, post, listeners } = env(false);
    startMarkSeen(null, { posted: null }, e);
    expect(post).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it('页面在后台：等回到前台再发；还没回来就离开页面（取消）不发', () => {
    const a = env(false);
    startMarkSeen('2026-12-07T01:00:00Z', { posted: null }, a.e);
    expect(a.post).not.toHaveBeenCalled();
    a.show();
    expect(a.post).toHaveBeenCalledTimes(1);
    a.show();
    expect(a.post).toHaveBeenCalledTimes(1);

    const b = env(false);
    const cancel = startMarkSeen('2026-12-07T01:00:00Z', { posted: null }, b.e);
    cancel();
    b.show();
    expect(b.post).not.toHaveBeenCalled();
    expect(b.listeners.size).toBe(0);
  });

  it('同一个 upTo 只发一次（重新渲染、刷新回来没有新条目）；刷新带来更新的条目时再发', () => {
    const { e, post } = env();
    const progress: SeenProgress = { posted: null };
    startMarkSeen('2026-12-07T01:00:00Z', progress, e);
    startMarkSeen('2026-12-07T01:00:00Z', progress, e);
    expect(post).toHaveBeenCalledTimes(1);
    startMarkSeen('2026-12-07T02:00:00Z', progress, e);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith('2026-12-07T02:00:00Z');
  });

  it('失败（旧服务端 404、断网）不抛错，进度退回去，下次还能再发', async () => {
    const { e, post } = env(true, () => Promise.reject(new Error('404')));
    const progress: SeenProgress = { posted: null };
    expect(() => startMarkSeen('2026-12-07T01:00:00Z', progress, e)).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(progress.posted).toBeNull();
    startMarkSeen('2026-12-07T01:00:00Z', progress, e);
    expect(post).toHaveBeenCalledTimes(2);
  });
});

describe('placeNotes：卡片里的和跟在批注下面的', () => {
  it('进展、回复总评、回复的批注不在批注栏里的进卡片（新的在前）；回复的批注在批注栏里的按批注 id 分开（写的先后）', () => {
    const p1 = note({ text: 'p1' });
    const c1 = note({ kind: 'comment_reply', comment: { version: 1, text: '总评' }, text: 'c1' });
    const listed1 = annoReply('an_listed', { text: 'l1', seen: false });
    const orphan = annoReply('an_gone', { text: 'o1' });
    const deleted = note({ kind: 'annotation_reply', annotation: null, text: 'd1' });
    const listed2 = annoReply('an_listed', { text: 'l2' });
    const placed = placeNotes([p1, c1, listed1, orphan, deleted, listed2], new Set(['an_listed']));
    expect(placed.card.map((n) => n.text)).toEqual(['d1', 'o1', 'c1', 'p1']);
    expect(placed.byAnnotation.get('an_listed')?.map((n) => n.text)).toEqual(['l1', 'l2']);
    expect(placed.inList).toEqual({ count: 2, unseen: 1 });
  });

  it('旧服务端：什么都没有', () => {
    const placed = placeNotes(undefined, new Set());
    expect(placed.card).toEqual([]);
    expect(placed.byAnnotation.size).toBe(0);
    expect(placed.inList).toEqual({ count: 0, unseen: 0 });
  });
});

describe('shownCount：默认展开几条', () => {
  const items = Array.from({ length: 8 }, () => note());
  it(`至少 ${NOTES_SHOWN} 条，不够就全部`, () => {
    expect(shownCount(items, () => false)).toBe(NOTES_SHOWN);
    expect(shownCount(items.slice(0, 2), () => false)).toBe(2);
  });
  it('没看过的一条不收（新的在前，展开到最后一条新的）', () => {
    const fresh = new Set(items.slice(0, 5).map((n) => n.id));
    expect(shownCount(items, (n) => fresh.has(n.id))).toBe(5);
  });
});

describe('annotationReplies：批注下面的回复按时间先后', () => {
  const versions = [
    { version: 1, createdAt: '2026-12-01T00:00:00Z', keyName: null },
    { version: 2, createdAt: '2026-12-03T00:00:00Z', keyName: null },
  ];
  it('发新版本时写的（按那一版的发布时间）和不发版本写的排在一起', () => {
    const early = annoReply('an_1', { createdAt: '2026-12-02T00:00:00Z', text: '先回一句' });
    const late = annoReply('an_1', { createdAt: '2026-12-04T00:00:00Z', text: '后来又补了一句' });
    const list = annotationReplies(anno({ agentReply: '第 2 版里改了', agentReplyVersion: 2 }), [early, late], versions);
    expect(list.map((r) => r.text)).toEqual(['先回一句', '第 2 版里改了', '后来又补了一句']);
    expect(list[1]).toMatchObject({ key: 'fm', version: 2, note: null, at: '2026-12-03T00:00:00Z' });
  });
  it('没有回复：空；只有发新版本时写的：照旧一条', () => {
    expect(annotationReplies(anno(), undefined, versions)).toEqual([]);
    expect(annotationReplies(anno({ agentReply: '改了', agentReplyVersion: 9 }), [], versions)).toEqual([
      { key: 'fm', version: 9, text: '改了', note: null, at: null },
    ]);
  });
});

describe('clipText', () => {
  it('按码点截，截了加「…」；不长不截', () => {
    expect(clipText('一二三四五', 3)).toEqual({ text: '一二三…', clipped: true });
    expect(clipText('一二三', 3)).toEqual({ text: '一二三', clipped: false });
    expect(clipText('😀😀😀😀', 2)).toEqual({ text: '😀😀…', clipped: true });
  });
  it('很长的文字也只看前面一截', () => {
    const long = 'a'.repeat(1_000_000);
    const t0 = performance.now();
    expect(clipText(long, 120).text).toHaveLength(121);
    expect(performance.now() - t0).toBeLessThan(100);
  });
});
