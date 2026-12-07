/**
 * 迁移 3 的升级测试：从结构版本 2 的库升级，只加 agent_notes 一张表（Agent 的回复和进展）。
 * 这次上线的要求：
 * - 迁移只加新表，不改写已有数据；迁移 3 的 SQL 可以重复执行；
 * - 迁移前的快照先写临时文件，校验通过才改成正式文件名；校验不过时不迁移、启动失败；
 * - 迁移 1–2 的程序（上一版）在迁移后的库上只打警告、照常读写（回滚只换容器）；
 * - 删批注、删空间、删用户之后 agent_notes 不留孤儿（外键级联）。
 * 「上一版程序」读写库的 SQL 按上一版（08c51ec）的源码照抄（OLD），不要跟着新代码改。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkSnapshot, Db, migrate } from './db';
import { MIGRATIONS, REPAIRS } from './schema';
import { createApp, createDeps } from '../app';
import { testConfig } from '../config';
import type { AppDeps } from '../context';
import { hashPassword } from '../auth/password';
import { sessionCookieName } from '../auth/session';
import { randomBase62, randomToken, sha256Hex } from '../lib/ids';
import { EXAMPLE_MD, RECOMMENDED_ANSWERS, annotate, blockIn, call, publish, revised, setup, submit } from '../pages/test-fixtures';
import { agentRequest, createUser, sessionFor, webRequest, type TestContext } from '../test/helpers';

const V2 = MIGRATIONS.slice(0, 2);
/** 只到迁移 3（测迁移 3 本身时用；之后加的迁移另有测试）。 */
const V3 = MIGRATIONS.slice(0, 3);
/** 最新程序的结构版本。 */
const LATEST = MIGRATIONS.length;
const PASSWORD = 'correct horse battery';
const NOW = new Date('2026-12-07T02:00:00.000Z');

/** 上一版（08c51ec）里读写库的 SQL，原样照抄；注释是它在 08c51ec 里的文件。 */
const OLD = {
  // pages/publish.ts
  insertPage: `INSERT INTO pages (id, space_id, folder_id, slug, title, summary, status, archived_at, current_version, created_by_key_id, created_at, updated_at)
       VALUES (:id, :space_id, :folder_id, :slug, :title, :summary, :status, :archived_at, :current_version, :created_by_key_id, :created_at, :updated_at)`,
  insertVersion: `INSERT INTO page_versions (page_id, version, source_md, content_hash, title, summary, decision_count, required_count, key_id, key_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  publishVersion: `UPDATE pages SET title = ?, summary = ?, slug = ?, current_version = ?, status = 'pending', archived_at = NULL, updated_at = ?
       WHERE id = ?`,
  applyReply: `UPDATE annotations SET agent_reply = ?, agent_reply_version = ?, updated_at = ?
           WHERE id = ? AND page_id = ? AND version < ?`,
  // pages/review.ts
  upsertReview: `INSERT INTO reviews (id, page_id, version, state, verdict, comment, answers, updated_at, submitted_at, collected_at, collected_by_key_id, collected_by_key_name)
     VALUES (:id, :page_id, :version, :state, :verdict, :comment, :answers, :updated_at, :submitted_at, :collected_at, :collected_by_key_id, :collected_by_key_name)
     ON CONFLICT(page_id, version) DO UPDATE SET
       state = excluded.state, verdict = excluded.verdict, comment = excluded.comment, answers = excluded.answers,
       updated_at = excluded.updated_at, submitted_at = excluded.submitted_at`,
  // pages/annotations.ts
  insertAnnotation: `INSERT INTO annotations (id, page_id, version, anchor, kind, body, status, agent_reply, agent_reply_version, created_at, updated_at)
       VALUES (:id, :page_id, :version, :anchor, :kind, :body, :status, :agent_reply, :agent_reply_version, :created_at, :updated_at)`,
  deleteAnnotation: 'DELETE FROM annotations WHERE id = ?',
  // pages/result.ts
  collectReview: `UPDATE reviews SET collected_at = ?, collected_by_key_id = ?, collected_by_key_name = ?
         WHERE id = ? AND state = 'submitted' AND collected_at IS NULL`,
  collectPage: `UPDATE pages SET status = 'collected', updated_at = ?
         WHERE id = ? AND current_version = ? AND status != 'collected'`,
  // pages/common.ts
  archivePage: 'UPDATE pages SET archived_at = ?, updated_at = ? WHERE id = ? AND space_id = ?',
  // accounts/spaces.ts
  deleteSpace: 'DELETE FROM spaces WHERE id = ?',
  // accounts/admin-users.ts
  deleteUser: 'DELETE FROM users WHERE id = ?',
} as const;

/* ---------------- 结构版本 2 的库 ---------------- */

interface Seed {
  key: string;
  sessions: { root: string; alice: string };
}

let passwordHash = '';

/**
 * 用迁移 1–2 建一份文件库，往每张表里插有代表性的数据：管理员和普通用户、会话、邀请码、邀请申请、设置、
 * 两个空间、目录、key、页面（两个版本、第 1 版的批阅带总评已取走、第 2 版是草稿）、批注、幂等键。
 */
function seedV2(file: string): Seed {
  const db = new Db(file);
  expect(migrate(db, V2, () => {})).toBe(2);
  const key = `abk_a1b2c3d4_${randomBase62(43)}`;
  const sessions = { root: randomToken(), alice: randomToken() };
  const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T00:00:00.000Z`;

  const user = (id: string, username: string, isAdmin: number, day: number) =>
    db.run(
      `INSERT INTO users (id, username, username_lower, email, password_hash, is_admin, disabled_at, created_at, password_changed_at, invite_id)
       VALUES (?, ?, ?, NULL, ?, ?, NULL, ?, ?, NULL)`,
      id,
      username,
      username.toLowerCase(),
      passwordHash,
      isAdmin,
      at(day),
      at(day),
    );
  user('us_root', 'root', 1, 1);
  db.run(
    `INSERT INTO invites (id, token_hash, created_by, note, created_at, expires_at, used_at, used_by, revoked_at, code, max_uses, use_count)
     VALUES ('iv_alice', ?, 'us_root', '给 Alice', ?, '9999-12-31T23:59:59.999Z', ?, NULL, NULL, 'K7M2Q9X4', 2, 1)`,
    sha256Hex(randomToken()),
    at(2),
    null,
  );
  user('us_alice', 'Alice', 0, 2);
  db.run("UPDATE users SET invite_id = 'iv_alice' WHERE id = 'us_alice'");
  db.run(
    `INSERT INTO invite_requests (id, status_token_hash, name, contact, reason, status, reject_reason, invite_id, decided_by, created_at, decided_at)
     VALUES ('rq_1', ?, '小王', 'wang@briefing.example.com', '想试试', 'approved', NULL, 'iv_alice', 'us_root', ?, ?)`,
    sha256Hex(randomToken()),
    at(2),
    at(2),
  );
  db.run(`INSERT INTO settings (key, value, updated_at) VALUES ('invite_requests_open', 'true', ?)`, at(2));
  for (const [token, userId] of [
    [sessions.root, 'us_root'],
    [sessions.alice, 'us_alice'],
  ] as const) {
    db.run(
      `INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at, last_seen_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
      sha256Hex(token),
      userId,
      randomToken(),
      '2026-12-06T00:00:00.000Z',
      '2027-01-05T00:00:00.000Z',
      '2026-12-06T00:00:00.000Z',
    );
  }

  db.run(`INSERT INTO spaces (id, owner_id, name, description, created_at, updated_at) VALUES ('sp_alice', 'us_alice', '基础设施', '', ?, ?)`, at(3), at(3));
  db.run(`INSERT INTO spaces (id, owner_id, name, description, created_at, updated_at) VALUES ('sp_root', 'us_root', 'Ops', '', ?, ?)`, at(3), at(3));
  db.run(
    `INSERT INTO folders (id, space_id, parent_id, name, path, path_lower, created_at) VALUES ('fd_backup', 'sp_alice', NULL, '备份', '/备份', '/备份', ?)`,
    at(3),
  );
  db.run(
    `INSERT INTO api_keys (id, space_id, name, public_id, secret_hash, created_by, created_at, last_used_at, revoked_at)
     VALUES ('ak_alice', 'sp_alice', 'claude-code', 'a1b2c3d4', ?, 'us_alice', ?, NULL, NULL)`,
    sha256Hex(key),
    at(3),
  );

  const v2md = revised(EXAMPLE_MD, 'v2');
  db.run(OLD.insertPage, {
    id: 'pg_backup',
    space_id: 'sp_alice',
    folder_id: 'fd_backup',
    slug: 'db-daily-backup',
    title: '数据库每日备份方案',
    summary: '第 1 版',
    status: 'pending',
    archived_at: null,
    current_version: 1,
    created_by_key_id: 'ak_alice',
    created_at: at(4),
    updated_at: at(4),
  });
  db.run(OLD.insertVersion, 'pg_backup', 1, EXAMPLE_MD, sha256Hex(EXAMPLE_MD), '数据库每日备份方案', '第 1 版', 4, 2, 'ak_alice', 'claude-code', at(4));
  const review = (id: string, version: number, state: string, verdict: string | null, comment: string, day: number) => ({
    id,
    page_id: 'pg_backup',
    version,
    state,
    verdict,
    comment,
    answers: JSON.stringify(RECOMMENDED_ANSWERS),
    updated_at: at(day),
    submitted_at: state === 'submitted' ? at(day) : null,
    collected_at: null,
    collected_by_key_id: null,
    collected_by_key_name: null,
  });
  db.run(OLD.upsertReview, { ...review('rv_1', 1, 'submitted', 'revise', '先补恢复演练，再给我看。', 5) });
  db.run(OLD.insertAnnotation, {
    id: 'an_1',
    page_id: 'pg_backup',
    version: 1,
    anchor: JSON.stringify({ type: 'block', block: blockIn(EXAMPLE_MD, '背景'), section: '背景' }),
    kind: 'question',
    body: '凭据怎么轮换？',
    status: 'open',
    agent_reply: null,
    agent_reply_version: null,
    created_at: at(5),
    updated_at: at(5),
  });
  db.run(OLD.collectReview, at(6), 'ak_alice', 'claude-code', 'rv_1');
  db.run(OLD.collectPage, at(6), 'pg_backup', 1);
  db.run(OLD.publishVersion, '数据库每日备份方案', '第 2 版', 'db-daily-backup', 2, at(7), 'pg_backup');
  db.run(OLD.insertVersion, 'pg_backup', 2, v2md, sha256Hex(v2md), '数据库每日备份方案', '第 2 版', 4, 2, 'ak_alice', 'claude-code', at(7));
  db.run(OLD.applyReply, '会写进运维手册', 2, at(7), 'an_1', 'pg_backup', 2);
  db.run(OLD.upsertReview, { ...review('rv_2', 2, 'draft', null, '', 8) });
  db.run(
    `INSERT INTO idempotency_keys (key_id, idem_key, request_hash, status_code, response, created_at) VALUES ('ak_alice', 'idem-1', ?, 201, '{}', ?)`,
    sha256Hex('request'),
    at(8),
  );
  db.close();
  return { key, sessions };
}

/* ---------------- 读库的工具 ---------------- */

type Row = Record<string, unknown>;

function tableNames(db: DatabaseSync): string[] {
  return (
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]
  ).map((r) => r.name);
}

/** 每张表 SELECT * ORDER BY rowid 的全部内容（带 rowid）。 */
function dump(db: DatabaseSync): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const name of tableNames(db)) out[name] = db.prepare(`SELECT rowid AS _rowid, * FROM "${name}" ORDER BY rowid`).all() as Row[];
  return out;
}

/** 表、索引的定义。 */
function schemaEntries(db: DatabaseSync): Row[] {
  return db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`).all() as Row[];
}

function userVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

function expectHealthy(db: DatabaseSync): void {
  expect(db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
}

/** agent_notes 里指向已不存在的页面、批注的行数（应当为 0）。 */
function orphanNotes(db: Db): number {
  return db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM agent_notes n
     WHERE NOT EXISTS (SELECT 1 FROM pages p WHERE p.id = n.page_id)
        OR (n.annotation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM annotations a WHERE a.id = n.annotation_id))
        OR (n.key_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.id = n.key_id))`,
  )!.n;
}

/** 用新程序（完整的应用）打开库：启动时先迁到最新的结构版本（和 openDb 一样）。 */
function newProgram(db: Db, dir: string): TestContext {
  migrate(db, MIGRATIONS, () => {});
  const clock = { now: NOW };
  const deps: AppDeps = createDeps({ db, config: testConfig({ dataDir: dir, dbPath: db.filename }), now: () => clock.now });
  return { deps, app: createApp(deps), clock };
}

/** 新程序里 Agent 写三种回复和进展：回复第 1 版的总评、回复批注 an_1、写一条进展。 */
async function writeNotes(t: TestContext, key: string): Promise<void> {
  for (const body of [
    { text: '恢复演练排在下周一。', reply_to: 'comment', version: 1 },
    { text: '凭据每 90 天轮换一次。', reply_to: 'an_1' },
    { text: '第 2 版已经发布，等你看。', links: ['https://github.com/example/infra/pull/42'] },
  ]) {
    const r = await call(agentRequest(t, key, 'POST', '/api/v1/pages/db-daily-backup/notes', body));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
}

/* ---------------- 测试 ---------------- */

let dir = '';
let file = '';

const files = () => fs.readdirSync(dir).sort();
const snapshots = () => files().filter((f) => f.includes('.pre-v'));

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-migrate-v3-'));
  file = path.join(dir, 'briefing.db');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('迁移 3：从结构版本 2 升级', () => {
  it('只多了一张空的 agent_notes：已有表的数据和定义一个不变，快照校验过才改成正式文件名，没有留下临时文件', () => {
    seedV2(file);
    const old = new DatabaseSync(file, { readOnly: true });
    const before = dump(old);
    const beforeSchema = schemaEntries(old);
    old.close();
    for (const [table, rows] of Object.entries(before)) expect(rows.length, table).toBeGreaterThan(0);

    const db = new Db(file);
    const logs: string[] = [];
    const checked: string[] = [];
    // 用真的校验，记下校验的是哪个文件
    const check = (f: string, v: number) => {
      checked.push(path.basename(f));
      expect(fs.existsSync(f)).toBe(true);
      checkSnapshot(f, v);
    };
    expect(migrate(db, V3, (m) => logs.push(m), REPAIRS, check)).toBe(3);
    expect(userVersion(db.raw)).toBe(3);
    const snaps = snapshots();
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatch(/^briefing\.pre-v3-\d{8}T\d{6}Z\.db$/);
    expect(checked).toEqual(['briefing.pre-v3.db.tmp']);
    expect(files().filter((f) => f.includes('.tmp'))).toEqual([]);
    expect(logs).toEqual([`迁移前已保存快照 ${path.join(dir, snaps[0]!)}`]);

    const after = dump(db.raw);
    expect(Object.keys(after)).toEqual([...Object.keys(before), 'agent_notes'].sort());
    for (const table of Object.keys(before)) expect(after[table], table).toEqual(before[table]);
    expect(after.agent_notes).toEqual([]);
    const afterSchema = schemaEntries(db.raw);
    for (const entry of beforeSchema) expect(afterSchema, String(entry.name)).toContainEqual(entry);
    expect(afterSchema.filter((e) => !beforeSchema.some((b) => b.name === e.name)).map((e) => `${e.type} ${e.name}`)).toEqual([
      'index agent_notes_annotation',
      'index agent_notes_key',
      'index agent_notes_page',
      'index agent_notes_unseen',
      'table agent_notes',
    ]);
    // 删页面、批注、key 时外键级联按索引找 agent_notes 里的行，不扫整张表（删空间时不会变成平方级）
    for (const sql of ['DELETE FROM pages WHERE id = ?', 'DELETE FROM annotations WHERE id = ?', 'DELETE FROM api_keys WHERE id = ?']) {
      const plan = (db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail);
      expect(plan.filter((d) => d.includes('agent_notes')), sql).toEqual([expect.stringMatching(/^SEARCH agent_notes USING COVERING INDEX agent_notes_/)]);
    }
    // 数「还没看的」走只含没看过的行的索引，看过的再多也不用逐行回表
    const unseenPlan = (db.raw.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) FROM agent_notes WHERE page_id = ? AND seen_at IS NULL').all() as { detail: string }[]).map((r) => r.detail);
    expect(unseenPlan).toEqual([expect.stringContaining('INDEX agent_notes_unseen')]);
    expectHealthy(db.raw);
    db.close();

    // 快照就是迁移前的库
    const snap = new DatabaseSync(path.join(dir, snaps[0]!), { readOnly: true });
    expect(userVersion(snap)).toBe(2);
    expect(dump(snap)).toEqual(before);
    expect(schemaEntries(snap)).toEqual(beforeSchema);
    expectHealthy(snap);
    snap.close();
  });

  it('可以重复执行：对结构版本 3 的库再执行一遍迁移 3 的 SQL 不报错、数据不变；再启动不迁移、不留新快照', async () => {
    const seed = seedV2(file);
    const db = new Db(file);
    const t = newProgram(db, dir);
    await writeNotes(t, seed.key);
    const migrated = dump(db.raw);
    expect(migrated.agent_notes).toHaveLength(3);

    db.exec(MIGRATIONS[2]!);
    db.tx(() => db.exec(MIGRATIONS[2]!));
    expect(dump(db.raw)).toEqual(migrated);
    const logs: string[] = [];
    expect(migrate(db, MIGRATIONS, (m) => logs.push(m))).toBe(LATEST);
    expect(logs).toEqual([]);
    expect(snapshots()).toHaveLength(1);
    expect(dump(db.raw)).toEqual(migrated);
    expectHealthy(db.raw);
    db.close();
  });

  it('快照校验不通过：删掉临时文件、不迁移、抛错，没有正式快照；之后正常启动照常迁移', () => {
    seedV2(file);
    const before = (() => {
      const old = new DatabaseSync(file, { readOnly: true });
      const d = dump(old);
      old.close();
      return d;
    })();
    const failures: [string, (f: string) => void, RegExp][] = [
      // 文件坏了：开头不是 SQLite 文件头
      ['文件坏了', (f) => fs.writeFileSync(f, 'not a sqlite database, just garbage bytes'.repeat(4)), /迁移前的快照没有保存成功.*结构版本 2/],
      // 内容不对：结构版本不是迁移前的版本
      [
        '结构版本不对',
        (f) => {
          const s = new DatabaseSync(f);
          s.exec('PRAGMA user_version = 7');
          s.close();
        },
        /结构版本是 7，应该是 2/,
      ],
      // 中间一页坏了：读的时候直接报错（quick_check 报出问题、不抛错的情况见下一条）
      [
        '页面损坏',
        (f) => {
          const size = fs.statSync(f).size;
          const pageSize = fs.readFileSync(f).readUInt16BE(16);
          const fd = fs.openSync(f, 'r+');
          fs.writeSync(fd, Buffer.alloc(64, 0xa5), 0, 64, Math.floor(size / pageSize / 2) * pageSize);
          fs.closeSync(fd);
        },
        /迁移前的快照没有保存成功/,
      ],
    ];
    for (const [label, corrupt, message] of failures) {
      const db = new Db(file);
      const logs: string[] = [];
      expect(
        () =>
          migrate(db, MIGRATIONS, (m) => logs.push(m), REPAIRS, (f, v) => {
            corrupt(f);
            checkSnapshot(f, v);
          }),
        label,
      ).toThrow(message);
      expect(logs, label).toEqual([]);
      expect(files(), label).toEqual(['briefing.db', 'briefing.db-shm', 'briefing.db-wal'].filter((f) => fs.existsSync(path.join(dir, f))));
      expect(snapshots(), label).toEqual([]);
      expect(userVersion(db.raw), label).toBe(2);
      expect(tableNames(db.raw), label).not.toContain('agent_notes');
      expect(dump(db.raw), label).toEqual(before);
      db.close();
    }

    const db = new Db(file);
    expect(migrate(db, MIGRATIONS, () => {})).toBe(LATEST);
    expect(snapshots()).toHaveLength(1);
    expect(files().filter((f) => f.includes('.tmp'))).toEqual([]);
    db.close();
  });

  it('上次写快照时被杀掉（例如部署时健康检查超时）留下的临时文件和 -journal：这次启动先删掉，照常迁移；快照只给属主读写', () => {
    seedV2(file);
    const tmp = path.join(dir, 'briefing.pre-v3.db.tmp');
    fs.writeFileSync(tmp, Buffer.alloc(4096, 1), { mode: 0o644 });
    fs.writeFileSync(`${tmp}-journal`, Buffer.alloc(512, 2), { mode: 0o644 });
    const db = new Db(file);
    expect(migrate(db, MIGRATIONS, () => {})).toBe(LATEST);
    db.close();
    expect(files().filter((f) => f.includes('.tmp'))).toEqual([]);
    const snaps = snapshots();
    expect(snaps).toHaveLength(1);
    expect(fs.statSync(path.join(dir, snaps[0]!)).mode & 0o777).toBe(0o600);
  });

  it('checkSnapshot：quick_check 报出问题（不抛错）、结构版本不对时不通过；完好的库通过', () => {
    const f = path.join(dir, 'check.db');
    const db = new DatabaseSync(f);
    db.exec('CREATE TABLE t (x TEXT); CREATE INDEX t_x ON t(x); PRAGMA user_version = 2');
    const insert = db.prepare('INSERT INTO t VALUES (?)');
    for (let i = 0; i < 2000; i++) insert.run(`第 ${i} 行 ${'x'.repeat(50)}`);
    db.close();
    expect(() => checkSnapshot(f, 2)).not.toThrow();
    expect(() => checkSnapshot(f, 3)).toThrow('结构版本是 2，应该是 3');
    // 最后一页（表的一个叶子页）的页头写坏：能打开，quick_check 返回问题列表
    const size = fs.statSync(f).size;
    const pageSize = fs.readFileSync(f).readUInt16BE(16);
    const fd = fs.openSync(f, 'r+');
    fs.writeSync(fd, Buffer.alloc(64, 0xa5), 0, 64, size - pageSize);
    fs.closeSync(fd);
    expect(() => checkSnapshot(f, 2)).toThrow(/^quick_check 没有通过：/);
  });

  it('回滚：迁移 1–2 的程序打开结构版本 3 的库只打警告，读写照常；它删批注、删空间、删用户时回复和进展跟着删', async () => {
    const seed = seedV2(file);
    let db = new Db(file);
    const t = newProgram(db, dir);
    await writeNotes(t, seed.key);
    db.close();

    // 上一版程序启动：库的版本比它认识的新，只打警告、不抛错、不留快照
    db = new Db(file);
    const logs: string[] = [];
    expect(migrate(db, V2, (m) => logs.push(m))).toBe(LATEST);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('警告');
    expect(userVersion(db.raw)).toBe(LATEST);
    expect(snapshots()).toHaveLength(1);

    // 上一版的写法照常：发第 3 版、写批阅和批注、取走、归档
    const at = '2026-12-08T00:00:00.000Z';
    const v3md = revised(EXAMPLE_MD, 'v3');
    db.tx(() => {
      db.run(OLD.publishVersion, '数据库每日备份方案', '第 3 版', 'db-daily-backup', 3, at, 'pg_backup');
      db.run(OLD.insertVersion, 'pg_backup', 3, v3md, sha256Hex(v3md), '数据库每日备份方案', '第 3 版', 4, 2, 'ak_alice', 'claude-code', at);
    });
    db.run(OLD.upsertReview, {
      id: 'rv_3',
      page_id: 'pg_backup',
      version: 3,
      state: 'submitted',
      verdict: 'approve',
      comment: '',
      answers: '{}',
      updated_at: at,
      submitted_at: at,
      collected_at: null,
      collected_by_key_id: null,
      collected_by_key_name: null,
    });
    db.run(OLD.insertAnnotation, {
      id: 'an_3',
      page_id: 'pg_backup',
      version: 3,
      anchor: JSON.stringify({ type: 'block', block: 'b1', section: null }),
      kind: 'comment',
      body: '好',
      status: 'open',
      agent_reply: null,
      agent_reply_version: null,
      created_at: at,
      updated_at: at,
    });
    expect(db.run(OLD.collectReview, at, 'ak_alice', 'claude-code', 'rv_3').changes).toBe(1);
    expect(db.run(OLD.collectPage, at, 'pg_backup', 3).changes).toBe(1);
    expect(db.run(OLD.archivePage, at, at, 'pg_backup', 'sp_alice').changes).toBe(1);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_notes')!.n).toBe(3);

    // 删批注：回复这条批注的跟着删，其他的不动
    expect(db.run(OLD.deleteAnnotation, 'an_1').changes).toBe(1);
    expect(db.all<{ kind: string }>('SELECT kind FROM agent_notes ORDER BY rowid').map((r) => r.kind)).toEqual(['comment_reply', 'progress']);
    expect(orphanNotes(db)).toBe(0);
    expectHealthy(db.raw);

    // 删空间：页面连同回复和进展一起删掉
    expect(db.run(OLD.deleteSpace, 'sp_alice').changes).toBe(1);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_notes')!.n).toBe(0);
    // 删用户（连同空间）
    expect(db.run(OLD.deleteUser, 'us_alice').changes).toBe(1);
    expect(orphanNotes(db)).toBe(0);
    expectHealthy(db.raw);
    db.close();

    // 再升级：版本已经是 3，不迁移、不留新快照
    db = new Db(file);
    const again: string[] = [];
    expect(migrate(db, MIGRATIONS, (m) => again.push(m))).toBe(LATEST);
    expect(again).toEqual([]);
    expect(snapshots()).toHaveLength(1);
    db.close();
  });

  it('回滚期间写的数据再升级回来：回复和进展还在，网页和 Agent 都能读到', async () => {
    const seed = seedV2(file);
    let db = new Db(file);
    let t = newProgram(db, dir);
    await writeNotes(t, seed.key);
    db.close();

    // 回滚到上一版，期间用户提交了第 2 版的批阅
    db = new Db(file);
    migrate(db, V2, () => {});
    const at = '2026-12-08T00:00:00.000Z';
    db.run("UPDATE reviews SET state = 'submitted', verdict = 'approve', submitted_at = ?, updated_at = ? WHERE id = 'rv_2'", at, at);
    db.run("UPDATE pages SET status = 'reviewed', updated_at = ? WHERE id = 'pg_backup'", at);
    db.close();

    db = new Db(file);
    t = newProgram(db, dir);
    const notes = await call(agentRequest(t, seed.key, 'GET', '/api/v1/pages/db-daily-backup/notes'));
    expect(notes.body.notes.map((n: { kind: string }) => n.kind)).toEqual(['comment_reply', 'annotation_reply', 'progress']);
    const result = await call(agentRequest(t, seed.key, 'GET', '/api/v1/pages/db-daily-backup/review'));
    expect(result.body.status).toBe('collected');
    expect(result.body.notes).toHaveLength(3);
    const auth = { cookie: `${sessionCookieName(t.deps)}=${seed.sessions.alice}` };
    const detail = await call(webRequest(t, null, 'GET', '/api/web/pages/pg_backup', undefined, auth));
    expect(detail.status).toBe(200);
    expect(detail.body.notes.map((n: { kind: string; seen: boolean }) => [n.kind, n.seen])).toEqual([
      ['comment_reply', false],
      ['annotation_reply', false],
      ['progress', false],
    ]);
    expectHealthy(db.raw);
    db.close();
  });
});

describe('新程序：删批注、删空间、删用户之后 agent_notes 不留孤儿', () => {
  it('批注被删时回复它的跟着删；删空间、删用户时整页的回复和进展都删掉', async () => {
    const { t, alice, bob } = await setup();
    const root = await createUser(t, { username: 'root', isAdmin: true });
    const rootAuth = sessionFor(t, root);
    const db = t.deps.db;
    const count = () => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_notes')!.n;
    const note = async (secret: string, ref: string, body: object) => {
      const r = await call(agentRequest(t, secret, 'POST', `/api/v1/pages/${ref}/notes`, body));
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.note;
    };

    // alice 的页面：第 1 版批注（还没提交，可以删）。接口只让回复已经交给 Agent、用户改不了的批注（删不掉），
    // 这里直接往表里写一条回复它的，看删批注时外键级联（上一版程序在新库上删批注也靠它）
    const a = await publish(t, alice.key.secret);
    const an = await annotate(t, alice.auth, a.page.id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: '这句话不清楚' });
    expect(an.status).toBe(201);
    db.run(
      `INSERT INTO agent_notes (id, page_id, version, kind, annotation_id, body, created_at) VALUES ('nt_cascade', ?, 1, 'annotation_reply', ?, '我改一下', ?)`,
      a.page.id,
      an.body.annotation.id,
      new Date().toISOString(),
    );
    expect(count()).toBe(1);
    const del = await call(webRequest(t, alice.auth, 'DELETE', `/api/web/annotations/${an.body.annotation.id}`));
    expect(del.status).toBe(200);
    expect(count()).toBe(0);
    await submit(t, alice.auth, a.page.id, { version: 1, verdict: 'revise', answers: RECOMMENDED_ANSWERS, comment: '再想想' });
    // 取走结果后用户改不了总评，才能回复
    expect((await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup/review'))).status).toBe(200);
    await note(alice.key.secret, 'db-daily-backup', { text: '好的', reply_to: 'comment' });
    await note(alice.key.secret, 'db-daily-backup', { text: '在改了' });
    // bob 的页面也写一条
    await publish(t, bob.key.secret);
    await note(bob.key.secret, 'db-daily-backup', { text: 'bob 的进展' });
    expect(count()).toBe(3);
    expect(orphanNotes(db)).toBe(0);

    // 删 alice 的空间：只删她的
    const delSpace = await call(webRequest(t, alice.auth, 'DELETE', `/api/web/spaces/${alice.space.id}`, { confirmName: alice.space.name }));
    expect(delSpace.status).toBe(200);
    expect(db.all<{ body: string }>('SELECT body FROM agent_notes').map((r) => r.body)).toEqual(['bob 的进展']);
    expect(orphanNotes(db)).toBe(0);

    // 管理员删 bob：连同空间、页面、回复和进展
    const delUser = await call(webRequest(t, rootAuth, 'DELETE', `/api/web/admin/users/${bob.user.id}`, { confirmUsername: 'bob' }));
    expect(delUser.status).toBe(200);
    expect(count()).toBe(0);
    expect(orphanNotes(db)).toBe(0);
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
  });
});
