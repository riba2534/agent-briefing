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

  /** 在事务里跑完 fn，然后整个退掉，返回它的结果：只校验（dry_run）和真写走同一段代码，库里什么都不留。 */
  rehearse<T>(fn: () => T): T {
    const undo: { result?: T } = {};
    try {
      this.tx(() => {
        undo.result = fn();
        throw undo;
      });
    } catch (err) {
      if (err !== undo) throw err;
    }
    return undo.result as T;
  }

  close(): void {
    this.statements.clear();
    this.raw.close();
  }
}

/** 只读打开库文件做 quick_check：null 表示通过，否则返回问题描述。 */
export function quickCheck(file: string): string | null {
  const snap = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = snap.prepare('PRAGMA quick_check').all() as Array<Record<string, unknown>>;
    const messages = rows.map((row) => String(Object.values(row)[0]));
    return messages.length === 1 && messages[0] === 'ok' ? null : messages.join('; ');
  } finally {
    snap.close();
  }
}

/**
 * 确认迁移前的快照完好：用单独的只读连接打开，quick_check 全部通过，结构版本等于迁移前的版本。不通过时抛错。
 */
export function checkSnapshot(file: string, expectedVersion: number): void {
  const problem = quickCheck(file);
  if (problem) throw new Error(`quick_check 没有通过：${problem}`);
  const snap = new DatabaseSync(file, { readOnly: true });
  try {
    const version = (snap.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (version !== expectedVersion) throw new Error(`结构版本是 ${version}，应该是 ${expectedVersion}`);
  } finally {
    snap.close();
  }
}

/**
 * 把库存成一份快照（每日备份和迁移前的快照共用）：先 VACUUM INTO 到临时文件 tmp，权限改成只给属主读写
 * （快照里有密码哈希），check 通过后再改成正式文件名 target。失败时删掉临时文件并抛错，
 * 所以正式文件名的快照一定是校验过的完整文件。tmp 由调用方先确认不存在或已清掉（VACUUM INTO 要求目标为空）。
 */
export function vacuumSnapshot(db: Db, target: string, tmp: string, check: (file: string) => void): void {
  try {
    // 先建一个只给属主读写的空文件再写进去（VACUUM INTO 接受空的目标文件）：写的过程中被杀掉，留下的半截文件也不是谁都能读；
    // wx：同名文件已经存在时报错，不会两个进程写同一个
    fs.closeSync(fs.openSync(tmp, 'wx', 0o600));
    db.run('VACUUM INTO ?', tmp);
    fs.chmodSync(tmp, 0o600);
    check(tmp);
    fs.renameSync(tmp, target);
  } catch (err) {
    removeTemp(tmp);
    throw err;
  }
}

/** 删掉快照的临时文件和 VACUUM INTO 中途失败时 SQLite 留下的回滚日志（<临时文件>-journal）。 */
function removeTemp(tmp: string): void {
  fs.rmSync(tmp, { force: true });
  fs.rmSync(`${tmp}-journal`, { force: true });
}

/**
 * 迁移前的快照（<库名>.pre-v<新版本>-<时间>.db，临时文件名加 .tmp）。没保存成功时抛错，调用方不再迁移
 * （启动失败，部署脚本自动回滚）。
 */
function saveSnapshot(db: Db, current: number, log: (msg: string) => void, check: typeof checkSnapshot): void {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const base = path.basename(db.filename).replace(/\.db$/, '');
  const snapshot = path.join(path.dirname(db.filename), `${base}.pre-v${current + 1}-${stamp}.db`);
  // 临时文件名不带时间：上次写到一半被杀掉（例如部署时健康检查超时）留下的，这次启动能找到并删掉
  const tmp = path.join(path.dirname(db.filename), `${base}.pre-v${current + 1}.db.tmp`);
  try {
    removeTemp(tmp);
    vacuumSnapshot(db, snapshot, tmp, (file) => check(file, current));
  } catch (err) {
    throw new Error(`迁移前的快照没有保存成功，没有迁移（库仍是结构版本 ${current}）：${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
  log(`迁移前已保存快照 ${snapshot}`);
}

/**
 * 执行还没跑过的迁移，版本号记在 PRAGMA user_version；然后执行 since 不超过这个版本的补数（repairs）。
 * 已有数据的文件库在迁移前先用 VACUUM INTO 在同目录留一份快照（<库名>.pre-v<新版本>-<时间>.db，见 saveSnapshot），
 * 回滚到旧版本程序时用它恢复；快照没有保存成功时抛错，不迁移。库的版本比程序新（回滚到了旧程序）时只打警告，不做任何改动。
 * 传自己的迁移列表时（测试），补数要和它配套，不配套的传 []。check 是快照的校验，测试里可以换掉。
 */
export function migrate(
  db: Db,
  migrations: string[] = MIGRATIONS,
  log: (msg: string) => void = console.log,
  repairs: typeof REPAIRS = REPAIRS,
  check: typeof checkSnapshot = checkSnapshot,
): number {
  const row = db.get<{ user_version: number }>('PRAGMA user_version');
  const current = row?.user_version ?? 0;
  if (current > migrations.length) {
    log(`警告：数据库结构版本 ${current} 比当前程序认识的 ${migrations.length} 新，可能是回滚到了旧版本；如有问题请用迁移前的快照恢复。`);
    return current;
  }
  if (current > 0 && current < migrations.length && db.filename !== ':memory:') {
    saveSnapshot(db, current, log, check);
  }
  for (let i = current; i < migrations.length; i++) {
    db.tx(() => {
      db.exec(migrations[i]!);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
  const due = repairs.filter((r) => r.since <= migrations.length);
  const changed = db.tx(() => due.reduce((n, r) => n + db.run(r.sql).changes, 0));
  if (changed > 0 && current === migrations.length) log(`补数：更新了 ${changed} 行迁移新增的列`);
  return migrations.length;
}

export function openDb(filename: string): Db {
  const db = new Db(filename);
  migrate(db);
  return db;
}
