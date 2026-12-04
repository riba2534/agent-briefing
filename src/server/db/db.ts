import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { MIGRATIONS } from './schema';

export type SqlParam = SQLInputValue;
/** 位置参数，或者一个命名参数对象（SQL 里写 :name / $name / @name）。布尔值要先转成 0/1。 */
export type SqlParams = SqlParam[] | [Record<string, SqlParam>];

/**
 * node:sqlite 的薄封装：缓存 prepared statement，提供 get/all/run/tx。
 * 所有业务代码都通过它访问数据库，不直接拿 DatabaseSync。
 */
export class Db {
  readonly raw: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private txDepth = 0;

  constructor(filename: string) {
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

/** 执行还没跑过的迁移，版本号记在 PRAGMA user_version。 */
export function migrate(db: Db): number {
  const row = db.get<{ user_version: number }>('PRAGMA user_version');
  const current = row?.user_version ?? 0;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.tx(() => {
      db.exec(MIGRATIONS[i]!);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
  return MIGRATIONS.length;
}

export function openDb(filename: string): Db {
  const db = new Db(filename);
  migrate(db);
  return db;
}
