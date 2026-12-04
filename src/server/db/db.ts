import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { MIGRATIONS, REPAIRS } from './schema';

export type SqlParam = SQLInputValue;
/** 位置参数，或者一个命名参数对象（SQL 里写 :name / $name / @name）。布尔值要先转成 0/1。 */
export type SqlParams = SqlParam[] | [Record<string, SqlParam>];

/**
 * node:sqlite 的薄封装：缓存 prepared statement，提供 get/all/run/tx。
 * 所有业务代码都通过它访问数据库，不直接拿 DatabaseSync。
 */
export class Db {
  readonly raw: DatabaseSync;
  /** 数据库文件路径；内存库为 ':memory:'。 */
  readonly filename: string;
  private readonly statements = new Map<string, StatementSync>();
  private txDepth = 0;

  constructor(filename: string) {
    this.filename = filename;
    if (filename !== ':memory:') {
      fs.mkdirSync(path.dirname(filename), { recursive: true });
    }
    this.raw = new DatabaseSync(filename, { enableForeignKeyConstraints: true });
    if (filename !== ':memory:') {
      this.raw.exec('PRAGMA journal_mode = WAL');
      this.raw.exec('PRAGMA synchronous = NORMAL');
    }
    this.raw.exec('PRAGMA busy_timeout = 5000');
    this.raw.exec('PRAGMA foreign_keys = ON');
  }

  private stmt(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.statements.set(sql, s);
    }
    return s;
  }

  get<T>(sql: string, ...params: SqlParams): T | undefined {
    return this.stmt(sql).get(...(params as SqlParam[])) as T | undefined;
  }

  all<T>(sql: string, ...params: SqlParams): T[] {
    return this.stmt(sql).all(...(params as SqlParam[])) as T[];
  }

  run(sql: string, ...params: SqlParams): { changes: number } {
    const r = this.stmt(sql).run(...(params as SqlParam[]));
    return { changes: Number(r.changes) };
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  /** 事务。可以嵌套（内层用 SAVEPOINT）。fn 抛错时整体回滚。fn 必须是同步的。 */
  tx<T>(fn: () => T): T {
    const depth = this.txDepth;
    const sp = `sp_${depth}`;
    this.raw.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    this.txDepth++;
    try {
      const result = fn();
      if (result instanceof Promise) {
        throw new Error('Db.tx 的回调必须是同步函数');
      }
      this.raw.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
      return result;
    } catch (err) {
      this.raw.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw err;
    } finally {
      this.txDepth--;
    }
  }

  close(): void {
    this.statements.clear();
    this.raw.close();
  }
}

/**
 * 执行还没跑过的迁移，版本号记在 PRAGMA user_version；然后执行适用于这个版本的补数（REPAIRS）。
 * 已有数据的文件库在迁移前先用 VACUUM INTO 在同目录留一份快照（<库名>.pre-v<新版本>-<时间>.db），
 * 回滚到旧版本程序时用它恢复。库的版本比程序新（回滚到了旧程序）时只打警告，不做任何改动。
 */
export function migrate(db: Db, migrations: string[] = MIGRATIONS, log: (msg: string) => void = console.log): number {
  const row = db.get<{ user_version: number }>('PRAGMA user_version');
  const current = row?.user_version ?? 0;
  if (current > migrations.length) {
    log(`警告：数据库结构版本 ${current} 比当前程序认识的 ${migrations.length} 新，可能是回滚到了旧版本；如有问题请用迁移前的快照恢复。`);
    return current;
  }
  if (current > 0 && current < migrations.length && db.filename !== ':memory:') {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const base = path.basename(db.filename).replace(/\.db$/, '');
    const snapshot = path.join(path.dirname(db.filename), `${base}.pre-v${current + 1}-${stamp}.db`);
    db.exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
    log(`迁移前已保存快照 ${snapshot}`);
  }
  for (let i = current; i < migrations.length; i++) {
    db.tx(() => {
      db.exec(migrations[i]!);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
  // 补数依赖的那条迁移必须就是 MIGRATIONS 里的那条（测试会传自己的迁移列表，这时不补）
  const repairs = REPAIRS.filter((r) => r.since <= migrations.length && migrations[r.since - 1] === MIGRATIONS[r.since - 1]);
  const changed = db.tx(() => repairs.reduce((n, r) => n + db.run(r.sql).changes, 0));
  if (changed > 0 && current === migrations.length) log(`补数：更新了 ${changed} 行迁移新增的列`);
  return migrations.length;
}

export function openDb(filename: string): Db {
  const db = new Db(filename);
  migrate(db);
  return db;
}
