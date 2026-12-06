/**
 * 运维命令行（子项 I）。打包后在容器里执行：
 *   node dist/server/cli.js backup [--dir <目录>] [--keep <N>]
 *   node dist/server/cli.js reset-password <用户名>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from './config';
import { Db } from './db/db';
import { resetPassword } from './accounts/reset-password';

/** 快照文件名：agent-briefing-<UTC 时间戳>.db。保留策略只认这个格式，其他文件一律不动。 */
export const SNAPSHOT_RE = /^agent-briefing-\d{8}T\d{6}Z\.db$/;
/** VACUUM INTO 的临时文件。超过一小时还在，说明那次备份被中断了（例如部署时容器被停掉）。 */
export const PARTIAL_RE = /^agent-briefing-\d{8}T\d{6}Z\.db\.partial$/;
const PARTIAL_MAX_AGE_MS = 60 * 60 * 1000;
export const DEFAULT_KEEP = 7;
const MAX_KEEP = 1000;

const USAGE = `用法：
  node dist/server/cli.js backup [--dir <目录>] [--keep <N>]
  node dist/server/cli.js reset-password <用户名>

  backup  用 SQLite 的 VACUUM INTO 生成快照 agent-briefing-<UTC 时间戳>.db，
          对快照做 PRAGMA quick_check，然后只保留最新 N 份。
          --dir   快照目录，默认 $DATA_DIR/backups
          --keep  保留份数（1–${MAX_KEEP}），默认 ${DEFAULT_KEEP}

  reset-password
          把这个用户（管理员或普通用户，用户名不区分大小写）的密码换成随机临时密码，
          临时密码只在这次的输出里显示一次；同时让这个用户的全部登录失效。
          用户名以 - 开头时写成 reset-password -- <用户名>`;

/** 例如 2026-12-04T03:00:00.123Z → agent-briefing-20261204T030000Z.db */
export function snapshotName(now: Date): string {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  return `agent-briefing-${stamp}.db`;
}

export interface BackupOptions {
  dbPath: string;
  dir: string;
  keep: number;
  now?: Date;
}

export interface BackupResult {
  file: string;
  bytes: number;
  kept: string[];
  removed: string[];
  /** 本次清理掉的中断残留（.partial 文件）。 */
  stalePartials: string[];
}

/** 只读打开快照做 quick_check，返回 null 表示通过，否则返回问题描述。 */
function quickCheck(file: string): string | null {
  const snapshot = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = snapshot.prepare('PRAGMA quick_check').all() as Array<Record<string, unknown>>;
    const messages = rows.map((row) => String(Object.values(row)[0]));
    return messages.length === 1 && messages[0] === 'ok' ? null : messages.join('; ');
  } finally {
    snapshot.close();
  }
}

/** 按文件名（时间戳）从新到旧排序，只保留最新 keep 份。只处理符合命名规则的普通文件。 */
export function pruneSnapshots(dir: string, keep: number): { kept: string[]; removed: string[] } {
  const names = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && SNAPSHOT_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const kept = names.slice(0, keep);
  const removed = names.slice(keep);
  for (const name of removed) fs.unlinkSync(path.join(dir, name));
  return { kept, removed };
}

/** 删除超过一小时的 .partial 残留，只处理符合命名规则的普通文件。 */
export function cleanStalePartials(dir: string, now: Date): string[] {
  const removed: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !PARTIAL_RE.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (now.getTime() - fs.statSync(file).mtimeMs > PARTIAL_MAX_AGE_MS) {
      fs.unlinkSync(file);
      removed.push(entry.name);
    }
  }
  return removed.sort();
}

/**
 * 生成一份快照：先 VACUUM INTO 到 .partial 临时文件，quick_check 通过后再改成正式文件名，
 * 中途失败不会留下看起来像快照的半成品，也不会挤掉旧快照。
 */
export function runBackup(options: BackupOptions): BackupResult {
  const { dbPath, dir, keep } = options;
  if (!Number.isInteger(keep) || keep < 1 || keep > MAX_KEEP) {
    throw new Error(`保留份数必须是 1–${MAX_KEEP} 的整数：${keep}`);
  }
  if (dbPath === ':memory:' || !fs.existsSync(dbPath)) {
    throw new Error(`数据库文件不存在：${dbPath}`);
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = options.now ?? new Date();
  const stalePartials = cleanStalePartials(dir, now);
  const target = path.join(dir, snapshotName(now));
  if (fs.existsSync(target)) throw new Error(`快照文件已存在：${target}`);
  const partial = `${target}.partial`;
  if (fs.existsSync(partial)) throw new Error(`另一个备份正在写同名的临时文件：${partial}`);

  try {
    const db = new Db(dbPath);
    try {
      db.run('VACUUM INTO ?', partial);
    } finally {
      db.close();
    }
    // 快照里有密码哈希等数据，只给属主读写
    fs.chmodSync(partial, 0o600);
    const problem = quickCheck(partial);
    if (problem) throw new Error(`快照没有通过 quick_check：${problem}`);
    fs.renameSync(partial, target);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    throw err;
  }

  const bytes = fs.statSync(target).size;
  const { kept, removed } = pruneSnapshots(dir, keep);
  return { file: target, bytes, kept, removed, stalePartials };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * reset-password <用户名>。临时密码只经 out（标准输出）打印这一次，
 * 不经过 err、不写文件；用法错误、找不到用户、执行失败时都不打印密码。
 */
async function resetPasswordCommand(
  args: string[],
  env: NodeJS.ProcessEnv,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  let positionals: string[];
  try {
    ({ positionals } = parseArgs({ args, options: {}, strict: true, allowPositionals: true }));
  } catch (e) {
    err(`参数错误：${errorMessage(e)}`);
    err(USAGE);
    return 2;
  }
  const username = positionals[0]?.trim() ?? '';
  if (positionals.length !== 1 || !username) {
    err(positionals.length > 1 ? `只能指定一个用户名，收到了 ${positionals.length} 个` : '缺少用户名');
    err(USAGE);
    return 2;
  }

  let db: Db | undefined;
  try {
    const config = loadConfig(env);
    // 和 backup 一样：库文件不存在时报错，不建空库
    if (config.dbPath === ':memory:' || !fs.existsSync(config.dbPath)) {
      err(`数据库文件不存在：${config.dbPath}`);
      return 1;
    }
    // 不跑迁移：只读写第 1 版就有的 users、sessions 两张表；库结构由运行中的服务负责
    db = new Db(config.dbPath);
    if ((db.get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0) === 0) {
      err(`数据库还没有初始化：${config.dbPath}`);
      return 1;
    }
    const result = await resetPassword(db, username, new Date());
    if (!result) {
      err(`找不到用户名为 ${username} 的用户（用户名不区分大小写）。可以在管理后台「用户」列表里确认用户名。`);
      return 1;
    }
    out(`已重置 ${result.username}（${result.isAdmin ? '管理员' : '普通用户'}）的密码。`);
    out(`临时密码（只显示这一次）：${result.password}`);
    out(`已让这个用户的 ${result.sessionsRevoked} 个登录会话失效，所有设备都要重新登录。`);
    if (result.disabled) out('注意：这个用户已停用，重置后仍不能登录。');
    out('用临时密码登录后，请到「用户设置」的「修改密码」里改成自己的密码。');
    return 0;
  } catch (e) {
    err(`重置失败：${errorMessage(e)}`);
    return 1;
  } finally {
    db?.close();
  }
}

/** 命令行入口，返回退出码：0 成功，1 执行失败，2 用法错误。 */
export async function main(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'help' || command === '--help' || command === '-h') {
    out(USAGE);
    return 0;
  }
  if (command === 'reset-password') return resetPasswordCommand(rest, env, out, err);
  if (command !== 'backup') {
    err(command ? `未知命令：${command}` : '缺少命令');
    err(USAGE);
    return 2;
  }

  let values: { dir?: string; keep?: string };
  try {
    ({ values } = parseArgs({
      args: rest,
      options: { dir: { type: 'string' }, keep: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    err(`参数错误：${errorMessage(e)}`);
    err(USAGE);
    return 2;
  }

  let keep = DEFAULT_KEEP;
  if (values.keep !== undefined) {
    keep = /^\d+$/.test(values.keep) ? Number(values.keep) : NaN;
    if (!Number.isInteger(keep) || keep < 1 || keep > MAX_KEEP) {
      err(`--keep 必须是 1–${MAX_KEEP} 的整数：${values.keep}`);
      return 2;
    }
  }
  if (values.dir !== undefined && values.dir.trim() === '') {
    err('--dir 不能为空');
    return 2;
  }

  try {
    const config = loadConfig(env);
    const dir = path.resolve(values.dir ?? path.join(config.dataDir, 'backups'));
    const result = runBackup({ dbPath: config.dbPath, dir, keep });
    if (result.stalePartials.length > 0) {
      out(`清理了上次中断留下的临时文件：${result.stalePartials.join('、')}`);
    }
    out(`已生成快照：${result.file}（${result.bytes} 字节，quick_check 通过）`);
    const removed = result.removed.length > 0 ? `：${result.removed.join('、')}` : '';
    out(`目录里现有 ${result.kept.length} 份快照（最多保留 ${keep} 份），本次删除 ${result.removed.length} 份${removed}`);
    return 0;
  } catch (e) {
    err(`备份失败：${errorMessage(e)}`);
    return 1;
  }
}

/** 只有被 node 直接执行时才跑命令；被测试 import 时不执行。 */
function isEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
