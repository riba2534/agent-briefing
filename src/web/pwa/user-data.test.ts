import { describe, expect, it } from 'vitest';
import { clearLocalUserData, countUnsyncedDrafts } from './user-data';

function fakeStorage(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    removeItem: (k: string) => void m.delete(k),
    keys: () => [...m.keys()].sort(),
  };
}

describe('本机用户数据', () => {
  it('数出还没同步的草稿', () => {
    const s = fakeStorage({
      'agent-briefing:draft:pg_1:v1': JSON.stringify({ synced: false }),
      'agent-briefing:draft:pg_2:v1': JSON.stringify({ synced: true }),
      'agent-briefing:draft:pg_3:v2': '不是 JSON',
      'agent-briefing-device:install-hint': '1',
      other: JSON.stringify({ synced: false }),
    });
    expect(countUnsyncedDrafts([s])).toBe(1);
  });

  it('退出登录时只删属于用户的键，设备偏好和别的键保留', () => {
    const s = fakeStorage({
      'agent-briefing:draft:pg_1:v1': '{}',
      'agent-briefing:draft:pg_2:v3': '{}',
      'agent-briefing-device:install-hint': '1',
      other: 'x',
    });
    clearLocalUserData([s]);
    expect(s.keys()).toEqual(['agent-briefing-device:install-hint', 'other']);
  });
});
