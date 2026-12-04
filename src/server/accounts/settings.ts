/** 站点设置（settings 表，值是 JSON）。没有记录时用默认值。leader 写的契约。 */
import type { AppDeps } from '../context';
import type { Db } from '../db/db';
import type { SettingRow } from '../auth/rows';

const INVITE_REQUESTS_OPEN = 'invite_requests_open';

function readSetting<T>(db: Db, key: string, fallback: T): T {
  const row = db.get<SettingRow>('SELECT * FROM settings WHERE key = ?', key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

function writeSetting(deps: AppDeps, key: string, value: unknown): void {
  deps.db.run(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key,
    JSON.stringify(value),
    deps.now().toISOString(),
  );
}

/** 申请邀请码的入口是否打开。默认打开。 */
export function inviteRequestsOpen(db: Db): boolean {
  return readSetting(db, INVITE_REQUESTS_OPEN, true) === true;
}

export function setInviteRequestsOpen(deps: AppDeps, open: boolean): void {
  writeSetting(deps, INVITE_REQUESTS_OPEN, open);
}
