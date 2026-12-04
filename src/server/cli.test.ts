import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from './db/db';
import { MIGRATIONS } from './db/schema';
import { main, runBackup, snapshotName, SNAPSHOT_RE } from './cli';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-cli-test-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function addUser(db: Db, username: string): void {
  const now = '2026-12-04T02:00:00.000Z';
  db.run(
    `INSERT INTO users (id, username, username_lower, email, password_hash, is_admin, disabled_at, created_at, password_changed_at)
     VALUES (?, ?, ?, NULL, 'not-a-real-hash', 0, NULL, ?, ?)`,
    `us_${username}`,
    username,
    username.toLowerCase(),
    now,
    now,
  );
}

/** 建一个带数据的真实文件库，返回路径；库保持关闭。 */
function seedDb(file: string, users: string[] = ['alice']): string {
  const db = openDb(file);
  for (const u of users) addUser(db, u);
  db.close();
  return file;
}

function readUsernames(file: string): string[] {
  const snap = new DatabaseSync(file, { readOnly: true });
  try {
    return (snap.prepare('SELECT username FROM users ORDER BY username').all() as Array<{ username: string }>).map(
      (r) => r.username,
    );
  } finally {
    snap.close();
  }
}

describe('snapshotName', () => {
  it('UTC 时间戳，精确到秒', () => {
    expect(snapshotName(new Date('2026-12-04T03:05:09.123Z'))).toBe('agent-briefing-20261204T030509Z.db');
    expect(SNAPSHOT_RE.test(snapshotName(new Date()))).toBe(true);
  });
});

describe('runBackup', () => {
  it('快照可读、通过 quick_check，源库开着且有未检查点的 WAL 时也包含最新数据', () => {
    const dbPath = path.join(tmp, 'agent-briefing.db');
    const live = openDb(dbPath);
    addUser(live, 'alice');
    addUser(live, 'bob');
    expect(fs.existsSync(`${dbPath}-wal`)).toBe(true);

    const dir = path.join(tmp, 'backups');
    const result = runBackup({ dbPath, dir, keep: 7, now: new Date('2026-12-04T03:00:00Z') });
    live.close();

    expect(result.file).toBe(path.join(dir, 'agent-briefing-20261204T030000Z.db'));
    expect(result.bytes).toBeGreaterThan(0);
    expect(result.kept).toEqual(['agent-briefing-20261204T030000Z.db']);
    expect(result.removed).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual(['agent-briefing-20261204T030000Z.db']);
    expect(fs.statSync(result.file).mode & 0o777).toBe(0o600);

    expect(readUsernames(result.file)).toEqual(['alice', 'bob']);
    const snap = new DatabaseSync(result.file, { readOnly: true });
    try {
      expect(snap.prepare('PRAGMA quick_check').get()).toEqual({ quick_check: 'ok' });
      expect(snap.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
    } finally {
      snap.close();
    }
  });

  it('只保留最新 N 份', () => {
    const dbPath = seedDb(path.join(tmp, 'agent-briefing.db'));
    const dir = path.join(tmp, 'backups');
    fs.mkdirSync(dir);
    // 之前留下的旧快照（内容无所谓，只看文件名）
    fs.writeFileSync(path.join(dir, 'agent-briefing-20261101T030000Z.db'), 'old');
    fs.writeFileSync(path.join(dir, 'agent-briefing-20261102T030000Z.db'), 'old');

    const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
    let last = runBackup({ dbPath, dir, keep: 3, now: new Date(`${days[0]}T03:00:00Z`) });
    for (const day of days.slice(1)) last = runBackup({ dbPath, dir, keep: 3, now: new Date(`${day}T03:00:00Z`) });

    const expected = [
      'agent-briefing-20261204T030000Z.db',
      'agent-briefing-20261203T030000Z.db',
      'agent-briefing-20261202T030000Z.db',
    ];
    expect(last.kept).toEqual(expected);
    expect(last.removed).toEqual(['agent-briefing-20261201T030000Z.db']);
    expect(fs.readdirSync(dir).sort()).toEqual([...expected].sort());
    for (const name of expected) expect(readUsernames(path.join(dir, name))).toEqual(['alice']);
  });

  it('不删除不符合命名规则的文件和目录', () => {
    const dbPath = seedDb(path.join(tmp, 'agent-briefing.db'));
    const dir = path.join(tmp, 'backups');
    fs.mkdirSync(dir);
    const unrelated = [
      'notes.txt',
      'agent-briefing.db',
      'agent-briefing-latest.db',
      'agent-briefing-20261101T030000Z.db.bak',
      'agent-briefing-20261101T030000Z.db.partial',
      'agent-briefing-2026-11-01.db',
      'other-20261101T030000Z.db',
      'backup.log',
    ];
    for (const name of unrelated) fs.writeFileSync(path.join(dir, name), 'keep me');
    // 名字符合规则但是目录，也不能删
    fs.mkdirSync(path.join(dir, 'agent-briefing-20261001T030000Z.db'));

    runBackup({ dbPath, dir, keep: 1, now: new Date('2026-12-03T03:00:00Z') });
    const result = runBackup({ dbPath, dir, keep: 1, now: new Date('2026-12-04T03:00:00Z') });

    expect(result.kept).toEqual(['agent-briefing-20261204T030000Z.db']);
    expect(result.removed).toEqual(['agent-briefing-20261203T030000Z.db']);
    for (const name of unrelated) expect(fs.readFileSync(path.join(dir, name), 'utf8')).toBe('keep me');
    expect(fs.statSync(path.join(dir, 'agent-briefing-20261001T030000Z.db')).isDirectory()).toBe(true);
  });

  it('清理超过一小时的 .partial 残留，只认命名规则', () => {
    const dbPath = seedDb(path.join(tmp, 'agent-briefing.db'));
    const dir = path.join(tmp, 'backups');
    fs.mkdirSync(dir);
    const now = new Date('2026-12-04T03:00:00Z');
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    const files: Array<[string, number]> = [
      ['agent-briefing-20261203T030000Z.db.partial', 120], // 中断残留，应删除
      ['agent-briefing-20261204T025500Z.db.partial', 5], // 不到一小时，可能还在写，保留
      ['other-20261203T030000Z.db.partial', 120],
      ['agent-briefing-20261203T030000Z.db.partial.bak', 120],
      ['agent-briefing.db.partial', 120],
    ];
    for (const [name, minutes] of files) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, 'partial');
      fs.utimesSync(file, ago(minutes), ago(minutes));
    }
    const oldDir = path.join(dir, 'agent-briefing-20261202T030000Z.db.partial');
    fs.mkdirSync(oldDir);
    fs.utimesSync(oldDir, ago(600), ago(600));

    const result = runBackup({ dbPath, dir, keep: 7, now });
    expect(result.stalePartials).toEqual(['agent-briefing-20261203T030000Z.db.partial']);
    expect(fs.existsSync(path.join(dir, 'agent-briefing-20261203T030000Z.db.partial'))).toBe(false);
    for (const [name] of files.slice(1)) expect(fs.existsSync(path.join(dir, name))).toBe(true);
    expect(fs.statSync(oldDir).isDirectory()).toBe(true);
    expect(SNAPSHOT_RE.test(path.basename(result.file))).toBe(true);
  });

  it('同一秒的快照已存在、库文件不存在、保留份数不合法时报错', () => {
    const dbPath = seedDb(path.join(tmp, 'agent-briefing.db'));
    const dir = path.join(tmp, 'backups');
    const now = new Date('2026-12-04T03:00:00Z');
    runBackup({ dbPath, dir, keep: 7, now });
    expect(() => runBackup({ dbPath, dir, keep: 7, now })).toThrow(/已存在/);

    const missing = path.join(tmp, 'missing', 'agent-briefing.db');
    expect(() => runBackup({ dbPath: missing, dir, keep: 7 })).toThrow(/不存在/);
    expect(fs.existsSync(missing)).toBe(false);

    expect(() => runBackup({ dbPath, dir, keep: 0 })).toThrow(/保留份数/);
    expect(fs.readdirSync(dir)).toEqual(['agent-briefing-20261204T030000Z.db']);
  });
});

describe('main', () => {
  function capture() {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, log: (s: string) => out.push(s), error: (s: string) => err.push(s) };
  }

  it('backup 默认写到 $DATA_DIR/backups', () => {
    const dataDir = path.join(tmp, 'data');
    seedDb(path.join(dataDir, 'agent-briefing.db'));
    const io = capture();
    expect(main(['backup'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(0);
    const files = fs.readdirSync(path.join(dataDir, 'backups'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(SNAPSHOT_RE);
    expect(io.out.join('\n')).toContain('quick_check 通过');
    expect(io.err).toEqual([]);
  });

  it('--dir 和 --keep', () => {
    const dataDir = path.join(tmp, 'data');
    seedDb(path.join(dataDir, 'agent-briefing.db'));
    const dir = path.join(tmp, 'elsewhere');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'agent-briefing-20261101T030000Z.db'), 'old');
    const io = capture();
    expect(main(['backup', '--dir', dir, '--keep', '1'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(0);
    const files = fs.readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).not.toBe('agent-briefing-20261101T030000Z.db');
    expect(io.out.join('\n')).toContain('本次删除 1 份');
  });

  it('用法错误返回 2，库不存在返回 1 且不建空库', () => {
    const dataDir = path.join(tmp, 'empty');
    const env = { DATA_DIR: dataDir };
    const io = capture();
    expect(main([], env, io.log, io.error)).toBe(2);
    expect(main(['restore'], env, io.log, io.error)).toBe(2);
    expect(main(['backup', '--keep', '0'], env, io.log, io.error)).toBe(2);
    expect(main(['backup', '--keep', '3x'], env, io.log, io.error)).toBe(2);
    expect(main(['backup', '--bogus'], env, io.log, io.error)).toBe(2);
    expect(main(['backup', 'extra'], env, io.log, io.error)).toBe(2);
    expect(main(['--help'], env, io.log, io.error)).toBe(0);
    expect(main(['backup'], env, io.log, io.error)).toBe(1);
    expect(io.err.at(-1)).toContain('数据库文件不存在');
    expect(fs.existsSync(path.join(dataDir, 'agent-briefing.db'))).toBe(false);
  });
});
