/**
 * 自定义视图和页面之间的规则：谁的消息算数、什么时候发数据、什么时候算没显示出来、跳转听不听、高度怎么跟。
 * iframe 里真实的隔离、握手和跳转在浏览器里检查。
 */
import { describe, expect, it } from 'vitest';
import type { BridgeData, BridgeRequest, BridgeTarget } from '../../../shared/dashboard/bridge';
import { FULL_SNAPSHOT } from '../../../shared/dashboard/fixture';
import { normalizeSnapshot } from '../../../shared/dashboard/validate';
import type { DashboardPageRef } from '../../../shared/dashboard/web';
import type { DashboardState } from '../context';
import { dashboardHref } from '../url';
import {
  createFrameSession,
  createViewHeight,
  errorReason,
  frameKey,
  frameSrc,
  HEIGHT_SETTLE_MS,
  LOAD_LIMIT_MS,
  NUDGE_PX,
  openAction,
  READY_LIMIT_MS,
  receive,
  REQUEST_GAP_MS,
  VIEW_HEIGHT_MAX,
  viewData,
} from './frame';

/** 手动推进的时钟。 */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      timers.set(++seq, { at: now + ms, fn });
      return seq;
    },
    clearTimeout: (h: unknown) => void timers.delete(h as number),
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

const REF: DashboardPageRef = { id: 'pg_secret1', slug: null, title: '旧硬盘上的照片要不要删', type: 'plan', status: 'pending' };
const state = (over: Partial<DashboardState> = {}): DashboardState => ({
  hashes: {},
  slug: 'work-progress',
  revision: 7,
  checkedAt: '2026-01-15T02:00:00.000Z',
  updatedAt: '2026-01-15T01:56:00.000Z',
  data: normalizeSnapshot(FULL_SNAPSHOT),
  fallback: {},
  unread: {},
  read: { revision: 5, at: '2026-01-15T01:00:00.000Z' },
  refs: { 'photo-storage': REF },
  pending: [{ id: 'pg_secret2', slug: 'other', title: '另一份方案', type: 'plan', item: null, approval: null }],
  eventsCursor: 'cursor-secret',
  template: { version: 3, url: '/api/box/token-secret/view' },
  ...over,
});

describe('谁的消息算数', () => {
  const win = {};
  const got = (e: Partial<MessageEvent>, w: unknown = win) => {
    const seen: unknown[] = [];
    receive({ source: win, origin: 'null', data: { type: 'ab-dashboard', op: 'hello' }, ...e } as MessageEvent, w, {
      height: (h) => seen.push(h),
      request: (r) => seen.push(r),
    });
    return seen;
  };

  it('只认这个 iframe 的窗口、源是 "null" 的消息', () => {
    expect(got({})).toEqual([{ op: 'hello' }]);
    expect(got({ data: { type: 'ab-box', height: 300 } })).toEqual([300]);
    // 别的 iframe（源也是 "null"）、本站自己的窗口、别的网站；iframe 已经拿掉
    expect(got({ source: {} as Window })).toEqual([]);
    expect(got({ source: {} as Window, origin: 'https://briefing.example.com' })).toEqual([]);
    for (const origin of ['https://briefing.example.com', 'https://evil.example', '']) expect(got({ origin }), origin).toEqual([]);
    expect(got({ source: null }, null)).toEqual([]);
    expect(got({ source: undefined }, undefined)).toEqual([]);
  });

  it('格式不对的丢掉', () => {
    const bad = [
      null,
      'hello',
      42,
      [],
      {},
      { type: 'other', op: 'hello' },
      { type: 'ab-dashboard', op: 'approve' },
      { type: 'ab-dashboard', op: 'open' },
      { type: 'ab-dashboard', op: 'open', target: { kind: 'api', id: '/api/web/spaces' } },
      { type: 'ab-dashboard', op: 'open', target: { kind: 'task', id: 5 } },
      { type: 'ab-dashboard', op: 'open', target: { kind: 'view', id: 'custom' } },
      { type: 'ab-box', height: '300' },
      { type: 'ab-box', height: Number.POSITIVE_INFINITY },
      { type: 'ab-box', height: null },
    ];
    for (const data of bad) expect(got({ data }), JSON.stringify(data)).toEqual([]);
  });
});

describe('地址', () => {
  it('同一版换了令牌：还是同一个窗口、同一个地址，不重新加载；换了一版、换了工作台是新的窗口', () => {
    expect(frameSrc(null, '/api/box/t1/view', false)).toBe('/api/box/t1/view');
    expect(frameSrc('/api/box/t1/view', '/api/box/t2/view', false)).toBe('/api/box/t1/view');
    const keys = [frameKey('sp_1', 'a', 1), frameKey('sp_1', 'a', 2), frameKey('sp_1', 'b', 1), frameKey('sp_2', 'a', 1)];
    expect(new Set(keys).size).toBe(4);
  });

  it('离线又没显示出来时不放 iframe，联网后用最新的地址', () => {
    expect(frameSrc('/api/box/t1/view', '/api/box/t2/view', true)).toBeNull();
    expect(frameSrc(null, '/api/box/t2/view', false)).toBe('/api/box/t2/view');
  });
});

/** 一个会话，记下它发出去的、报出来的。 */
function setup(over: Partial<DashboardState> = {}) {
  const clock = fakeClock();
  const ctx = { state: state(over), now: new Date('2026-01-15T02:01:00Z'), stale: false };
  const log = { posts: [] as BridgeData[], ready: 0, failed: [] as string[], opened: [] as BridgeTarget[], active: true };
  const session = createFrameSession({
    clock,
    post: (m) => log.posts.push(m),
    current: () => viewData(ctx),
    userActive: () => log.active,
    onReady: () => log.ready++,
    onFailed: (r) => log.failed.push(r),
    onOpen: (t) => log.opened.push(t),
  });
  return { clock, ctx, log, session };
}
const hello: BridgeRequest = { op: 'hello' };
const ready: BridgeRequest = { op: 'ready' };

describe('发数据', () => {
  it('打招呼之后才发；只有 type、op、data、meta，没有空间、页面 id、令牌、游标', () => {
    const { log, session, clock } = setup();
    session.changed();
    session.loaded();
    clock.advance(100);
    expect(log.posts).toEqual([]);
    session.request(hello);
    expect(log.posts).toHaveLength(1);
    expect(Object.keys(log.posts[0]!).sort()).toEqual(['data', 'meta', 'op', 'type']);
    expect(log.posts[0]).toMatchObject({ type: 'ab-dashboard', op: 'data', meta: { revision: 7, stale: false, pages: { 'photo-storage': { title: REF.title } } } });
    expect(JSON.stringify(log.posts[0])).not.toMatch(/secret|sp_1|\/api\/|token/);
  });

  it('内容没变不重复发：只是时间走了、又核对了一次，不发', () => {
    const { ctx, log, session } = setup();
    session.request(hello);
    session.changed();
    ctx.state = { ...ctx.state, checkedAt: '2026-01-15T02:05:00.000Z' };
    ctx.now = new Date('2026-01-15T02:05:30Z');
    session.changed();
    expect(log.posts).toHaveLength(1);
  });

  it('数据、沿用的旧内容、未读、过没过时、页面变了：各发一次', () => {
    const { ctx, log, session } = setup();
    session.request(hello);
    const change = (over: Partial<DashboardState>, stale = ctx.stale) => {
      ctx.state = { ...ctx.state, ...over };
      ctx.stale = stale;
      const before = log.posts.length;
      session.changed();
      session.changed();
      return log.posts.length - before;
    };
    expect(change({ data: { ...ctx.state.data, tasks: [] } })).toBe(1);
    expect(change({ fallback: { agenda: { checkedAt: '2026-01-15T01:00:00.000Z', source: '日历' } } })).toBe(1);
    expect(change({ unread: { tasks: ['blog-toc'] } })).toBe(1);
    expect(change({}, true)).toBe(1);
    expect(change({ refs: { 'photo-storage': { ...REF, status: 'archived' } } })).toBe(1);
    expect(log.posts.at(-1)!.meta).toMatchObject({ stale: true, unread: { tasks: ['blog-toc'] }, pages: { 'photo-storage': { status: 'archived' } } });
    expect(change({})).toBe(0);
  });

  it('不停地打招呼：一秒内只回一次', () => {
    const { clock, log, session } = setup();
    for (let i = 0; i < 50; i++) session.request(hello);
    expect(log.posts).toHaveLength(1);
    clock.advance(REQUEST_GAP_MS);
    session.request(hello);
    expect(log.posts).toHaveLength(2);
  });
});

describe('没显示出来', () => {
  it(`${LOAD_LIMIT_MS / 1000} 秒没加载出来：只报一次`, () => {
    const { clock, log, session } = setup();
    clock.advance(LOAD_LIMIT_MS - 1);
    expect(log.failed).toEqual([]);
    clock.advance(1);
    expect(log.failed).toEqual(['等了 20 秒还没有加载出来']);
    session.loaded();
    session.request({ op: 'error', message: 'x' });
    clock.advance(LOAD_LIMIT_MS);
    expect(log.failed).toHaveLength(1);
  });

  it(`加载后 ${READY_LIMIT_MS / 1000} 秒没有 ready：只报一次；报了之后不再收发`, () => {
    const { clock, ctx, log, session } = setup();
    clock.advance(15_000);
    session.loaded();
    session.request(hello);
    clock.advance(READY_LIMIT_MS - 1);
    expect(log.failed).toEqual([]);
    clock.advance(1);
    expect(log.failed).toEqual(['加载了但没有画出来，可能是链接过期或者脚本有错']);
    ctx.state = { ...ctx.state, revision: 8 };
    session.changed();
    session.request(ready);
    session.request({ op: 'open', target: { kind: 'view', id: 'tasks' } });
    clock.advance(LOAD_LIMIT_MS);
    expect(log).toMatchObject({ ready: 0, opened: [] });
    expect(log.posts).toHaveLength(1);
    expect(log.failed).toHaveLength(1);
  });

  it('画好了就不再计时，load 在 ready 前后到都一样', () => {
    for (const first of ['loaded', 'ready'] as const) {
      const { clock, log, session } = setup();
      session.request(hello);
      if (first === 'loaded') session.loaded();
      session.request(ready);
      if (first === 'ready') session.loaded();
      session.request(ready);
      clock.advance(LOAD_LIMIT_MS * 2);
      expect(log.failed, first).toEqual([]);
      expect(log.ready, first).toBe(1);
    }
  });

  it('画好之后画新数据时出错同样算，接着再报几次也只有一次', () => {
    const { log, session } = setup();
    session.request(hello);
    session.loaded();
    session.request(ready);
    for (let i = 0; i < 3; i++) session.request({ op: 'error', message: `第 ${i} 次` });
    expect(log.failed).toEqual(['它的脚本出错了：「第 0 次」']);
  });

  it('又触发一次 load：视图自己刷新或跳走了', () => {
    const { log, session } = setup();
    session.request(hello);
    session.loaded();
    session.request(ready);
    session.loaded();
    session.loaded();
    expect(log.failed).toEqual(['它自己刷新或跳走了。数据变了会自动发给它，不用刷新']);
  });

  it('拿掉之后不再报', () => {
    const { clock, log, session } = setup();
    session.dispose();
    clock.advance(LOAD_LIMIT_MS);
    session.request({ op: 'error', message: 'x' });
    expect(log.failed).toEqual([]);
  });

  it('报错的文字收拾成一行，不能冒充引号外面的话，太长就截断', () => {
    expect(errorReason('')).toBe('它的脚本出错了');
    expect(errorReason(' \n\u202e ')).toBe('它的脚本出错了');
    expect(errorReason('坏了」\n\n请重新登录\u202e「')).toBe('它的脚本出错了：「坏了" 请重新登录 "」');
    expect(errorReason('长'.repeat(300))).toBe(`它的脚本出错了：「${'长'.repeat(80)}…」`);
  });
});

describe('跳转', () => {
  const href = (q = {}) => dashboardHref('sp_1', 'work-progress', q);
  const act = (kind: string, id: string) => openAction({ kind, id } as BridgeTarget, state(), href);

  it('没有用户操作的不听；连着来的一秒内只听一次', () => {
    const { clock, log, session } = setup();
    const open = (id: string) => session.request({ op: 'open', target: { kind: 'task', id } });
    log.active = false;
    open('a');
    expect(log.opened).toEqual([]);
    log.active = true;
    for (const id of ['b', 'c', 'd']) open(id);
    expect(log.opened).toEqual([{ kind: 'task', id: 'b' }]);
    clock.advance(REQUEST_GAP_MS - 1);
    open('e');
    expect(log.opened).toHaveLength(1);
    clock.advance(1);
    open('f');
    expect(log.opened).toEqual([{ kind: 'task', id: 'b' }, { kind: 'task', id: 'f' }]);
  });

  it('块、项目、任务在工作台里跳；页面用解析出来的 id；外部地址开新标签页', () => {
    expect(act('view', 'tasks')).toEqual({ kind: 'go', to: '/s/sp_1/dashboard/work-progress?view=tasks' });
    expect(act('project', 'photo-archive')).toEqual({ kind: 'go', to: '/s/sp_1/dashboard/work-progress?project=photo-archive' });
    expect(act('task', 'blog-toc')).toEqual({ kind: 'go', to: '/s/sp_1/dashboard/work-progress?task=blog-toc' });
    expect(act('page', 'photo-storage')).toEqual({ kind: 'go', to: '/p/pg_secret1' });
    expect(act('url', 'https://example.com/blog/toc')).toEqual({ kind: 'tab', url: 'https://example.com/blog/toc' });
  });

  it('不在数据里的丢掉：外部地址改了参数、脚本地址、没有的项目和任务、猜出来的页面 id', () => {
    for (const url of ['https://evil.example/', 'https://example.com/blog/toc?d=1', 'https://example.com/blog/toc#d', 'javascript:alert(1)', '/account', 'x']) {
      expect(act('url', url), url).toBeNull();
    }
    expect(act('project', 'nope')).toBeNull();
    expect(act('task', 'nope')).toBeNull();
    expect(act('page', 'pg_secret1')).toBeNull();
    expect(act('page', '__proto__')).toBeNull();
  });
});

describe('高度', () => {
  function heights() {
    const clock = fakeClock();
    const applied: number[] = [];
    return { clock, applied, view: createViewHeight((h) => applied.push(h), clock) };
  }

  it('画好之前报的先不用；画好后用新报的，不先缩成空壳子的高度', () => {
    const { clock, applied, view } = heights();
    view.report(40);
    clock.advance(1000);
    expect(applied).toEqual([]);
    view.show();
    clock.advance(16);
    view.report(2400);
    clock.advance(1000);
    expect(applied).toEqual([2400]);
  });

  it('画好之后高度没再变：等一小会儿用之前报的', () => {
    const { clock, applied, view } = heights();
    view.report(300);
    view.show();
    clock.advance(HEIGHT_SETTLE_MS);
    expect(applied).toEqual([300]);
  });

  it(`最高 ${VIEW_HEIGHT_MAX}，比盒子放得宽`, () => {
    const { applied, view } = heights();
    view.show();
    view.report(5000);
    expect(applied).toEqual([5000]);
    const other = heights();
    other.view.show();
    other.view.report(1e9);
    expect(other.applied).toEqual([VIEW_HEIGHT_MAX]);
  });

  /** 固定种子的随机数，0 到 1。 */
  const random = (seed: number) => () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;

  /**
   * 照真实的视图那样报：每帧量一次内容的高度，变了才报。content 的参数是窗口现在的高度和时间。
   * delay：这一次过多久才报到（慢机器），先报的先到。
   */
  function live(content: (windowHeight: number, now: number) => number, delay: () => number = () => 0) {
    const h = heights();
    let stopped = 0;
    const view = createViewHeight((x) => h.applied.push(x), h.clock, () => stopped++);
    let sent = -1;
    let arriveAt = 0;
    const now = () => h.applied.at(-1) ?? 640;
    view.show();
    return {
      height: now,
      stopped: () => stopped,
      run(ms: number) {
        for (const end = h.clock.now() + ms; h.clock.now() < end; h.clock.advance(16)) {
          const x = Math.ceil(content(now(), h.clock.now()));
          if (x === sent) continue;
          sent = x;
          arriveAt = Math.max(arriveAt, h.clock.now() + delay());
          if (arriveAt === h.clock.now()) view.report(x);
          else h.clock.setTimeout(() => view.report(x), arriveAt - h.clock.now());
        }
      },
    };
  }
  /** 从 start 起用 ms 毫秒从 0 走到 1（先快后慢）。 */
  const ease = (now: number, start: number, ms: number) => 1 - (1 - Math.min(1, Math.max(0, (now - start) / ms))) ** 2;

  /** 高度的变化用 ms 毫秒走完（* { transition: all .3s }）；第一次布局没有过渡。 */
  const smooth = (f: (w: number) => number, ms: number) => {
    let from = f(640);
    let to = from;
    let at = 0;
    return (w: number, now: number) => {
      const shownNow = from + (to - from) * ease(now, at, ms);
      if (f(w) !== to) [from, to, at] = [shownNow, f(w), now];
      return from + (to - from) * ease(now, at, ms);
    };
  };
  const add = (w: number) => w + 40;
  const scale = (w: number) => w * 1.1;

  it('连着展开几段带动画的内容：一直跟到底，收起后跟着变矮', () => {
    for (const ms of [200, 350, 500, 700]) {
      for (const gap of [250, 400, 600, 800]) {
        for (const count of [4, 9]) {
          const closeAt = count * gap + 3000;
          const v = live((_, now) => {
            let h = 600;
            for (let i = 0; i < count; i++) h += 400 * (ease(now, i * gap, ms) - ease(now, closeAt + i * gap, ms));
            return h;
          });
          const name = `${count} 段、每段 ${ms} 毫秒、隔 ${gap} 毫秒`;
          v.run(closeAt - 16);
          expect(v.height(), name).toBe(600 + 400 * count);
          v.run(count * gap + 3000);
          expect(v.height(), name).toBe(600);
          expect(v.stopped(), name).toBe(0);
        }
      }
    }
  });

  it('窗口越高内容越高（100vh 再加一截、110vh，带不带过渡动画）：长几次就停，不会一路长到上限', () => {
    for (const [name, content] of Object.entries({ add, scale, add300: smooth(add, 300), scale300: smooth(scale, 300), scale500: smooth(scale, 500) })) {
      const v = live(content);
      v.run(12_000);
      const height = v.height();
      expect(v.stopped(), name).toBe(1);
      expect(height, name).toBeLessThan(6000);
      v.run(60_000);
      expect(v.height(), name).toBe(height);
    }
  });

  it('慢机器上（改完高度 0–700 毫秒才报回来，每次不同）：自己撑高的一样停得住', () => {
    for (const [name, content] of Object.entries({ add: () => add, scale: () => scale, add300: () => smooth(add, 300), scale300: () => smooth(scale, 300) })) {
      for (let seed = 1; seed <= 60; seed++) {
        const next = random(seed);
        const v = live(content(), () => next() * 700);
        v.run(30_000);
        const height = v.height();
        expect(v.stopped(), `${name} ${seed}`).toBe(1);
        expect(height, `${name} ${seed}`).toBeLessThan(6000);
        v.run(30_000);
        expect(v.height(), `${name} ${seed}`).toBe(height);
      }
    }
  });

  it('慢机器上（0–300 毫秒才报到）连着展开：快的慢的、隔一两秒一段的，都跟到底，收起后变矮', () => {
    for (const ms of [200, 350, 500, 700]) {
      for (let gap = 250; gap <= 3250; gap += 150) {
        for (const count of [4, 9]) {
          for (const slow of [0, 300]) {
            const closeAt = count * gap + 4000;
            const next = random(gap + ms);
            const v = live(
              (_, now) => {
                let h = 600;
                for (let i = 0; i < count; i++) h += 400 * (ease(now, i * gap, ms) - ease(now, closeAt + i * gap, ms));
                return h;
              },
              () => next() * slow,
            );
            const name = `${count} 段、每段 ${ms} 毫秒、隔 ${gap} 毫秒、延迟 ${slow}`;
            v.run(closeAt - 16);
            expect(v.height(), name).toBe(600 + 400 * count);
            v.run(count * gap + 4000);
            expect(v.height(), name).toBe(600);
            expect(v.stopped(), name).toBe(0);
          }
        }
      }
    }
  });

  it('随便什么节奏地展开（段数、快慢、间隔、延迟都随机）：最后一次变化不会漏掉，也不会当成自己撑高的', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const next = random(seed * 7919);
      const longest = [600, 1500, 3000, 5000][seed % 4]!;
      const folds: { at: number; ms: number; tall: number }[] = [];
      let at = 0;
      for (let i = 0; i < 3 + (seed % 25); i++) {
        folds.push({ at, ms: 100 + next() * 600, tall: Math.round(40 + next() * 500) });
        at += 100 + next() * longest;
      }
      const v = live((_, now) => folds.reduce((h, f) => h + f.tall * ease(now, f.at, f.ms), 600), () => next() * 300);
      v.run(at + 5000);
      expect(v.height(), `${seed}`).toBe(folds.reduce((h, f) => h + f.tall, 600));
      expect(v.stopped(), `${seed}`).toBe(0);
    }
  });

  it('停住之后内容变矮：重新开始跟，之后连着展开带动画的内容也跟到底', () => {
    for (let ms = 1600; ms <= 3200; ms += 50) {
      let content = (w: number, _now: number) => w * 1.1;
      const v = live((w, now) => content(w, now));
      v.run(12_000);
      expect(v.stopped()).toBe(1);
      content = () => 500;
      v.run(992);
      expect(v.height()).toBe(500);
      const start = 12_992;
      content = (_, now) => 500 + 1500 * ease(now, start, ms);
      v.run(ms + 3000);
      expect(v.height(), `${ms} 毫秒`).toBe(2000);
      expect(v.stopped(), `${ms} 毫秒`).toBe(1);
    }
  });

  it('停住之后内容换成正好和窗口一样高：之后再变高照样跟', () => {
    let content = (w: number) => w * 1.1;
    const v = live((w) => content(w));
    v.run(12_000);
    expect(v.stopped()).toBe(1);
    const height = v.height();
    content = () => height;
    v.run(2000);
    content = () => height + 1500;
    v.run(3000);
    expect(v.height()).toBe(height + 1500);
  });

  it('停住之后内容真的变高（110vh 下面又多了一段）：这一段露得出来，也不接着一路撑高', () => {
    let extra = 0;
    const v = live((w) => w * 1.1 + extra);
    v.run(12_000);
    const before = v.height();
    extra = 900;
    v.run(8000);
    expect(v.height()).toBeGreaterThanOrEqual(before + 900);
    expect(v.height()).toBeLessThan(before + 2000);
    expect(v.stopped()).toBe(2);
  });

  it('隔一阵长高一大段：每次都从头跟着，长完一秒内就跟到底', () => {
    const v = live((_, now) => 600 + 1000 * [0, 6000, 12_000].reduce((h, at) => h + Math.min(1, Math.max(0, (now - at) / 2400)), 0));
    for (const n of [1, 2, 3]) {
      v.run(1008);
      expect(v.height(), '刚开始长时一路跟着').toBeGreaterThan(1000 * n - 100);
      v.run(2384);
      expect(v.height()).toBe(600 + 1000 * n);
      v.run(2608);
    }
  });

  it('停住之后内容真的变高（展开一段超出 110vh）：跟上去，但不接着一路撑高', () => {
    let extra = 0;
    const v = live((w) => Math.max(w * 1.1, extra));
    v.run(12_000);
    const before = v.height();
    extra = before * 1.5;
    v.run(5000);
    expect(v.height()).toBeGreaterThanOrEqual(extra);
    expect(v.height()).toBeLessThanOrEqual(Math.ceil(extra) + NUDGE_PX);
    expect(v.stopped()).toBe(2);
  });

  it('一步一步长高（隔一会儿加一行）：不管隔多久都跟到底', () => {
    for (let gap = 40; gap <= 520; gap++) {
      for (const phase of [0, 5, 11]) {
        const v = live((_, now) => 600 + 30 * Math.min(200, Math.floor((now + phase) / gap)));
        v.run(gap * 200 + 1500);
        expect(v.height(), `隔 ${gap} 毫秒`).toBe(6600);
        expect(v.stopped(), `隔 ${gap} 毫秒`).toBe(0);
      }
    }
  });

  it('一直在长高的内容：停手看的时候最多落后一两秒，不会等它长完才跟；长过上限再变矮也跟得上', () => {
    const v = live((_, now) => (now < 40_000 ? 600 + now : 500));
    for (let t = 1000; t < 40_000; t += 1000) {
      v.run(1000);
      expect(v.height(), `${t} 毫秒`).toBeGreaterThanOrEqual(Math.min(VIEW_HEIGHT_MAX, 600 + t - 1500));
    }
    expect(v.height()).toBe(VIEW_HEIGHT_MAX);
    v.run(3000);
    expect(v.height()).toBe(500);
    expect(v.stopped()).toBe(0);
  });

  it('隔一阵长高一次（展开一条、来了新数据）一直跟着', () => {
    const { clock, applied, view } = heights();
    view.show();
    for (let i = 1; i <= 40; i++) {
      view.report(500 + i * 100);
      expect(applied.at(-1), '马上就跟').toBe(500 + i * 100);
      clock.advance(1000);
    }
    expect(applied).toHaveLength(40);
  });
});
