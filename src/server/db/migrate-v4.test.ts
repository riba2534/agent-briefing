/**
 * 迁移 4 的升级测试：从结构版本 3 的库升级，只加 review_batches 一张表（按题提交时先交的几题）。
 * 这次上线的要求：
 * - 迁移只加新表和索引，不改写已有数据；迁移 4 的 SQL 可以重复执行；迁移前的快照先写临时文件，校验通过才改成正式文件名；
 * - 迁移 1–3 的程序（上一版）在迁移后的库上只打警告、照常读写（回滚只换容器）；
 * - 回滚期间旧程序把交了一部分的页面整页提交、被 Agent 取走，再升级回来：每次启动都跑的补数把这一版没取走的批次补标取走，
 *   Agent 不会再收到一次；补数只改符合条件的行，重复执行不再改。
 * 「上一版程序」的写法按它的源码（review.ts 的 upsertReview、result.ts 的取走）照抄成 SQL，不要跟着新代码改。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkSnapshot, Db, migrate } from './db';
import { MIGRATIONS, REPAIRS } from './schema';
import { createApp, createDeps } from '../app';
import { testConfig } from '../config';
import type { AppDeps } from '../context';
import type { ReviewBatchRow } from '../auth/rows';
import { CHECKLIST_SLUG, agentRequest, call, checklistAnswers, checklistMd, handOver, publish, webRequest } from '../pages/test-fixtures';
import { createKey, createSpace, createUser, sessionFor, type TestContext } from '../test/helpers';

const V3 = MIGRATIONS.slice(0, 3);
/** 只到迁移 4：这个文件验证的是迁移 4 本身。 */
const V4 = MIGRATIONS.slice(0, 4);
/** 最新的结构版本（程序启动时迁到这里）。 */
const LATEST = MIGRATIONS.length;
/** 迁移 4 之后才加的表，按外键的先后删。 */
const LATER_TABLES = ['dashboard_reads', 'dashboard_templates', 'dashboard_items', 'dashboard_parts', 'dashboards'];
const NOW = new Date('2026-12-07T04:00:00.000Z');
const ids = (nums: number[]) => nums.map((i) => `mr${i}`);

/** 上一版（迁移 1–3 的程序）整页提交和 Agent 取走时写库的 SQL。 */
const OLD = {
  submit: `UPDATE reviews SET state = 'submitted', verdict = ?, comment = ?, answers = ?, updated_at = ?, submitted_at = ? WHERE page_id = ? AND version = ?`,
  submitPage: `UPDATE pages SET status = 'reviewed', updated_at = ? WHERE id = ?`,
  collectReview: `UPDATE reviews SET collected_at = ?, collected_by_key_id = ?, collected_by_key_name = ?
                  WHERE id = ? AND state = 'submitted' AND collected_at IS NULL`,
  collectPage: `UPDATE pages SET status = 'collected', updated_at = ? WHERE id = ? AND current_version = ? AND status != 'collected'`,
};

type Row = Record<string, unknown>;

function tableNames(db: DatabaseSync): string[] {
  return (
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]
  ).map((r) => r.name);
}

function dump(db: DatabaseSync): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const name of tableNames(db)) out[name] = db.prepare(`SELECT rowid AS _rowid, * FROM "${name}" ORDER BY rowid`).all() as Row[];
  return out;
}

function schemaEntries(db: DatabaseSync): Row[] {
  return db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`).all() as Row[];
}

function userVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

let dir = '';
let file = '';
const files = () => fs.readdirSync(dir).sort();
const snapshots = () => files().filter((f) => f.includes('.pre-v'));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-migrate-v4-'));
  file = path.join(dir, 'briefing.db');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 用最新的程序打开库（启动时迁到最新，和 openDb 一样）。 */
function newProgram(db: Db, logs: string[] = []): TestContext {
  migrate(db, MIGRATIONS, (m) => logs.push(m));
  const clock = { now: NOW };
  const deps: AppDeps = createDeps({ db, config: testConfig({ dataDir: dir, dbPath: db.filename }), now: () => clock.now });
  return { deps, app: createApp(deps), clock };
}

/** 一个用户、一个空间、一个 key，发好清单页面。 */
async function seed(t: TestContext) {
  const user = await createUser(t, { username: 'alice' });
  const space = createSpace(t, user, 'alice 的空间');
  const key = createKey(t, space, 'claude-code');
  const auth = sessionFor(t, user);
  const pageId = (await publish(t, key.secret, checklistMd())).page.id as string;
  return { auth, key, pageId };
}

/**
 * 造一个结构版本 3 的库：用最新程序写好数据（有批阅、有批注、有回复），再去掉迁移 4 和之后的表、把结构版本改回 3。
 * 迁移 4 和之后的都只加表，所以这和上一版程序写出来的库是同一个样子。
 */
async function seedV3(): Promise<void> {
  const db = new Db(file);
  const t = newProgram(db);
  const { auth, key, pageId } = await seed(t);
  await call(webRequest(t, auth, 'PUT', `/api/web/pages/${pageId}/review/draft`, { version: 1, answers: checklistAnswers([1, 2]), comment: '草稿' }));
  await call(agentRequest(t, key.secret, 'POST', `/api/v1/pages/${CHECKLIST_SLUG}/notes`, { text: '第 1 批 MR 都过了 CI。' }));
  db.exec(`${['review_batches', ...LATER_TABLES].map((n) => `DROP TABLE ${n};`).join(' ')} PRAGMA user_version = 3`);
  db.close();
}

describe('迁移 4：从结构版本 3 升级', () => {
  it('只多了一张空的 review_batches 和它的索引：已有表的数据和定义不变，快照校验过才改成正式文件名，没有留下临时文件', async () => {
    await seedV3();
    const old = new DatabaseSync(file, { readOnly: true });
    const before = dump(old);
    const beforeSchema = schemaEntries(old);
    old.close();
    expect(before.reviews).toHaveLength(1);
    expect(before.agent_notes).toHaveLength(1);

    const db = new Db(file);
    const logs: string[] = [];
    const checked: string[] = [];
    const check = (f: string, v: number) => {
      checked.push(path.basename(f));
      checkSnapshot(f, v);
    };
    expect(migrate(db, V4, (m) => logs.push(m), REPAIRS, check)).toBe(4);
    expect(userVersion(db.raw)).toBe(4);
    const snaps = snapshots();
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatch(/^briefing\.pre-v4-\d{8}T\d{6}Z\.db$/);
    // 临时文件名不带时间（写到一半被杀掉时下次启动能找到并删掉），校验通过才改成带时间的正式文件名
    expect(checked).toEqual(['briefing.pre-v4.db.tmp']);
    expect(files().filter((f) => f.includes('.tmp'))).toEqual([]);
    expect(logs).toEqual([`迁移前已保存快照 ${path.join(dir, snaps[0]!)}`]);

    const after = dump(db.raw);
    expect(Object.keys(after)).toEqual([...Object.keys(before), 'review_batches'].sort());
    for (const table of Object.keys(before)) expect(after[table], table).toEqual(before[table]);
    expect(after.review_batches).toEqual([]);
    const afterSchema = schemaEntries(db.raw);
    for (const entry of beforeSchema) expect(afterSchema, String(entry.name)).toContainEqual(entry);
    expect(afterSchema.filter((e) => !beforeSchema.some((b) => b.name === e.name)).map((e) => `${e.type} ${e.name}`)).toEqual([
      'index review_batches_key',
      'table review_batches',
    ]);
    // 删页面、删 key 时外键级联按索引找行
    for (const sql of ['DELETE FROM pages WHERE id = ?', 'DELETE FROM api_keys WHERE id = ?']) {
      const plan = (db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail);
      expect(plan.filter((d) => d.includes('review_batches')), sql).toEqual([expect.stringMatching(/^SEARCH review_batches USING (COVERING )?INDEX /)]);
    }
    expect(db.raw.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
    expect(db.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();

    const snap = new DatabaseSync(path.join(dir, snaps[0]!), { readOnly: true });
    expect(userVersion(snap)).toBe(3);
    expect(dump(snap)).toEqual(before);
    snap.close();
  });

  it('可以重复执行：对结构版本 4 的库再执行一遍迁移 4 的 SQL 不报错、数据不变；再启动不迁移、不留新快照', async () => {
    await seedV3();
    const db = new Db(file);
    const t = newProgram(db);
    const pageId = db.get<{ id: string }>('SELECT id FROM pages')!.id;
    const auth = sessionFor(t, db.get('SELECT * FROM users')!);
    expect((await handOver(t, auth, pageId, { version: 1, ids: ids([1]), answers: checklistAnswers([1, 2]) })).status).toBe(200);
    const migrated = dump(db.raw);
    db.exec(MIGRATIONS[3]!);
    db.tx(() => db.exec(MIGRATIONS[3]!));
    expect(dump(db.raw)).toEqual(migrated);
    const logs: string[] = [];
    expect(migrate(db, MIGRATIONS, (m) => logs.push(m))).toBe(LATEST);
    expect(logs).toEqual([]);
    expect(snapshots()).toHaveLength(1);
    expect(dump(db.raw)).toEqual(migrated);
    db.close();
  });

  it('回滚：迁移 1–3 的程序打开结构版本 4 的库只打警告、不改库、不留快照', async () => {
    await seedV3();
    let db = new Db(file);
    newProgram(db);
    db.close();
    db = new Db(file);
    const before = dump(db.raw);
    const logs: string[] = [];
    expect(migrate(db, V3, (m) => logs.push(m))).toBe(LATEST);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('警告');
    expect(dump(db.raw)).toEqual(before);
    expect(snapshots()).toHaveLength(1);
    db.close();
  });
});

describe('回滚期间旧程序整页提交并被取走，再升级回来', () => {
  it('补数把这一版没取走的批次补标取走（取走的 key 和时间照整页那一行），Agent 不会再收到一次；补数只改符合条件的行，重复执行不再改', async () => {
    let db = new Db(file);
    let t = newProgram(db);
    const { auth, key, pageId } = await seed(t);
    // 另一个页面：先交的几题还没取走、没有整页结论，补数不能碰它
    const otherId = (await publish(t, key.secret, checklistMd().replace(`slug: ${CHECKLIST_SLUG}`, 'slug: other'))).page.id as string;
    expect((await handOver(t, auth, otherId, { version: 1, ids: ids([1]), answers: checklistAnswers([1]) })).status).toBe(200);
    // 新程序里：第 1 批交了并被取走，第 2 批交了还没取走
    const all = checklistAnswers([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect((await handOver(t, auth, pageId, { version: 1, ids: ids([1, 2]), answers: all })).status).toBe(200);
    expect((await call(agentRequest(t, key.secret, 'GET', `/api/v1/pages/${CHECKLIST_SLUG}/review`))).body.review.batch).toBe(1);
    expect((await handOver(t, auth, pageId, { version: 1, ids: ids([3]), answers: all })).status).toBe(200);
    db.close();

    // 回滚到上一版：它不知道分批，机主在旧前端上整页同意，Agent 取走（拿到全部 9 题）
    db = new Db(file);
    expect(migrate(db, V3, () => {})).toBe(LATEST);
    const at = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();
    const reviewId = db.get<{ id: string }>('SELECT id FROM reviews WHERE page_id = ? AND version = 1', pageId)!.id;
    db.run(OLD.submit, 'approve', '其余照推荐', JSON.stringify(all), at(5), at(5), pageId, 1);
    db.run(OLD.submitPage, at(5), pageId);
    db.run(OLD.collectReview, at(6), key.id, 'old-agent', reviewId);
    db.run(OLD.collectPage, at(6), pageId, 1);
    db.close();

    // 再升级回来：补数补标第 2 批
    db = new Db(file);
    const logs: string[] = [];
    t = newProgram(db, logs);
    expect(logs).toEqual(['补数：更新了 1 行迁移新增的列']);
    const rows = db.all<ReviewBatchRow>('SELECT * FROM review_batches WHERE page_id = ? ORDER BY seq', pageId);
    expect(rows.map((r) => [r.seq, r.collected_at === null ? null : r.collected_by_key_name])).toEqual([
      [1, 'claude-code'],
      [2, 'old-agent'],
    ]);
    expect(rows[1]!.collected_at).toBe(at(6));
    expect(db.get<ReviewBatchRow>('SELECT * FROM review_batches WHERE page_id = ?', otherId)!.collected_at).toBeNull();

    // Agent：页面是已被取走，status=reviewed 扫不到它（另一个页面还在）；取结果只是把上次的再给一遍
    const list = await call(agentRequest(t, key.secret, 'GET', '/api/v1/pages?status=reviewed'));
    expect(list.body.items.map((p: { slug: string }) => p.slug)).toEqual(['other']);
    const s = await call(agentRequest(t, key.secret, 'GET', `/api/v1/pages/${CHECKLIST_SLUG}`));
    expect(s.body.page.status).toBe('collected');
    const again = await call(agentRequest(t, key.secret, 'GET', `/api/v1/pages/${CHECKLIST_SLUG}/review`));
    expect(again.body).toMatchObject({ status: 'collected', review: { verdict: 'approve', collected_at: at(6) } });

    // 再启动一次：补数没有要改的
    const before = dump(db.raw);
    db.close();
    db = new Db(file);
    const second: string[] = [];
    expect(migrate(db, MIGRATIONS, (m) => second.push(m))).toBe(LATEST);
    expect(second).toEqual([]);
    expect(dump(db.raw)).toEqual(before);
    db.close();
  });
});
