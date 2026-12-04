/**
 * 批阅视图里的「待批阅队列」：页头的上一份、下一份和位置，提交后的「下一份待批阅」。
 * 只用现有的网页接口：空间的待批阅列表（顺序和「待批阅」列表一致）、空间列表（别的空间的待批阅数）。
 * 页面标题、空间名都按纯文本显示。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router';
import type { PageListResponse, SpaceDTO } from '../../shared/web-api';
import { api } from '../api';
import { IconCaretRight, IconCheck } from '../components/icons';
import { pageHref, pageListPath, spaceHref } from '../pages/lib/space-view';
import { StatusMark } from '../ui/StatusChip';
import { buildQueue, otherPendingSpaces, type QueueAnchor, type QueueEntry, type ReviewQueue } from './navigation';

/** 从队列跳到另一份时带上这个 state：新页面打开后把焦点放到标题上，读屏从标题开始读。 */
export const FROM_QUEUE = { fromQueue: true } as const;

export function cameFromQueue(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as { fromQueue?: unknown }).fromQueue === true;
}

export interface OtherSpace {
  id: string;
  name: string;
  pending: number;
}

export interface QueueState {
  queue: ReviewQueue | null;
  /** 当前空间没有下一份时，别的空间里待批阅的；不需要查时为空数组。 */
  others: OtherSpace[];
  /** 数据对应最近一次加载（提交后重新加载完成之前为 false）。 */
  fresh: boolean;
  reload: () => void;
}

/** 加载当前页所在空间的待批阅队列。拿不到时不显示导航，不影响批阅本身。 */
export function useReviewQueue(spaceId: string, anchor: QueueAnchor): QueueState {
  const [tick, setTick] = useState(0);
  const [data, setData] = useState<{ tick: number; queue: ReviewQueue | null; others: OtherSpace[] } | null>(null);
  const { id, updatedAt } = anchor;
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await api<PageListResponse>('GET', pageListPath(spaceId, { kind: 'all' }, 'pending'));
        const queue = buildQueue(list, { id, updatedAt });
        let others: OtherSpace[] = [];
        if (!queue.next) {
          const spaces = await api<{ items: SpaceDTO[] }>('GET', '/api/web/spaces').catch(() => null);
          others = spaces ? otherPendingSpaces(spaces.items, spaceId) : [];
        }
        if (alive) setData({ tick, queue, others });
      } catch {
        if (alive) setData({ tick, queue: null, others: [] });
      }
    })();
    return () => {
      alive = false;
    };
  }, [spaceId, id, updatedAt, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { queue: data?.queue ?? null, others: data?.others ?? [], fresh: data?.tick === tick, reload };
}

function QueueLink({ dir, entry }: { dir: 'prev' | 'next'; entry: QueueEntry | null }) {
  const word = dir === 'prev' ? '上一份' : '下一份';
  const body = (
    <>
      <IconCaretRight />
      <span className="q-lbl">{word}</span>
    </>
  );
  if (!entry) {
    return (
      <button type="button" className={`btn sm q-btn ${dir}`} disabled aria-label={`${word}：没有了`}>
        {body}
      </button>
    );
  }
  const title = entry.title || '（无标题）';
  return (
    <Link className={`btn sm q-btn ${dir}`} to={pageHref(entry.id)} state={FROM_QUEUE} aria-label={`${word}待批阅：${title}`} title={title}>
      {body}
    </Link>
  );
}

/** 页头右侧：在待批阅里的位置，上一份、下一份。顺序和空间的「待批阅」列表一致。 */
export function QueueNav({ queue }: { queue: ReviewQueue | null }) {
  if (!queue || queue.total === 0) return null;
  const { position, total, prev, next } = queue;
  return (
    <nav className="queue-nav" aria-label="待批阅的页面">
      {position !== null ? (
        <span className="q-pos">
          <span aria-hidden="true">
            待批阅 <b>{position}</b>/{total}
          </span>
          <span className="sr-only">
            第 {position} 份待批阅，共 {total} 份
          </span>
        </span>
      ) : (
        <span className="q-pos">
          还有 <b>{total}</b> 份待批阅
        </span>
      )}
      {position !== null ? <QueueLink dir="prev" entry={prev} /> : null}
      <QueueLink dir="next" entry={next} />
    </nav>
  );
}

export interface NextUpProps {
  queue: ReviewQueue;
  others: OtherSpace[];
  space: { id: string; name: string };
  /** 主操作（打开下一份；没有时去别的空间或回到列表）的引用：提交成功后把焦点放过去。 */
  actionRef: RefObject<HTMLAnchorElement | null>;
}

/** 批完之后：下一份待批阅；这个空间批完了就说清楚，给回到列表的入口，别的空间还有待批阅时也给入口。 */
export function NextUp({ queue, others, space, actionRef }: NextUpProps) {
  if (queue.next) {
    const title = queue.next.title || '（无标题）';
    return (
      <section className="banner next-up" aria-label="下一份待批阅">
        <span className="ico" aria-hidden="true">
          <StatusMark kind="needs" />
        </span>
        <div className="grow">
          <div className="nu-label">下一份待批阅 · 还有 {queue.total} 份</div>
          <div className="nu-title">{title}</div>
        </div>
        <div className="acts">
          <Link ref={actionRef} className="btn sm primary" to={pageHref(queue.next.id)} state={FROM_QUEUE} aria-label={`打开下一份：${title}`}>
            打开下一份
            <IconCaretRight />
          </Link>
        </div>
      </section>
    );
  }
  const first = others[0];
  return (
    <section className="banner ok next-up" aria-label="待批阅都批完了">
      <span className="ico" aria-hidden="true">
        <IconCheck />
      </span>
      <div className="grow">
        <b>「{space.name}」里的待批阅都批完了。</b>
        {first ? (
          <div className="sub">
            别的空间还有：
            {others.slice(0, 3).map((s, i) => (
              <span key={s.id}>
                {i > 0 ? '、' : null}
                <Link to={spaceHref(s.id, { kind: 'all' }, 'pending')}>{s.name}</Link> {s.pending} 份
              </span>
            ))}
            {others.length > 3 ? ` 等 ${others.length} 个空间` : null}
          </div>
        ) : null}
      </div>
      <div className="acts">
        {first ? (
          <>
            <Link className="btn sm" to={spaceHref(space.id, { kind: 'all' })}>
              回到页面列表
            </Link>
            <Link ref={actionRef} className="btn sm primary" to={spaceHref(first.id, { kind: 'all' }, 'pending')} aria-label={`去「${first.name}」的待批阅`}>
              去「{first.name}」
              <IconCaretRight />
            </Link>
          </>
        ) : (
          <Link ref={actionRef} className="btn sm" to={spaceHref(space.id, { kind: 'all' })}>
            回到页面列表
          </Link>
        )}
      </div>
    </section>
  );
}

/**
 * 提交成功后等最新的队列回来，把焦点放到「下一份」的主操作上（键盘一步就能进下一份，读屏也会读出去向）；
 * 队列没拿到时放到 fallback 上，不让焦点落回页面顶层。
 */
export function useFocusWhenFresh(
  want: boolean,
  fresh: boolean,
  ref: RefObject<HTMLElement | null>,
  fallback: RefObject<HTMLElement | null>,
  done: () => void,
): void {
  const doneRef = useRef(done);
  doneRef.current = done;
  useEffect(() => {
    if (!want || !fresh) return;
    (ref.current ?? fallback.current)?.focus({ preventScroll: true });
    doneRef.current();
  }, [want, fresh, ref, fallback]);
}
