import { describe, expect, it } from 'vitest';
import { MERGE_MS, watchForeground, type ForegroundEnv, type ForegroundReason } from './foreground';

/** 假的 document、window、时钟和联网通知：可见状态、时间都由测试控制。 */
function setup() {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const win = new EventTarget();
  const reconnect = new Set<() => void>();
  const clock = { t: 100_000 };
  const env: ForegroundEnv = {
    doc,
    win,
    now: () => clock.t,
    onReconnect: (l) => {
      reconnect.add(l);
      return () => reconnect.delete(l);
    },
  };
  const calls: ForegroundReason[] = [];
  const stop = watchForeground(env, (r) => calls.push(r));
  const go = (state: DocumentVisibilityState) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  const pageshow = (persisted: boolean) => win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
  const online = () => {
    for (const l of [...reconnect]) l();
  };
  return { calls, stop, go, pageshow, online, clock, reconnect };
}

describe('回到前台、恢复联网时刷新', () => {
  it('从后台回到前台时取一次；切到后台那一下不取', () => {
    const s = setup();
    s.go('hidden');
    expect(s.calls).toEqual([]);
    s.go('visible');
    expect(s.calls).toEqual(['visible']);
  });

  it('在后台只待了一会儿也取（切到聊天里让 Agent 改一下，几秒后回来正该看到新版本）', () => {
    const s = setup();
    s.go('hidden');
    s.clock.t += 300;
    s.go('visible');
    expect(s.calls).toEqual(['visible']);
  });

  it('从往返缓存恢复（pageshow persisted）时取；普通的 pageshow 不取', () => {
    const s = setup();
    s.pageshow(false);
    expect(s.calls).toEqual([]);
    s.pageshow(true);
    expect(s.calls).toEqual(['pageshow']);
  });

  it(`${MERGE_MS / 1000} 秒内回到前台的几个事件合并成一次，过了再触发会再取`, () => {
    const s = setup();
    // 从往返缓存恢复：pageshow 和 visibilitychange 前后脚到
    s.pageshow(true);
    s.go('visible');
    s.clock.t += MERGE_MS - 1;
    s.go('hidden');
    s.go('visible');
    expect(s.calls).toEqual(['pageshow']);
    s.clock.t += 1;
    s.go('hidden');
    s.go('visible');
    expect(s.calls).toEqual(['pageshow', 'visible']);
  });

  it('恢复联网时取，紧跟在回到前台后面也取（回到前台那一次多半因为没联网没取成）', () => {
    const s = setup();
    s.go('hidden');
    s.go('visible');
    s.clock.t += 200;
    s.online();
    expect(s.calls).toEqual(['visible', 'reconnect']);
    // 恢复联网之后紧接着的回到前台合并掉
    s.clock.t += 200;
    s.go('hidden');
    s.go('visible');
    expect(s.calls).toEqual(['visible', 'reconnect']);
  });

  it('还在后台时恢复联网不取，回到前台时取一次', () => {
    const s = setup();
    s.go('hidden');
    s.online();
    expect(s.calls).toEqual([]);
    s.go('visible');
    expect(s.calls).toEqual(['visible']);
  });

  it('没有这些事件时什么都不取（不轮询）；停止监听后不再取', () => {
    const s = setup();
    s.clock.t += 3_600_000;
    expect(s.calls).toEqual([]);
    s.stop();
    s.go('hidden');
    s.go('visible');
    s.pageshow(true);
    s.online();
    expect(s.calls).toEqual([]);
    expect(s.reconnect.size).toBe(0);
  });
});
