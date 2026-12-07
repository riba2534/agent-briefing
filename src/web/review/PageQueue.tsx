/**
 * 批阅视图里的「待批阅队列」：页头的上一份、下一份和位置；提交后自动进入下一份时「上一份已提交」的提示；
 * 留在本页时（这个空间批完了、下一份没取到）的「批完了」或「下一份待批阅」。
 * 只用现有的网页接口：空间的待批阅列表（顺序和「待批阅」列表一致）、空间列表（别的空间的待批阅数）。
 * 页面标题、空间名都按纯文本显示。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router';
import { api } from '../api';
import { IconCaretRight, IconCheck } from '../components/icons';
import { pageHref, pendingWord, spaceHref } from '../pages/lib/space-view';
import { StatusMark, VerdictChip } from '../ui/StatusChip';
import { loadQueue, pausableTimer, type OtherSpace, type QueueData, type SubmittedPage } from './advance';
import { autoNext, type QueueAnchor, type QueueEntry, type ReviewQueue } from './navigation';
import { ackSuffix } from './report';

export type { OtherSpace };

/** 从队列跳到另一份时带上这个 state：新页面打开后把焦点放到标题上，读屏从标题开始读。 */
export const FROM_QUEUE = { fromQueue: true } as const;

export function cameFromQueue(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as { fromQueue?: unknown }).fromQueue === true;
}

export interface QueueState {
  queue: ReviewQueue | null;
  /** 当前空间没有下一份时，别的空间里待批阅的；不需要查时为空数组。 */
  others: OtherSpace[];
  /** 数据对应最近一次加载（提交后重新加载完成之前为 false）。 */
  fresh: boolean;
  reload: () => void;
  /** 用别处刚拉到的队列（提交后找下一份时拉的）当作最新数据，不再请求一次。 */
  adopt: (data: QueueData) => void;
  /** 回到前台时悄悄重新取：新数据回来之前照旧显示原来的，fresh 不变（「批完了」「下一份」不会先消失再出现）。 */
  refresh: () => void;
}

const getJson = <T,>(path: string) => api<T>('GET', path);

/** 加载当前页所在空间的待批阅队列。拿不到时不显示导航，不影响批阅本身。 */
export function useReviewQueue(spaceId: string, anchor: QueueAnchor): QueueState {
  const [tick, setTick] = useState(0);
  const [quiet, setQuiet] = useState(0);
  const [data, setData] = useState<{ tick: number; queue: ReviewQueue | null; others: OtherSpace[] } | null>(null);
  const tickRef = useRef(tick);
  tickRef.current = tick;
  /** 每次加载和 adopt 都换一代：adopt 之后，还没回来的那次加载回来了也不再覆盖。 */
  const genRef = useRef(0);
  const { id, arrivedAt } = anchor;
  useEffect(() => {
    let alive = true;
    const gen = ++genRef.current;
    const current = () => alive && genRef.current === gen;
    loadQueue(getJson, spaceId, { id, arrivedAt }).then(
      ({ queue, others }) => current() && setData({ tick, queue, others }),
      // 悄悄重新取（refresh）没取到时保留原来的
      () => current() && setData((prev) => (prev?.tick === tick ? prev : { tick, queue: null, others: [] })),
    );
    return () => {
      alive = false;
    };
  }, [spaceId, id, arrivedAt, tick, quiet]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const refresh = useCallback(() => setQuiet((q) => q + 1), []);
  const adopt = useCallback((d: QueueData) => {
    genRef.current++;
    setData({ tick: tickRef.current, queue: d.queue, others: d.others });
  }, []);
  return { queue: data?.queue ?? null, others: data?.others ?? [], fresh: data?.tick === tick, reload, adopt, refresh };
}

/** 队列里只有方案时叫「待批阅」（和以前一样）；有汇报时叫「待处理」。 */
function queueWord(queue: Pick<ReviewQueue, 'mixed'>): string {
  return pendingWord(queue.mixed ? 'mixed' : 'plan');
}

function QueueLink({ dir, entry, noun }: { dir: 'prev' | 'next'; entry: QueueEntry | null; noun: string }) {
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
    <Link className={`btn sm q-btn ${dir}`} to={pageHref(entry.id)} state={FROM_QUEUE} aria-label={`${word}${noun}：${title}`} title={title}>
      {body}
    </Link>
  );
}

/** 页头右侧：在待批阅里的位置，上一份、下一份。顺序和空间的「待批阅」列表一致。 */
export function QueueNav({ queue }: { queue: ReviewQueue | null }) {
  if (!queue || queue.total === 0) return null;
  const { position, total, prev, next } = queue;
  const noun = queueWord(queue);
  return (
    <nav className="queue-nav" aria-label={`${noun}的页面`}>
      {position !== null ? (
        <span className="q-pos">
          <span aria-hidden="true">
            {noun} <b>{position}</b>/{total}
          </span>
          <span className="sr-only">
            第 {position} 份{noun}，共 {total} 份
          </span>
        </span>
      ) : (
        <span className="q-pos">
          还有 <b>{total}</b> 份{noun}
        </span>
      )}
      {position !== null ? <QueueLink dir="prev" entry={prev} noun={noun} /> : null}
      <QueueLink dir="next" entry={next} noun={noun} />
    </nav>
  );
}

export interface NextUpProps {
  queue: ReviewQueue;
  others: OtherSpace[];
  space: { id: string; name: string };
  /** 主操作（打开下一份；没有时去别的空间或回到列表）的引用：提交成功后把焦点放过去。 */
  actionRef: RefObject<HTMLAnchorElement | null>;
  /** 刚处理完的这一份是汇报：「都批完了」改说「待处理的都处理完了」（队列空了时 queue.mixed 认不出来）。 */
  report?: boolean;
}

/**
 * 批完之后：下一份待批阅；这个空间批完了就说清楚，给回到列表的入口，别的空间还有待批阅时也给入口。
 * 队列里有汇报（或刚处理完的是汇报）时改叫「待处理」，只有方案时文字和以前一样。
 */
export function NextUp({ queue, others, space, actionRef, report = false }: NextUpProps) {
  const upNext = autoNext(queue);
  if (upNext) {
    const title = upNext.title || '（无标题）';
    return (
      <section className="banner next-up" aria-label={`下一份${queueWord(queue)}`}>
        <span className="ico" aria-hidden="true">
          <StatusMark kind="needs" />
        </span>
        <div className="grow">
          <div className="nu-label">
            下一份{queueWord(queue)} · 还有 {queue.total} 份
          </div>
          <div className="nu-title">{title}</div>
        </div>
        <div className="acts">
          <Link ref={actionRef} className="btn sm primary" to={pageHref(upNext.id)} state={FROM_QUEUE} aria-label={`打开下一份：${title}`}>
            打开下一份
            <IconCaretRight />
          </Link>
        </div>
      </section>
    );
  }
  const first = others[0];
  // 只有方案时照旧说「待批阅都批完了」；有汇报时两类都说得通：「待处理的都处理完了」
  const mixed = report || queue.mixed === true;
  const doneLabel = mixed ? '待处理的都处理完了' : '待批阅都批完了';
  // 交了一部分的页面不算在「下一份」里（同一轮不再碰到），这里给直接去看它们的入口
  const partial = queue.partial ?? [];
  return (
    <section className="banner ok next-up" aria-label={doneLabel}>
      <span className="ico" aria-hidden="true">
        <IconCheck />
      </span>
      <div className="grow">
        <b>
          {partial.length > 0
            ? mixed
              ? `「${space.name}」里待处理的都看过一遍了。`
              : `「${space.name}」里的待批阅都批过一遍了。`
            : mixed
              ? `「${space.name}」里待处理的都处理完了。`
              : `「${space.name}」里的待批阅都批完了。`}
        </b>
        {partial.length > 0 ? (
          <div className="sub nu-partial">
            还有 {partial.length} 份交了一部分：
            {partial.slice(0, 5).map((p, i) => (
              <span key={p.id}>
                {i > 0 ? '、' : null}
                <Link to={pageHref(p.id)} state={FROM_QUEUE} aria-label={`打开交了一部分的「${p.title || '（无标题）'}」，还剩 ${p.left} 题`}>
                  {p.title || '（无标题）'}
                </Link>
                （还剩 {p.left} 题）
              </span>
            ))}
            {partial.length > 5 ? ` 等 ${partial.length} 份` : null}
          </div>
        ) : null}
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
            <Link ref={actionRef} className="btn sm primary" to={spaceHref(first.id, { kind: 'all' }, 'pending')} aria-label={`去「${first.name}」的${pendingWord(mixed ? 'mixed' : 'plan')}`}>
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
 * want：0 表示不用挪；每次开始等（提交、先交几题之后留在本页）换一个新的数，上一次等的时候的记录不带过来。
 * 等的时候用户自己挪过焦点、队列回来时焦点还在页面里那个元素上，就不再挪。
 */
export function useFocusWhenFresh(
  want: number,
  fresh: boolean,
  ref: RefObject<HTMLElement | null>,
  fallback: RefObject<HTMLElement | null>,
  done: () => void,
): void {
  const doneRef = useRef(done);
  doneRef.current = done;
  // 按题提交后留在本页时，等队列的这会儿可能点开了总评、在剩下的题里打字：队列回来后再抢走焦点，
  // 总评框失焦就收起、手机上键盘也收掉。确认框关掉时把焦点还回去发生在开始等之前，不算
  const movedRef = useRef(false);
  useEffect(() => {
    if (!want) return;
    movedRef.current = false;
    const onFocusIn = () => {
      movedRef.current = true;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [want]);
  useEffect(() => {
    if (!want || !fresh) return;
    const active = document.activeElement;
    // 挪过去的那个元素已经不在了（例如面板关掉），焦点落回了 body：照样挪
    const userFocused = movedRef.current && active instanceof HTMLElement && active !== document.body && active.isConnected;
    if (!userFocused) (ref.current ?? fallback.current)?.focus({ preventScroll: true });
    doneRef.current();
  }, [want, fresh, ref, fallback]);
}

/** 进入下一份之后，「上一份已提交」的提示停留多久（悬停、聚焦在提示里、页面在后台时不计时）。 */
export const ADVANCE_NOTICE_MS = 10_000;
/** 收起动画的时长，和 review.css 里 .advanced 的过渡一致。 */
const LEAVE_MS = 280;

/** 移除 remove 掉的元素后，让它后面的内容留在屏幕上原来的位置（元素被顶栏挡住或在屏幕上方时用，正在看的内容不跳）。 */
function keepingScroll(el: HTMLElement, remove: () => void): void {
  let anchor = el.nextElementSibling;
  while (anchor && anchor.getClientRects().length === 0) anchor = anchor.nextElementSibling;
  const before = anchor?.getBoundingClientRect().top;
  remove();
  if (!anchor?.isConnected || before === undefined) return;
  const delta = anchor.getBoundingClientRect().top - before;
  if (delta !== 0) window.scrollBy(0, delta);
}

export interface AdvanceNoticeProps {
  from: SubmittedPage;
  /** 提示文字的 id：新页面的标题用 aria-describedby 指向它，焦点落到标题上时读屏接着读「已提交…」。 */
  msgId: string;
  onDismiss: () => void;
}

/**
 * 提交后自动进入下一份时，新页面页头下面的一条提示：上一份的标题和结论，「返回查看」回到上一份（提交后的状态和操作都还在）。
 * 上一份是汇报时写「已阅「标题」」，有批注、总评时接「，提交了 N 条批注」。
 * 在正文流里，不浮在内容上；到时间自己收起，已经滚出屏幕时直接移除并补回滚动位置。标题按纯文本显示。
 */
export function AdvanceNotice({ from, msgId, onDismiss }: AdvanceNoticeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let leaveTimer: number | undefined;
    const leave = () => {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      // 有一部分被顶栏挡住（往下滚过了）：正在看的是它下面的内容，直接移除并补回滚动位置，不播收起动画
      const topbar = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0;
      if (el.getBoundingClientRect().top < topbar - 0.5) {
        keepingScroll(el, () => flushSync(() => onDismissRef.current()));
      } else if (reduce) {
        onDismissRef.current();
      } else {
        setLeaving(true);
        leaveTimer = window.setTimeout(() => onDismissRef.current(), LEAVE_MS);
      }
    };
    const timer = pausableTimer(ADVANCE_NOTICE_MS, leave);
    const onEnter = (e: PointerEvent) => e.pointerType === 'mouse' && timer.pause('hover');
    const onLeave = () => timer.resume('hover');
    const onFocusIn = () => timer.pause('focus');
    const onFocusOut = (e: FocusEvent) => {
      if (!(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) timer.resume('focus');
    };
    const onVisibility = () => (document.hidden ? timer.pause('hidden') : timer.resume('hidden'));
    onVisibility();
    el.addEventListener('pointerenter', onEnter);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('focusin', onFocusIn);
    el.addEventListener('focusout', onFocusOut);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      timer.cancel();
      window.clearTimeout(leaveTimer);
      el.removeEventListener('pointerenter', onEnter);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('focusin', onFocusIn);
      el.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  const title = from.title || '（无标题）';
  const report = from.type === 'report';
  return (
    <div ref={ref} className={`advanced${leaving ? ' leaving' : ''}`}>
      <div className="adv-inner">
        <section className={`banner ${report ? 'ack' : 'ok'} adv`} aria-label={from.handed ? '上一份交了一部分' : report ? '上一份已阅' : '上一份已提交'}>
          <span className="ico" aria-hidden="true">
            <IconCheck />
          </span>
          {from.handed ? (
            <div className="grow" id={msgId}>
              已交「<b className="adv-title">{title}</b>」里的 {from.handed.count} 题，还剩 {from.handed.left} 题
              <span className="sr-only">。现在打开的是下一份待批阅。</span>
            </div>
          ) : report ? (
            <div className="grow" id={msgId}>
              <VerdictChip verdict={from.verdict} type="report" />「<b className="adv-title">{title}</b>」
              {from.feedback ? ackSuffix(from.feedback) : null}
              <span className="sr-only">。现在打开的是下一份待处理的页面。</span>
            </div>
          ) : (
            <div className="grow" id={msgId}>
              已提交「<b className="adv-title">{title}</b>」，结论 <VerdictChip verdict={from.verdict} />
              <span className="sr-only">。现在打开的是下一份待批阅。</span>
            </div>
          )}
          <div className="acts">
            <Link className="btn sm" to={pageHref(from.id)} state={FROM_QUEUE} aria-label={`返回查看上一份：${title}`}>
              返回查看
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
