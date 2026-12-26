/**
 * 迁移 5 的升级测试：从结构版本 4 的库升级，只加工作台的五张表。
 * - 不改写已有的表和数据；SQL 可以重复执行；
 * - 上一版程序（迁移 1–4）在迁移后的库上只打警告、照常读写，删空间时新表里的行由外键级联删掉；再升级回来数据还在。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Db, migrate } from './db';
import { MIGRATIONS } from './schema';
import { createApp, createDeps } from '../app';
import { testConfig } from '../config';
import { EXAMPLE_MD, publish } from '../pages/test-fixtures';
import { createKey, createSpace, createUser, type TestContext } from '../test/helpers';

const V4 = MIGRATIONS.slice(0, 4);
const V5 = MIGRATIONS.slice(0, 5);
const LATEST = MIGRATIONS.length;
const TABLES = ['dashboard_items', 'dashboard_parts', 'dashboard_reads', 'dashboard_templates', 'dashboards'];
const NOW = new Date('2026-12-26T02:00:00.000Z');

type Row = Record<string, unknown>;

function tableNames(db: DatabaseSync): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
}

function dump(db: DatabaseSync): Record<string, Row[]> {
  return Object.fromEntries(tableNames(db).map((n) => [n, db.prepare(`SELECT rowid AS _rowid, * FROM "${n}" ORDER BY rowid`).all() as Row[]]));
}

let dir = '';
let file = '';
const snapshots = () => fs.readdirSync(dir).filter((f) => f.includes('.pre-v'));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-migrate-v5-'));
  file = path.join(dir, 'briefing.db');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 造一个结构版本 4 的库：一个空间，里面有一份待批阅的方案。 */
async function seedV4(): Promise<{ spaceId: string; keyId: string; userId: string }> {
  const db = new Db(file);
  migrate(db, MIGRATIONS, () => {});
  const deps = createDeps({ db, config: testConfig({ dataDir: dir, dbPath: file }), now: () => NOW });
  const t: TestContext = { deps, app: createApp(deps), clock: { now: NOW } };
  const user = await createUser(t, { username: 'alice' });
  const space = createSpace(t, user);
  const key = createKey(t, space);
  await publish(t, key.secret, EXAMPLE_MD);
  db.exec(`${['dashboard_reads', 'dashboard_templates', 'dashboard_items', 'dashboard_parts', 'dashboards'].map((n) => `DROP TABLE ${n};`).join(' ')} PRAGMA user_version = 4`);
  db.close();
  return { spaceId: space.id, keyId: key.id, userId: user.id };
}

/** 每张新表各放一行。 */
function fill(db: Db, ids: { spaceId: string; keyId: string; userId: string }): void {
  const at = NOW.toISOString();
  db.run(`INSERT INTO dashboards (id, space_id, slug, created_at, revision, key_id, key_name, data) VALUES ('db_1', ?, 'work-progress', ?, 1, ?, 'k', '{}')`, ids.spaceId, at, ids.keyId);
  db.run(`INSERT INTO dashboard_parts (dashboard_id, part, hash, changed_revision) VALUES ('db_1', 'tasks', 'h', 1)`);
  db.run(`INSERT INTO dashboard_items (dashboard_id, section, item_id, facts, changed_revision, at, data) VALUES ('db_1', 'events', 'e1', 'h', 1, ?, '{}')`, at);
  db.run(
    `INSERT INTO dashboard_templates (dashboard_id, version, bytes, content_hash, key_id, user_id, author, created_at, html, css, js) VALUES ('db_1', 1, 1, 'h', ?, ?, 'k', ?, '', '', '')`,
    ids.keyId,
    ids.userId,
    at,
  );
  db.run(`INSERT INTO dashboard_reads (dashboard_id, user_id, revision, read_at) VALUES ('db_1', ?, 1, ?)`, ids.userId, at);
}

describe('迁移 5：从结构版本 4 升级', () => {
  it('只多了工作台的五张空表：已有表的数据不变，迁移前留了快照；同一段 SQL 再执行一遍不报错', async () => {
    await seedV4();
    const old = new DatabaseSync(file, { readOnly: true });
    const before = dump(old);
    old.close();
    const db = new Db(file);
    expect(migrate(db, V5, () => {})).toBe(5);
    expect(snapshots()).toEqual([expect.stringMatching(/^briefing\.pre-v5-/)]);
    const after = dump(db.raw);
    expect(Object.keys(after)).toEqual([...Object.keys(before), ...TABLES].sort());
    for (const t of Object.keys(before)) expect(after[t], t).toEqual(before[t]);
    for (const t of TABLES) expect(after[t], t).toEqual([]);
    db.exec(MIGRATIONS[4]!);
    expect(dump(db.raw)).toEqual(after);
    expect(db.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
  });

  it('回滚到上一版：只打警告、照常读写；上一版删 key、删空间时新表跟着清干净；再升级回来数据还在', async () => {
    const ids = await seedV4();
    let db = new Db(file);
    migrate(db, MIGRATIONS, () => {});
    fill(db, ids);
    db.close();

    db = new Db(file);
    const logs: string[] = [];
    expect(migrate(db, V4, (m) => logs.push(m))).toBe(LATEST);
    expect(logs).toEqual([expect.stringContaining('警告')]);
    db.run('UPDATE spaces SET name = ? WHERE id = ?', '改过名', ids.spaceId);
    db.run('DELETE FROM api_keys WHERE id = ?', ids.keyId);
    db.close();

    db = new Db(file);
    expect(migrate(db, MIGRATIONS, () => {})).toBe(LATEST);
    expect(db.get('SELECT key_id, key_name FROM dashboards')).toEqual({ key_id: null, key_name: 'k' });
    expect(db.get('SELECT key_id, user_id, author FROM dashboard_templates')).toEqual({ key_id: null, user_id: ids.userId, author: 'k' });
    db.run('DELETE FROM spaces WHERE id = ?', ids.spaceId);
    for (const t of TABLES) expect(db.all(`SELECT * FROM ${t}`), t).toEqual([]);
    db.close();
  });

  it('删空间、删 key、删用户时按索引找行，不扫整张表', async () => {
    await seedV4();
    const db = new Db(file);
    migrate(db, MIGRATIONS, () => {});
    for (const sql of ['DELETE FROM spaces WHERE id = ?', 'DELETE FROM api_keys WHERE id = ?', 'DELETE FROM users WHERE id = ?', 'DELETE FROM dashboards WHERE id = ?']) {
      const plan = (db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail);
      expect(plan.filter((d) => /^SCAN dashboard/.test(d)), sql).toEqual([]);
    }
    db.close();
  });
});
