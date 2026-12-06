import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from './db/db';
import { MIGRATIONS } from './db/schema';
import { hashPassword, verifyPassword } from './auth/password';
import { insertUserRow } from './auth/users';
import { TEMP_PASSWORD_RE } from './accounts/reset-password';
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

  it('backup 默认写到 $DATA_DIR/backups', async () => {
    const dataDir = path.join(tmp, 'data');
    seedDb(path.join(dataDir, 'agent-briefing.db'));
    const io = capture();
    expect(await main(['backup'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(0);
    const files = fs.readdirSync(path.join(dataDir, 'backups'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(SNAPSHOT_RE);
    expect(io.out.join('\n')).toContain('quick_check 通过');
    expect(io.err).toEqual([]);
  });

  it('--dir 和 --keep', async () => {
    const dataDir = path.join(tmp, 'data');
    seedDb(path.join(dataDir, 'agent-briefing.db'));
    const dir = path.join(tmp, 'elsewhere');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'agent-briefing-20261101T030000Z.db'), 'old');
    const io = capture();
    expect(await main(['backup', '--dir', dir, '--keep', '1'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(0);
    const files = fs.readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).not.toBe('agent-briefing-20261101T030000Z.db');
    expect(io.out.join('\n')).toContain('本次删除 1 份');
  });

  it('用法错误返回 2，库不存在返回 1 且不建空库', async () => {
    const dataDir = path.join(tmp, 'empty');
    const env = { DATA_DIR: dataDir };
    const io = capture();
    expect(await main([], env, io.log, io.error)).toBe(2);
    expect(await main(['restore'], env, io.log, io.error)).toBe(2);
    expect(await main(['backup', '--keep', '0'], env, io.log, io.error)).toBe(2);
    expect(await main(['backup', '--keep', '3x'], env, io.log, io.error)).toBe(2);
    expect(await main(['backup', '--bogus'], env, io.log, io.error)).toBe(2);
    expect(await main(['backup', 'extra'], env, io.log, io.error)).toBe(2);
    expect(await main(['--help'], env, io.log, io.error)).toBe(0);
    expect(await main(['backup'], env, io.log, io.error)).toBe(1);
    expect(io.err.at(-1)).toContain('数据库文件不存在');
    expect(fs.existsSync(path.join(dataDir, 'agent-briefing.db'))).toBe(false);
  });

  describe('reset-password', () => {
    const OLD_PASSWORD = 'correct horse battery';
    const SEEDED_AT = '2026-12-04T02:00:00.000Z';

    interface Account {
      username: string;
      isAdmin?: boolean;
      disabled?: boolean;
      sessions?: number;
    }

    /** 建一个文件库：用户都用真实的 argon2id 哈希（同一个旧密码），每人若干会话；库保持关闭，返回 DATA_DIR。 */
    async function seedAccounts(accounts: Account[]): Promise<string> {
      const dataDir = path.join(tmp, 'data');
      const db = openDb(path.join(dataDir, 'agent-briefing.db'));
      const hash = await hashPassword(OLD_PASSWORD);
      try {
        for (const a of accounts) {
          const id = `us_${a.username.toLowerCase()}`;
          insertUserRow(db, {
            id,
            username: a.username,
            username_lower: a.username.toLowerCase(),
            email: null,
            password_hash: hash,
            is_admin: a.isAdmin ? 1 : 0,
            disabled_at: a.disabled ? SEEDED_AT : null,
            created_at: SEEDED_AT,
            password_changed_at: SEEDED_AT,
            invite_id: null,
          });
          for (let i = 0; i < (a.sessions ?? 0); i++) {
            db.run(
              `INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at, last_seen_at, user_agent, ip)
               VALUES (?, ?, 'csrf', ?, '2027-01-03T02:00:00.000Z', ?, NULL, NULL)`,
              `${id}_session_${i}`,
              id,
              SEEDED_AT,
              SEEDED_AT,
            );
          }
        }
      } finally {
        db.close();
      }
      return dataDir;
    }

    function readAccount(dataDir: string, username: string) {
      const snap = new DatabaseSync(path.join(dataDir, 'agent-briefing.db'), { readOnly: true });
      try {
        const user = snap
          .prepare('SELECT id, password_hash, password_changed_at, disabled_at FROM users WHERE username = ?')
          .get(username) as { id: string; password_hash: string; password_changed_at: string; disabled_at: string | null };
        const { n } = snap.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(user.id) as { n: number };
        return { ...user, sessions: n };
      } finally {
        snap.close();
      }
    }

    /** 从标准输出里取临时密码。 */
    function tempPassword(out: string[]): string {
      const m = /临时密码（只显示这一次）：(\S+)/.exec(out.join('\n'));
      expect(m).not.toBeNull();
      return m![1]!;
    }

    it('成功：临时密码只在标准输出里，能通过校验；旧密码失效，这个用户的会话全部删除，别人不受影响', async () => {
      const dataDir = await seedAccounts([
        { username: 'Alice', sessions: 2 },
        { username: 'bob', sessions: 1 },
      ]);
      const io = capture();
      // 用户名大小写和库里不同也能找到
      expect(await main(['reset-password', 'aLiCe'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(0);
      expect(io.err).toEqual([]);

      const password = tempPassword(io.out);
      expect(password).toMatch(TEMP_PASSWORD_RE);
      const text = io.out.join('\n');
      expect(text).toContain('已重置 Alice（普通用户）的密码');
      expect(text).toContain('已让这个用户的 2 个登录会话失效');
      expect(text).toContain('「用户设置」');
      expect(text).not.toContain('已停用');
      expect(text.split(password)).toHaveLength(2); // 只出现一次

      const alice = readAccount(dataDir, 'Alice');
      expect(await verifyPassword(password, alice.password_hash)).toBe(true);
      expect(await verifyPassword(OLD_PASSWORD, alice.password_hash)).toBe(false);
      expect(alice.password_changed_at).not.toBe(SEEDED_AT);
      expect(alice.sessions).toBe(0);

      const bob = readAccount(dataDir, 'bob');
      expect(await verifyPassword(OLD_PASSWORD, bob.password_hash)).toBe(true);
      expect(bob.password_changed_at).toBe(SEEDED_AT);
      expect(bob.sessions).toBe(1);
    });

    it('管理员也能重置，输出里标明是管理员', async () => {
      const dataDir = await seedAccounts([{ username: 'root', isAdmin: true, sessions: 1 }]);
      const io = capture();
      expect(await main(['reset-password', 'ROOT'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(0);
      expect(io.err).toEqual([]);
      expect(io.out.join('\n')).toContain('已重置 root（管理员）的密码');
      const root = readAccount(dataDir, 'root');
      expect(await verifyPassword(tempPassword(io.out), root.password_hash)).toBe(true);
      expect(root.sessions).toBe(0);
    });

    it('已停用的用户照样重置，提醒仍不能登录，不改停用状态', async () => {
      const dataDir = await seedAccounts([{ username: 'carol', disabled: true }]);
      const io = capture();
      expect(await main(['reset-password', 'carol'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(0);
      expect(io.err).toEqual([]);
      expect(io.out.join('\n')).toContain('这个用户已停用，重置后仍不能登录');
      const carol = readAccount(dataDir, 'carol');
      expect(await verifyPassword(tempPassword(io.out), carol.password_hash)).toBe(true);
      expect(carol.disabled_at).toBe(SEEDED_AT);
    });

    it('用户不存在：退出码 1，stderr 说清楚且不列出已有用户名，什么都不改', async () => {
      const dataDir = await seedAccounts([{ username: 'Alice', sessions: 1 }]);
      const before = readAccount(dataDir, 'Alice');
      const io = capture();
      expect(await main(['reset-password', 'nobody'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(1);
      expect(io.out).toEqual([]);
      const text = io.err.join('\n');
      expect(text).toContain('找不到用户名为 nobody 的用户');
      expect(text).toContain('管理后台「用户」列表');
      expect(text).not.toContain('Alice');
      expect(readAccount(dataDir, 'Alice')).toEqual(before);
    });

    it('缺参数、多参数、未知选项是用法错误（退出码 2），不改任何密码；用户名以 - 开头时用 -- 隔开', async () => {
      const dataDir = await seedAccounts([{ username: 'Alice', sessions: 1 }, { username: '-dash' }]);
      const env = { DATA_DIR: dataDir };
      const before = readAccount(dataDir, 'Alice');
      const io = capture();
      expect(await main(['reset-password'], env, io.log, io.error)).toBe(2);
      expect(io.err.join('\n')).toContain('缺少用户名');
      expect(await main(['reset-password', ''], env, io.log, io.error)).toBe(2);
      expect(await main(['reset-password', 'Alice', 'bob'], env, io.log, io.error)).toBe(2);
      expect(io.err.join('\n')).toContain('只能指定一个用户名');
      expect(await main(['reset-password', '--bogus', 'Alice'], env, io.log, io.error)).toBe(2);
      expect(await main(['reset-password', '-dash'], env, io.log, io.error)).toBe(2);
      expect(io.out).toEqual([]);
      expect(readAccount(dataDir, 'Alice')).toEqual(before);

      expect(await main(['reset-password', '--', '-dash'], env, io.log, io.error)).toBe(0);
      expect(await verifyPassword(tempPassword(io.out), readAccount(dataDir, '-dash').password_hash)).toBe(true);
    });

    it('库不存在时返回 1 且不建空库；help 里有这个命令', async () => {
      const dataDir = path.join(tmp, 'empty');
      const io = capture();
      expect(await main(['reset-password', 'alice'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(1);
      expect(io.err.at(-1)).toContain('数据库文件不存在');
      expect(io.out).toEqual([]);
      expect(fs.existsSync(path.join(dataDir, 'agent-briefing.db'))).toBe(false);

      // 库文件在、但还没初始化（服务从没启动过）：报错，不替服务跑迁移
      fs.mkdirSync(dataDir, { recursive: true });
      new DatabaseSync(path.join(dataDir, 'agent-briefing.db')).close();
      expect(await main(['reset-password', 'alice'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(1);
      expect(io.err.at(-1)).toContain('数据库还没有初始化');
      expect(io.out).toEqual([]);
      const raw = new DatabaseSync(path.join(dataDir, 'agent-briefing.db'), { readOnly: true });
      expect((raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(0);
      raw.close();

      expect(await main(['help'], { DATA_DIR: dataDir }, io.log, io.error)).toBe(0);
      expect(io.out.join('\n')).toContain('node dist/server/cli.js reset-password <用户名>');
    });
  });
});
