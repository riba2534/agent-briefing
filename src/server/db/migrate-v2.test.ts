/**
 * 迁移 2 的升级测试：从上一版（main 3edb06b，只有迁移 1）的文件库升级。
 * 这次上线的硬要求：迁移只加新表新列、不改写已有数据，上一版程序能在迁移后的库上照常运行（回滚只换容器）。
 * 「上一版程序」读写库的 SQL 从 3edb06b 的源码原样照抄（OLD），不要跟着新代码改。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Db, migrate } from './db';
import { MIGRATIONS } from './schema';
import { createApp, createDeps } from '../app';
import { testConfig } from '../config';
import type { AppDeps } from '../context';
import { hashPassword } from '../auth/password';
import { sessionCookieName } from '../auth/session';
import type { InviteRow, UserRow } from '../auth/rows';
import { createInviteCode, inviteStatus } from '../accounts/invite-codes';
import { listUsers } from '../accounts/admin-users';
import { randomBase62, randomToken, sha256Hex } from '../lib/ids';
import { formatInviteCode } from '../../shared/invite-code';
import { webRequest, agentRequest, type TestContext } from '../test/helpers';

/** 上一版程序认识的迁移；新程序测到迁移 2 为止（以后再加迁移，这里仍然测 1 → 2）。 */
const V1 = MIGRATIONS.slice(0, 1);
const V2 = MIGRATIONS.slice(0, 2);
/** 3edb06b 发布的迁移 1 的 SHA-256。用 V1 建出来的库就是上一版的库，前提是迁移 1 一个字都没改。 */
const V1_SHA256 = '1454d28e02e3c556c77c1931ca721e081d630888b8e98db11f4639ccb6c348d2';

const PASSWORD = 'correct horse battery';
const NOW = new Date('2026-12-04T02:00:00.000Z');
const DAY_MS = 24 * 3600 * 1000;

/* ---------------- 上一版程序（main 3edb06b） ---------------- */

const OLD_INVITE_SELECT = `SELECT i.*, u.username AS used_by_username FROM invites i LEFT JOIN users u ON u.id = i.used_by`;

/** 3edb06b 里读写库的 SQL，原样照抄；注释是它在 3edb06b 里的文件。 */
const OLD = {
  // auth/users.ts
  findUserByUsername: 'SELECT * FROM users WHERE username_lower = ?',
  insertUser: `INSERT INTO users (id, username, username_lower, email, password_hash, is_admin, disabled_at, created_at, password_changed_at)
     VALUES (:id, :username, :username_lower, :email, :password_hash, :is_admin, :disabled_at, :created_at, :password_changed_at)`,
  countUsers: 'SELECT COUNT(*) AS n FROM users',
  // accounts/users.ts
  findInviteByToken: 'SELECT * FROM invites WHERE token_hash = ?',
  insertInvite: `INSERT INTO invites (id, token_hash, created_by, note, created_at, expires_at, used_at, used_by, revoked_at)
     VALUES (:id, :token_hash, :created_by, :note, :created_at, :expires_at, :used_at, :used_by, :revoked_at)`,
  listInvites: `${OLD_INVITE_SELECT} ORDER BY i.created_at DESC, i.rowid DESC`,
  getInvite: `${OLD_INVITE_SELECT} WHERE i.id = ?`,
  revokeInvite: 'UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
  useInvite: `UPDATE invites SET used_at = ?, used_by = ?
       WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
  changePassword: 'UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?',
  listUsers: 'SELECT * FROM users ORDER BY created_at ASC, rowid ASC',
  dropSession: 'DELETE FROM sessions WHERE id = ?',
  dropExpiredSessions: 'DELETE FROM sessions WHERE expires_at <= ?',
  // auth/session.ts
  insertSession: `INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at, last_seen_at, user_agent, ip)
     VALUES (:id, :user_id, :csrf_token, :created_at, :expires_at, :last_seen_at, :user_agent, :ip)`,
  findSession: 'SELECT * FROM sessions WHERE id = ?',
  sessionUser: 'SELECT * FROM users WHERE id = ? AND disabled_at IS NULL',
  touchSession: 'UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?',
  destroyOtherSessions: 'DELETE FROM sessions WHERE user_id = ? AND id != ?',
  // auth/api-keys.ts
  insertApiKey: `INSERT INTO api_keys (id, space_id, name, public_id, secret_hash, created_by, created_at, last_used_at, revoked_at)
       VALUES (:id, :space_id, :name, :public_id, :secret_hash, :created_by, :created_at, :last_used_at, :revoked_at)`,
  keyAuth: `SELECT k.* FROM api_keys k JOIN spaces s ON s.id = k.space_id JOIN users u ON u.id = s.owner_id
           WHERE k.public_id = ? AND u.disabled_at IS NULL`,
  touchKey: 'UPDATE api_keys SET last_used_at = ? WHERE id = ?',
  // pages/common.ts
  assertKeyActive: `SELECT k.revoked_at FROM api_keys k JOIN spaces s ON s.id = k.space_id JOIN users u ON u.id = s.owner_id
     WHERE k.id = ? AND k.space_id = ? AND u.disabled_at IS NULL`,
  // accounts/spaces.ts
  insertSpace: `INSERT INTO spaces (id, owner_id, name, description, created_at, updated_at)
     VALUES (:id, :owner_id, :name, :description, :created_at, :updated_at)`,
  deleteSpace: 'DELETE FROM spaces WHERE id = ?',
  revokeKey: 'UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
  // folders.ts
  insertFolder: `INSERT INTO folders (id, space_id, parent_id, name, path, path_lower, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  // pages/publish.ts
  insertPage: `INSERT INTO pages (id, space_id, folder_id, slug, title, summary, status, archived_at, current_version, created_by_key_id, created_at, updated_at)
       VALUES (:id, :space_id, :folder_id, :slug, :title, :summary, :status, :archived_at, :current_version, :created_by_key_id, :created_at, :updated_at)`,
  insertVersion: `INSERT INTO page_versions (page_id, version, source_md, content_hash, title, summary, decision_count, required_count, key_id, key_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  // pages/review.ts
  upsertReview: `INSERT INTO reviews (id, page_id, version, state, verdict, comment, answers, updated_at, submitted_at, collected_at, collected_by_key_id, collected_by_key_name)
     VALUES (:id, :page_id, :version, :state, :verdict, :comment, :answers, :updated_at, :submitted_at, :collected_at, :collected_by_key_id, :collected_by_key_name)
     ON CONFLICT(page_id, version) DO UPDATE SET
       state = excluded.state, verdict = excluded.verdict, comment = excluded.comment, answers = excluded.answers,
       updated_at = excluded.updated_at, submitted_at = excluded.submitted_at`,
  // pages/annotations.ts
  insertAnnotation: `INSERT INTO annotations (id, page_id, version, anchor, kind, body, status, agent_reply, agent_reply_version, created_at, updated_at)
       VALUES (:id, :page_id, :version, :anchor, :kind, :body, :status, :agent_reply, :agent_reply_version, :created_at, :updated_at)`,
  // pages/idempotency.ts
  saveIdempotent: `INSERT OR REPLACE INTO idempotency_keys (key_id, idem_key, request_hash, status_code, response, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  // pages/result.ts
  collectReview: `UPDATE reviews SET collected_at = ?, collected_by_key_id = ?, collected_by_key_name = ?
         WHERE id = ? AND state = 'submitted' AND collected_at IS NULL`,
  collectPage: `UPDATE pages SET status = 'collected', updated_at = ?
         WHERE id = ? AND current_version = ? AND status != 'collected'`,
} as const;

/** 上一版的邀请行（没有迁移 2 的列）。 */
type OldInviteRow = Pick<InviteRow, 'id' | 'token_hash' | 'created_by' | 'note' | 'created_at' | 'expires_at' | 'used_at' | 'used_by' | 'revoked_at'>;

/** 3edb06b accounts/dto.ts 的 inviteStatus，原样照抄：上一版程序怎么看一条邀请。 */
function oldInviteStatus(row: Pick<OldInviteRow, 'used_at' | 'revoked_at' | 'expires_at'>, now: Date): string {
  if (row.used_at) return 'used';
  if (row.revoked_at) return 'revoked';
  if (new Date(row.expires_at).getTime() <= now.getTime()) return 'expired';
  return 'active';
}

/** 上一版的用户行。 */
function oldUser(id: string, username: string, passwordHash: string, createdAt: string, extra: Partial<UserRow> = {}) {
  return {
    id,
    username,
    username_lower: username.toLowerCase(),
    email: null,
    password_hash: passwordHash,
    is_admin: 0,
    disabled_at: null,
    created_at: createdAt,
    password_changed_at: createdAt,
    ...extra,
  };
}

function oldInvite(id: string, token: string, createdAt: string, extra: Partial<OldInviteRow> = {}): OldInviteRow {
  return {
    id,
    token_hash: sha256Hex(token),
    created_by: 'us_root',
    note: '',
    created_at: createdAt,
    expires_at: new Date(new Date(createdAt).getTime() + 7 * DAY_MS).toISOString(),
    used_at: null,
    used_by: null,
    revoked_at: null,
    ...extra,
  };
}

/** 上一版的注册：同一个事务里建用户、标记邀请已用。 */
function oldRegister(db: Db, inviteId: string, user: ReturnType<typeof oldUser>): void {
  db.tx(() => {
    db.run(OLD.insertUser, { ...user });
    const used = db.run(OLD.useInvite, user.created_at, user.id, inviteId, user.created_at);
    if (used.changes !== 1) throw new Error(`邀请 ${inviteId} 不能用`);
  });
}

/* ---------------- 上一版的库 ---------------- */

interface Seed {
  tokens: { alice: string; bob: string; unused: string; revoked: string; expired: string };
  sessions: { root: string; alice: string; bob: string };
  keys: { alice: string; aliceRevoked: string; root: string; bob: string };
}

let passwordHash = '';

function apiKey(publicId: string): string {
  return `abk_${publicId}_${randomBase62(43)}`;
}

/**
 * 用迁移 1 建一份上一版的文件库，按上一版的写法往每张表里插有代表性的数据：
 * 管理员和用邀请注册的用户（含停用的）、会话（含过期的）、邀请（已用 / 未用 / 已撤销 / 已过期）、
 * 空间、两级目录、key（含已吊销的）、页面（含归档、无 slug）、多个版本、批阅（草稿 / 已提交 / 已取走）、批注、幂等键。
 */
function seedV1(file: string): Seed {
  const db = new Db(file);
  expect(migrate(db, V1, () => {})).toBe(1);
  const tokens = { alice: randomToken(), bob: randomToken(), unused: randomToken(), revoked: randomToken(), expired: randomToken() };
  const sessions = { root: randomToken(), alice: randomToken(), bob: randomToken() };
  const keys = { alice: apiKey('a1b2c3d4'), aliceRevoked: apiKey('e5f6g7h8'), root: apiKey('k9m2n3p4'), bob: apiKey('q5r6s7t8') };

  // 用户和邀请
  db.run(OLD.insertUser, {
    ...oldUser('us_root', 'root', passwordHash, '2026-11-01T00:00:00.000Z', { email: 'root@briefing.example.com', is_admin: 1 }),
  });
  db.run(OLD.insertInvite, { ...oldInvite('iv_alice', tokens.alice, '2026-11-02T00:00:00.000Z', { note: '给 Alice' }) });
  oldRegister(db, 'iv_alice', oldUser('us_alice', 'Alice', passwordHash, '2026-11-02T08:00:00.000Z'));
  db.run(OLD.insertInvite, { ...oldInvite('iv_bob', tokens.bob, '2026-11-03T00:00:00.000Z') });
  oldRegister(db, 'iv_bob', oldUser('us_bob', 'bob', passwordHash, '2026-11-03T09:00:00.000Z', { email: 'bob@briefing.example.com' }));
  db.run("UPDATE users SET disabled_at = '2026-11-20T00:00:00.000Z' WHERE id = 'us_bob'");
  db.run(OLD.insertInvite, { ...oldInvite('iv_expired', tokens.expired, '2026-11-05T00:00:00.000Z', { note: '没人用，过期了' }) });
  db.run(OLD.insertInvite, { ...oldInvite('iv_revoked', tokens.revoked, '2026-12-01T00:00:00.000Z', { note: '发错了' }) });
  expect(db.run(OLD.revokeInvite, '2026-12-01T06:00:00.000Z', 'iv_revoked').changes).toBe(1);
  db.run(OLD.insertInvite, { ...oldInvite('iv_unused', tokens.unused, '2026-12-02T00:00:00.000Z', { note: `给"小王"的 'invite'` }) });
  db.tx(() => {
    db.run(OLD.changePassword, passwordHash, '2026-11-10T00:00:00.000Z', 'us_alice');
  });

  // 会话
  const session = (token: string, userId: string, createdAt: string, ttlDays: number, ua: string | null, ip: string | null) => ({
    id: sha256Hex(token),
    user_id: userId,
    csrf_token: randomToken(),
    created_at: createdAt,
    expires_at: new Date(new Date(createdAt).getTime() + ttlDays * DAY_MS).toISOString(),
    last_seen_at: createdAt,
    user_agent: ua,
    ip,
  });
  db.run(OLD.insertSession, { ...session(sessions.root, 'us_root', '2026-12-01T00:00:00.000Z', 30, 'Mozilla/5.0', '203.0.113.7') });
  db.run(OLD.insertSession, { ...session(sessions.alice, 'us_alice', '2026-12-03T00:00:00.000Z', 30, null, null) });
  db.run(OLD.insertSession, { ...session(sessions.bob, 'us_bob', '2026-11-03T09:00:00.000Z', 30, 'curl/8', '2001:db8::1') });

  // 空间、目录、key
  const space = (id: string, owner: string, name: string, description: string, at: string) => ({
    id,
    owner_id: owner,
    name,
    description,
    created_at: at,
    updated_at: at,
  });
  db.run(OLD.insertSpace, { ...space('sp_alice', 'us_alice', '基础设施', '备份与监控', '2026-11-02T09:00:00.000Z') });
  db.run(OLD.insertSpace, { ...space('sp_root', 'us_root', 'Ops', '', '2026-11-01T01:00:00.000Z') });
  db.run(OLD.insertSpace, { ...space('sp_bob', 'us_bob', '旧空间', '', '2026-11-03T10:00:00.000Z') });
  db.run(OLD.insertFolder, 'fd_infra', 'sp_alice', null, '基础设施', '/基础设施', '/基础设施', '2026-11-02T10:00:00.000Z');
  db.run(OLD.insertFolder, 'fd_backup', 'sp_alice', 'fd_infra', '备份', '/基础设施/备份', '/基础设施/备份', '2026-11-02T10:00:00.000Z');
  db.run(OLD.insertFolder, 'fd_ops', 'sp_root', null, 'Daily', '/Daily', '/daily', '2026-11-01T02:00:00.000Z');
  const key = (id: string, spaceId: string, name: string, secret: string, createdBy: string, at: string, lastUsed: string | null) => ({
    id,
    space_id: spaceId,
    name,
    public_id: /^abk_([0-9a-z]{8})_/.exec(secret)![1]!,
    secret_hash: sha256Hex(secret),
    created_by: createdBy,
    created_at: at,
    last_used_at: lastUsed,
    revoked_at: null,
  });
  db.run(OLD.insertApiKey, { ...key('ak_alice', 'sp_alice', 'claude-code', keys.alice, 'us_alice', '2026-11-02T10:00:00.000Z', '2026-11-25T00:00:00.000Z') });
  db.run(OLD.insertApiKey, { ...key('ak_alice_old', 'sp_alice', 'old-agent', keys.aliceRevoked, 'us_alice', '2026-11-02T10:00:00.000Z', null) });
  expect(db.run(OLD.revokeKey, '2026-11-20T00:00:00.000Z', 'ak_alice_old').changes).toBe(1);
  db.run(OLD.insertApiKey, { ...key('ak_root', 'sp_root', 'ops-bot', keys.root, 'us_root', '2026-11-01T02:00:00.000Z', null) });
  db.run(OLD.insertApiKey, { ...key('ak_bob', 'sp_bob', 'bob-agent', keys.bob, 'us_bob', '2026-11-03T10:00:00.000Z', null) });

  // 页面、版本、批阅、批注、幂等键
  const page = (id: string, spaceId: string, folderId: string | null, slug: string | null, keyId: string, at: string, extra: object) => ({
    id,
    space_id: spaceId,
    folder_id: folderId,
    slug,
    title: '数据库每日备份方案',
    summary: '给两个服务的 SQLite 数据库加每日自动备份。',
    status: 'pending',
    archived_at: null,
    current_version: 1,
    created_by_key_id: keyId,
    created_at: at,
    updated_at: at,
    ...extra,
  });
  const md = (v: number) => `---\ntitle: 数据库每日备份方案\nsummary: 第 ${v} 版\n---\n\n## 背景\n目前没有任何备份。\n`;
  const version = (pageId: string, v: number, keyId: string, keyName: string, at: string) => [
    pageId,
    v,
    md(v),
    sha256Hex(md(v)),
    '数据库每日备份方案',
    `第 ${v} 版`,
    2,
    1,
    keyId,
    keyName,
    at,
  ];
  db.run(OLD.insertPage, { ...page('pg_backup', 'sp_alice', 'fd_backup', 'db-daily-backup', 'ak_alice', '2026-11-05T00:00:00.000Z', {}) });
  db.run(OLD.insertVersion, ...version('pg_backup', 1, 'ak_alice', 'claude-code', '2026-11-05T00:00:00.000Z'));
  db.run(OLD.insertVersion, ...version('pg_backup', 2, 'ak_alice', 'claude-code', '2026-11-12T00:00:00.000Z'));
  db.run("UPDATE pages SET current_version = 2, summary = '第 2 版', updated_at = '2026-11-12T00:00:00.000Z' WHERE id = 'pg_backup'");
  db.run(OLD.insertPage, {
    ...page('pg_draft', 'sp_alice', null, null, 'ak_alice_old', '2026-11-06T00:00:00.000Z', { archived_at: '2026-11-15T00:00:00.000Z' }),
  });
  db.run(OLD.insertVersion, ...version('pg_draft', 1, 'ak_alice_old', 'old-agent', '2026-11-06T00:00:00.000Z'));
  db.run(OLD.insertPage, { ...page('pg_root', 'sp_root', 'fd_ops', 'ops-review', 'ak_root', '2026-11-07T00:00:00.000Z', { status: 'reviewed' }) });
  db.run(OLD.insertVersion, ...version('pg_root', 1, 'ak_root', 'ops-bot', '2026-11-07T00:00:00.000Z'));

  const review = (id: string, pageId: string, v: number, state: string, verdict: string | null, at: string, comment = '') => ({
    id,
    page_id: pageId,
    version: v,
    state,
    verdict,
    comment,
    answers: JSON.stringify({ storage: { selected: ['s3'], other: null, text: null, note: null } }),
    updated_at: at,
    submitted_at: state === 'submitted' ? at : null,
    collected_at: null,
    collected_by_key_id: null,
    collected_by_key_name: null,
  });
  db.run(OLD.upsertReview, { ...review('rv_backup_1', 'pg_backup', 1, 'submitted', 'revise', '2026-11-10T00:00:00.000Z', '先补恢复演练') });
  db.run(OLD.collectReview, '2026-11-10T01:00:00.000Z', 'ak_alice', 'claude-code', 'rv_backup_1');
  db.run(OLD.upsertReview, { ...review('rv_backup_2', 'pg_backup', 2, 'submitted', 'approve', '2026-11-25T00:00:00.000Z') });
  db.run(OLD.collectReview, '2026-11-25T01:00:00.000Z', 'ak_alice', 'claude-code', 'rv_backup_2');
  db.run(OLD.collectPage, '2026-11-25T01:00:00.000Z', 'pg_backup', 2);
  db.run(OLD.upsertReview, { ...review('rv_draft', 'pg_draft', 1, 'draft', null, '2026-11-07T00:00:00.000Z') });
  db.run(OLD.upsertReview, { ...review('rv_root', 'pg_root', 1, 'submitted', 'approve', '2026-11-08T00:00:00.000Z') });

  const annotation = (id: string, v: number, kind: string, body: string, status: string, reply: string | null, at: string) => ({
    id,
    page_id: 'pg_backup',
    version: v,
    anchor: JSON.stringify({ type: 'block', block: 'b-1', section: '背景' }),
    kind,
    body,
    status,
    agent_reply: reply,
    agent_reply_version: reply ? 2 : null,
    created_at: at,
    updated_at: at,
  });
  db.run(OLD.insertAnnotation, { ...annotation('an_1', 1, 'change_request', 'Caddy 的配置也一起备份。', 'resolved', '第 2 版已加上', '2026-11-10T00:00:00.000Z') });
  db.run(OLD.insertAnnotation, { ...annotation('an_2', 2, 'question', '凭据怎么轮换？\n<script>alert(1)</script>', 'open', null, '2026-11-25T00:00:00.000Z') });
  db.run(OLD.saveIdempotent, 'ak_alice', 'idem-0001', sha256Hex('request'), 201, JSON.stringify({ page: { id: 'pg_draft' } }), '2026-11-25T00:00:00.000Z');

  db.close();
  return { tokens, sessions, keys };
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

function tableInfo(db: DatabaseSync, table: string): Row[] {
  return db.prepare(`PRAGMA table_info("${table}")`).all() as Row[];
}

/** 表、索引的定义。 */
function schemaEntries(db: DatabaseSync): Row[] {
  return db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`).all() as Row[];
}

function userVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

function pick(row: Row, keys: string[]): Row {
  return Object.fromEntries(keys.map((k) => [k, row[k]]));
}

function expectHealthy(db: DatabaseSync): void {
  expect(db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
}

/** 用新程序（完整的应用）打开一个已经迁移好的库。新程序启动时先把库迁到它认识的最新结构版本（和 openDb 一样）。 */
function newProgram(db: Db, dir: string): TestContext {
  migrate(db, MIGRATIONS, () => {});
  const clock = { now: NOW };
  const deps: AppDeps = createDeps({ db, config: testConfig({ dataDir: dir, dbPath: db.filename }), now: () => clock.now });
  return { deps, app: createApp(deps), clock };
}

async function json(res: Response | Promise<Response>): Promise<{ status: number; body: any }> {
  const r = await res;
  return { status: r.status, body: await r.json() };
}

/* ---------------- 测试 ---------------- */

let dir = '';
let file = '';

const snapshots = () => fs.readdirSync(dir).filter((f) => f.includes('.pre-v'));

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-migrate-v2-'));
  file = path.join(dir, 'briefing.db');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('迁移 2：从上一版的库升级', () => {
  it('迁移 1 和上一版发布的一字不差', () => {
    expect(createHash('sha256').update(MIGRATIONS[0]!).digest('hex')).toBe(V1_SHA256);
  });

  it('已有表、已有列的值一个不变，新列回填正确，留了快照，库结构完整', () => {
    seedV1(file);
    const old = new DatabaseSync(file, { readOnly: true });
    const before = dump(old);
    const beforeSchema = schemaEntries(old);
    const beforeColumns = Object.fromEntries(Object.keys(before).map((t) => [t, tableInfo(old, t)]));
    old.close();
    // 每张表都有数据
    expect(Object.keys(before)).toEqual([
      'annotations',
      'api_keys',
      'folders',
      'idempotency_keys',
      'invites',
      'page_versions',
      'pages',
      'reviews',
      'sessions',
      'spaces',
      'users',
    ]);
    for (const [table, rows] of Object.entries(before)) expect(rows.length, table).toBeGreaterThan(0);

    const db = new Db(file);
    const logs: string[] = [];
    expect(migrate(db, V2, (m) => logs.push(m))).toBe(2);
    expect(userVersion(db.raw)).toBe(2);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('迁移前已保存快照');
    const snaps = snapshots();
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatch(/^briefing\.pre-v2-\d{8}T\d{6}Z\.db$/);
    expect(logs[0]).toContain(snaps[0]);

    const after = dump(db.raw);
    // 已有表：行数、rowid、每个已有列的值一个不变
    for (const table of Object.keys(before)) {
      const cols = ['_rowid', ...beforeColumns[table]!.map((c) => c.name as string)];
      expect(after[table]!.length, table).toBe(before[table]!.length);
      expect(after[table]!.map((r) => pick(r, cols)), table).toEqual(before[table]);
    }
    // 只多了两张空的新表
    expect(Object.keys(after)).toEqual([...Object.keys(before), 'invite_requests', 'settings'].sort());
    expect(after.invite_requests).toEqual([]);
    expect(after.settings).toEqual([]);

    // 已有列的定义不变，新列只加在末尾，而且都可为空或有默认值（上一版的 INSERT 不写它们也能成功）
    const added: Record<string, string[]> = {};
    for (const table of Object.keys(before)) {
      const cols = tableInfo(db.raw, table);
      const oldCols = beforeColumns[table]!;
      expect(cols.slice(0, oldCols.length), table).toEqual(oldCols);
      const extra = cols.slice(oldCols.length);
      for (const c of extra) expect(c.notnull === 0 || c.dflt_value !== null, `${table}.${String(c.name)}`).toBe(true);
      if (extra.length) added[table] = extra.map((c) => c.name as string);
    }
    expect(added).toEqual({ invites: ['code', 'max_uses', 'use_count'], users: ['invite_id'] });
    // 已有的表定义（加列的 users、invites 除外）和索引原样保留
    const afterSchema = schemaEntries(db.raw);
    for (const entry of beforeSchema) {
      if (entry.type === 'table' && (entry.name === 'users' || entry.name === 'invites')) continue;
      expect(afterSchema, String(entry.name)).toContainEqual(entry);
    }
    expect(afterSchema.filter((e) => !beforeSchema.some((b) => b.name === e.name)).map((e) => `${e.type} ${e.name}`)).toEqual([
      'index invite_requests_invite',
      'index invite_requests_status',
      'index invites_code',
      'index users_invite',
      'table invite_requests',
      'table settings',
    ]);

    // 新列：旧邀请都是 code 为空、可用 1 次；用过的已用 1 次；用邀请注册的用户回填 invite_id，管理员为空
    const invites = Object.fromEntries(after.invites!.map((r) => [r.id, pick(r, ['code', 'max_uses', 'use_count'])]));
    expect(invites).toEqual({
      iv_alice: { code: null, max_uses: 1, use_count: 1 },
      iv_bob: { code: null, max_uses: 1, use_count: 1 },
      iv_expired: { code: null, max_uses: 1, use_count: 0 },
      iv_revoked: { code: null, max_uses: 1, use_count: 0 },
      iv_unused: { code: null, max_uses: 1, use_count: 0 },
    });
    const users = Object.fromEntries(after.users!.map((r) => [r.id, r.invite_id]));
    expect(users).toEqual({ us_root: null, us_alice: 'iv_alice', us_bob: 'iv_bob' });

    expectHealthy(db.raw);
    db.close();

    // 快照就是迁移前的库
    const snap = new DatabaseSync(path.join(dir, snaps[0]!), { readOnly: true });
    expect(userVersion(snap)).toBe(1);
    expect(dump(snap)).toEqual(before);
    expect(schemaEntries(snap)).toEqual(beforeSchema);
    expectHealthy(snap);
    snap.close();
  });

  it('再跑一次 migrate：不报错、不再留快照、数据不变', () => {
    seedV1(file);
    let db = new Db(file);
    migrate(db, V2, () => {});
    const migrated = dump(db.raw);
    const logs: string[] = [];
    expect(migrate(db, V2, (m) => logs.push(m))).toBe(2);
    db.close();

    db = new Db(file);
    expect(migrate(db, V2, (m) => logs.push(m))).toBe(2);
    expect(logs).toEqual([]);
    expect(snapshots()).toHaveLength(1);
    expect(userVersion(db.raw)).toBe(2);
    expect(dump(db.raw)).toEqual(migrated);
    db.close();
  });

  it('回滚：上一版程序在迁移后的库上启动只打警告，读写库的 SQL 照常执行', () => {
    seedV1(file);
    let db = new Db(file);
    migrate(db, V2, () => {});
    // 新程序写下几种新数据：长期有效的码、用了一部分的多次码、用完的码、一条申请和一项设置
    const deps = createDeps({ db, config: testConfig(), now: () => NOW });
    const forever = createInviteCode(deps, 'us_root', { note: '长期', maxUses: 1, expiresInDays: null });
    const partly = createInviteCode(deps, 'us_root', { note: '三次', maxUses: 3, expiresInDays: 30 });
    const full = createInviteCode(deps, 'us_root', { note: '两次', maxUses: 2, expiresInDays: 7 });
    // 和 consumeInvite 一样，注册扣次数后：没用完只加 use_count；用掉最后一次时同时写 used_at / used_by
    db.run('UPDATE invites SET use_count = 1 WHERE id = ?', partly.id);
    db.run('UPDATE invites SET use_count = 2, used_at = ?, used_by = ? WHERE id = ?', NOW.toISOString(), 'us_alice', full.id);
    db.run(
      `INSERT INTO invite_requests (id, status_token_hash, name, contact, reason, status, reject_reason, invite_id, decided_by, created_at, decided_at)
       VALUES ('rq_1', ?, '小王', 'wang@briefing.example.com', '想试试', 'approved', NULL, ?, 'us_root', ?, ?)`,
      sha256Hex(randomToken()),
      partly.id,
      NOW.toISOString(),
      NOW.toISOString(),
    );
    db.run(`INSERT INTO settings (key, value, updated_at) VALUES ('invite_requests_open', 'false', ?)`, NOW.toISOString());
    db.close();

    // 上一版程序启动：库的版本比它认识的新，只打警告、不抛错、不留快照
    db = new Db(file);
    const logs: string[] = [];
    expect(migrate(db, V1, (m) => logs.push(m))).toBe(2);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('警告');
    expect(userVersion(db.raw)).toBe(2);
    expect(snapshots()).toHaveLength(1);

    const now = new Date('2026-12-05T00:00:00.000Z');
    const nowIso = now.toISOString();
    // ensureAdmin：已有用户，什么都不做
    expect(db.get<{ n: number }>(OLD.countUsers)!.n).toBe(3);

    // 邀请列表：新旧邀请都列得出来，上一版的状态判断能处理新数据（长期有效的码 expires_at 是 9999 年）
    const listed = db.all<OldInviteRow & { used_by_username: string | null }>(OLD.listInvites);
    expect(Object.fromEntries(listed.map((r) => [r.id, oldInviteStatus(r, now)]))).toEqual({
      iv_alice: 'used',
      iv_bob: 'used',
      iv_expired: 'expired',
      iv_revoked: 'revoked',
      iv_unused: 'active',
      [forever.id]: 'active',
      [partly.id]: 'active',
      [full.id]: 'used',
    });
    expect(listed.map((r) => r.id).slice(0, 3)).toEqual([full.id, partly.id, forever.id]);
    expect(listed.find((r) => r.id === full.id)!.used_by_username).toBe('Alice');
    expect(listed.find((r) => r.id === 'iv_alice')!.used_by_username).toBe('Alice');
    expect(Number.isFinite(new Date(listed.find((r) => r.id === forever.id)!.expires_at).getTime())).toBe(true);
    // 新邀请码不是邀请链接的令牌：上一版按 token_hash 查不到，用不了
    for (const c of [forever.code!, formatInviteCode(forever.code!)]) {
      expect(db.get(OLD.findInviteByToken, sha256Hex(c))).toBeUndefined();
    }

    // 上一版新建邀请、用它注册
    const token = randomToken();
    db.run(OLD.insertInvite, { ...oldInvite('iv_rollback', token, nowIso, { note: '回滚期间' }) });
    const found = db.get<OldInviteRow>(OLD.findInviteByToken, sha256Hex(token))!;
    expect(found.id).toBe('iv_rollback');
    expect(oldInviteStatus(found, now)).toBe('active');
    expect(db.get(OLD.findUserByUsername, 'dave')).toBeUndefined();
    oldRegister(db, 'iv_rollback', oldUser('us_dave', 'dave', passwordHash, nowIso));
    expect(oldInviteStatus(db.get<OldInviteRow>(OLD.getInvite, 'iv_rollback')!, now)).toBe('used');
    expect(() => oldRegister(db, 'iv_rollback', oldUser('us_dave2', 'dave2', passwordHash, nowIso))).toThrow('不能用');
    expect(db.get(OLD.findUserByUsername, 'dave2')).toBeUndefined();
    // 新列取默认值：code 为空、可用 1 次；上一版不写 use_count、invite_id
    expect(db.get('SELECT code, max_uses, use_count FROM invites WHERE id = ?', 'iv_rollback')).toEqual({ code: null, max_uses: 1, use_count: 0 });
    expect(db.get('SELECT invite_id FROM users WHERE id = ?', 'us_dave')).toEqual({ invite_id: null });

    // 撤销：没用过的能撤销；用过的、用完的不动；用了一部分的多次码在上一版看来是有效的，也能撤销
    expect(db.run(OLD.revokeInvite, nowIso, 'iv_unused').changes).toBe(1);
    expect(db.run(OLD.revokeInvite, nowIso, 'iv_alice').changes).toBe(0);
    expect(db.run(OLD.revokeInvite, nowIso, full.id).changes).toBe(0);
    expect(db.run(OLD.revokeInvite, nowIso, partly.id).changes).toBe(1);
    expect(oldInviteStatus(db.get<OldInviteRow>(OLD.getInvite, partly.id)!, now)).toBe('revoked');
    expect(db.get('SELECT use_count FROM invites WHERE id = ?', partly.id)).toEqual({ use_count: 1 });

    // 登录、会话、改密码、用户列表
    const sessionToken = randomToken();
    db.run(OLD.dropExpiredSessions, nowIso);
    expect(db.get(OLD.findSession, sha256Hex(randomToken()))).toBeUndefined();
    db.run(OLD.insertSession, {
      id: sha256Hex(sessionToken),
      user_id: 'us_dave',
      csrf_token: randomToken(),
      created_at: nowIso,
      expires_at: new Date(now.getTime() + 30 * DAY_MS).toISOString(),
      last_seen_at: nowIso,
      user_agent: null,
      ip: null,
    });
    expect(db.get<{ user_id: string }>(OLD.findSession, sha256Hex(sessionToken))!.user_id).toBe('us_dave');
    expect(db.get<UserRow>(OLD.sessionUser, 'us_dave')!.username).toBe('dave');
    expect(db.get(OLD.sessionUser, 'us_bob')).toBeUndefined();
    expect(db.run(OLD.touchSession, nowIso, new Date(now.getTime() + 30 * DAY_MS).toISOString(), sha256Hex(sessionToken)).changes).toBe(1);
    db.tx(() => {
      expect(db.run(OLD.changePassword, passwordHash, nowIso, 'us_alice').changes).toBe(1);
      db.run(OLD.destroyOtherSessions, 'us_alice', 'none');
    });
    expect(db.run(OLD.dropSession, sha256Hex(sessionToken)).changes).toBe(1);
    expect(db.all<UserRow>(OLD.listUsers).map((u) => u.username)).toEqual(['root', 'Alice', 'bob', 'dave']);

    // Agent API 的 key 鉴权：停用用户的 key 失效
    const key = db.get<{ id: string; space_id: string }>(OLD.keyAuth, 'a1b2c3d4')!;
    expect(key.id).toBe('ak_alice');
    expect(db.run(OLD.touchKey, nowIso, key.id).changes).toBe(1);
    expect(db.get(OLD.assertKeyActive, key.id, key.space_id)).toEqual({ revoked_at: null });
    expect(db.get(OLD.keyAuth, 'q5r6s7t8')).toBeUndefined();

    // 空间、目录、key、页面、批阅、批注、幂等键的写操作照常（这些表结构没变，各跑一遍），删空间级联
    db.tx(() => {
      db.run(OLD.insertSpace, { id: 'sp_dave', owner_id: 'us_dave', name: 'dave 的空间', description: '', created_at: nowIso, updated_at: nowIso });
      db.run(OLD.insertFolder, 'fd_dave', 'sp_dave', null, '笔记', '/笔记', '/笔记', nowIso);
      const secret = apiKey('d4v3d4v3');
      db.run(OLD.insertApiKey, {
        id: 'ak_dave',
        space_id: 'sp_dave',
        name: 'agent',
        public_id: 'd4v3d4v3',
        secret_hash: sha256Hex(secret),
        created_by: 'us_dave',
        created_at: nowIso,
        last_used_at: null,
        revoked_at: null,
      });
      db.run(OLD.insertPage, {
        id: 'pg_dave',
        space_id: 'sp_dave',
        folder_id: 'fd_dave',
        slug: 'notes',
        title: '笔记',
        summary: '摘要',
        status: 'pending',
        archived_at: null,
        current_version: 1,
        created_by_key_id: 'ak_dave',
        created_at: nowIso,
        updated_at: nowIso,
      });
      db.run(OLD.insertVersion, 'pg_dave', 1, '# 笔记', sha256Hex('# 笔记'), '笔记', '摘要', 0, 0, 'ak_dave', 'agent', nowIso);
      db.run(OLD.upsertReview, {
        id: 'rv_dave',
        page_id: 'pg_dave',
        version: 1,
        state: 'submitted',
        verdict: 'approve',
        comment: '',
        answers: '{}',
        updated_at: nowIso,
        submitted_at: nowIso,
        collected_at: null,
        collected_by_key_id: null,
        collected_by_key_name: null,
      });
      db.run(OLD.insertAnnotation, {
        id: 'an_dave',
        page_id: 'pg_dave',
        version: 1,
        anchor: '{"type":"block","block":"b-1","section":null}',
        kind: 'comment',
        body: '好',
        status: 'open',
        agent_reply: null,
        agent_reply_version: null,
        created_at: nowIso,
        updated_at: nowIso,
      });
      db.run(OLD.saveIdempotent, 'ak_dave', 'idem-dave', sha256Hex('r'), 201, '{}', nowIso);
      expect(db.run(OLD.collectReview, nowIso, 'ak_dave', 'agent', 'rv_dave').changes).toBe(1);
      expect(db.run(OLD.collectPage, nowIso, 'pg_dave', 1).changes).toBe(1);
      expect(db.run(OLD.revokeKey, nowIso, 'ak_dave').changes).toBe(1);
    });
    db.tx(() => {
      expect(db.run(OLD.deleteSpace, 'sp_dave').changes).toBe(1);
    });
    for (const [table, where] of [
      ['folders', "space_id = 'sp_dave'"],
      ['api_keys', "space_id = 'sp_dave'"],
      ['pages', "space_id = 'sp_dave'"],
      ['page_versions', "page_id = 'pg_dave'"],
      ['reviews', "page_id = 'pg_dave'"],
      ['annotations', "page_id = 'pg_dave'"],
      ['idempotency_keys', "key_id = 'ak_dave'"],
    ]) {
      expect(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)!.n, table).toBe(0);
    }

    // 新表里的数据没被碰过，库仍然完整
    expect(db.get('SELECT status, invite_id FROM invite_requests')).toEqual({ status: 'approved', invite_id: partly.id });
    expect(db.get('SELECT value FROM settings')).toEqual({ value: 'false' });
    expectHealthy(db.raw);
    db.close();
  });

  it('新程序读迁移前的数据：旧会话、key、密码照常可用，没用过的旧邀请链接能注册，用过的是已用完', async () => {
    const seed = seedV1(file);
    const db = new Db(file);
    migrate(db, V2, () => {});
    const t = newProgram(db, dir);

    // 管理员的用户列表：用旧邀请链接注册的用户带上邀请（code 为空），管理员没有
    expect(listUsers(t.deps).map((u) => [u.username, u.invite])).toEqual([
      ['root', null],
      ['Alice', { id: 'iv_alice', code: null, note: '给 Alice' }],
      ['bob', { id: 'iv_bob', code: null, note: '' }],
    ]);

    // 邀请状态
    const rows = db.all<InviteRow>('SELECT * FROM invites');
    expect(Object.fromEntries(rows.map((r) => [r.id, inviteStatus(r, NOW)]))).toEqual({
      iv_alice: 'exhausted',
      iv_bob: 'exhausted',
      iv_expired: 'expired',
      iv_revoked: 'revoked',
      iv_unused: 'active',
    });
    for (const token of [seed.tokens.alice, seed.tokens.bob, seed.tokens.expired, seed.tokens.revoked]) {
      expect((await json(webRequest(t, null, 'GET', `/api/web/invites/${token}`))).body).toEqual({ valid: false, expiresAt: null });
    }
    expect((await json(webRequest(t, null, 'GET', `/api/web/invites/${seed.tokens.unused}`))).body).toEqual({
      valid: true,
      expiresAt: '2026-12-09T00:00:00.000Z',
    });

    // 迁移前的会话、key 照常可用
    const cookie = (token: string) => ({ cookie: `${sessionCookieName(t.deps)}=${token}` });
    const session = await json(webRequest(t, null, 'GET', '/api/web/session', undefined, cookie(seed.sessions.alice)));
    expect(session.body.user).toMatchObject({ id: 'us_alice', username: 'Alice', isAdmin: false });
    const rootSession = await json(webRequest(t, null, 'GET', '/api/web/admin/users', undefined, cookie(seed.sessions.root)));
    expect(rootSession.status).toBe(200);
    expect(rootSession.body.items).toHaveLength(3);
    // 过期会话、停用用户的会话无效
    expect((await json(webRequest(t, null, 'GET', '/api/web/session', undefined, cookie(seed.sessions.bob)))).body.user).toBeNull();
    const pages = await json(agentRequest(t, seed.keys.alice, 'GET', '/api/v1/pages/db-daily-backup'));
    expect(pages.status).toBe(200);
    expect(pages.body.page).toMatchObject({ id: 'pg_backup', slug: 'db-daily-backup', version: 2 });
    expect((await json(agentRequest(t, seed.keys.aliceRevoked, 'GET', '/api/v1/pages'))).body.error.code).toBe('key_revoked');
    expect((await json(agentRequest(t, seed.keys.bob, 'GET', '/api/v1/pages'))).status).toBe(401);

    // 旧用户用原来的密码登录；停用的不行
    expect((await json(webRequest(t, null, 'POST', '/api/web/login', { username: 'alice', password: PASSWORD }))).status).toBe(200);
    expect((await json(webRequest(t, null, 'POST', '/api/web/login', { username: 'bob', password: PASSWORD }))).status).toBe(401);

    // 上一版建的、没用过的邀请：用旧字段 token 注册成功，记下 invite_id，用完
    const reg = await json(webRequest(t, null, 'POST', '/api/web/register', { token: seed.tokens.unused, username: 'erin', password: PASSWORD }));
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    const erin = reg.body.user.id as string;
    expect(db.get('SELECT used_by, use_count, used_at IS NOT NULL AS used FROM invites WHERE id = ?', 'iv_unused')).toEqual({
      used_by: erin,
      use_count: 1,
      used: 1,
    });
    expect(db.get('SELECT invite_id FROM users WHERE id = ?', erin)).toEqual({ invite_id: 'iv_unused' });
    expect(inviteStatus(db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', 'iv_unused')!, NOW)).toBe('exhausted');
    // 再用、用别的用过的邀请：都被拒
    for (const token of [seed.tokens.unused, seed.tokens.alice]) {
      const again = await json(webRequest(t, null, 'POST', '/api/web/register', { token, username: 'frank', password: PASSWORD }));
      expect(again.status).toBe(400);
      expect(again.body.error.code).toBe('invalid_invite');
    }
    expect(db.get('SELECT COUNT(*) AS n FROM users')).toEqual({ n: 4 });
    expectHealthy(db.raw);
    db.close();
  });

  it('回滚后再升级：上一版在迁移后的库上建的邀请，用过的是已用完，没用过的能注册', async () => {
    seedV1(file);
    let db = new Db(file);
    migrate(db, V2, () => {});
    db.close();

    // 回滚：上一版程序建两条邀请，用其中一条注册
    db = new Db(file);
    migrate(db, V1, () => {});
    const usedToken = randomToken();
    const unusedToken = randomToken();
    const at = '2026-12-03T00:00:00.000Z';
    db.run(OLD.insertInvite, { ...oldInvite('iv_rb_used', usedToken, at, { note: '回滚期间用掉的' }) });
    db.run(OLD.insertInvite, { ...oldInvite('iv_rb_unused', unusedToken, at, { note: '回滚期间没用的' }) });
    oldRegister(db, 'iv_rb_used', oldUser('us_frank', 'frank', passwordHash, '2026-12-03T01:00:00.000Z'));
    db.close();

    // 再升级：版本已经是 2，不再迁移，也不留新快照；启动时的补数补上上一版没写的新列
    db = new Db(file);
    const logs: string[] = [];
    expect(migrate(db, V2, (m) => logs.push(m))).toBe(2);
    expect(logs).toEqual(['补数：更新了 2 行迁移新增的列']);
    expect(snapshots()).toHaveLength(1);
    const t = newProgram(db, dir);

    // 上一版标记用过的邀请：只写了 used_at → 补数后 use_count 为 1，已用完，不能再注册
    const used = db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', 'iv_rb_used')!;
    expect(used).toMatchObject({ code: null, max_uses: 1, use_count: 1, used_by: 'us_frank' });
    expect(used.used_at).not.toBeNull();
    expect(inviteStatus(used, NOW)).toBe('exhausted');
    expect((await json(webRequest(t, null, 'GET', `/api/web/invites/${usedToken}`))).body.valid).toBe(false);
    const rejected = await json(webRequest(t, null, 'POST', '/api/web/register', { code: usedToken, username: 'grace', password: PASSWORD }));
    expect(rejected.status).toBe(400);
    expect(rejected.body.error.code).toBe('invalid_invite');
    expect(db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', 'iv_rb_used')).toEqual(used);

    // 上一版建的、没用过的邀请：用 code 字段传令牌也能注册
    expect(inviteStatus(db.get<InviteRow>('SELECT * FROM invites WHERE id = ?', 'iv_rb_unused')!, NOW)).toBe('active');
    const reg = await json(webRequest(t, null, 'POST', '/api/web/register', { code: unusedToken, username: 'grace', password: PASSWORD }));
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    const grace = reg.body.user.id as string;
    expect(db.get('SELECT use_count, used_by FROM invites WHERE id = ?', 'iv_rb_unused')).toEqual({ use_count: 1, used_by: grace });
    expect(db.get('SELECT invite_id FROM users WHERE id = ?', grace)).toEqual({ invite_id: 'iv_rb_unused' });

    // 回滚期间用旧链接注册的用户：补数补上了 invite_id，用户列表里能看到他用的邀请
    expect(db.get('SELECT invite_id FROM users WHERE id = ?', 'us_frank')).toEqual({ invite_id: 'iv_rb_used' });
    expect(listUsers(t.deps).find((u) => u.id === 'us_frank')!.invite).toMatchObject({ id: 'iv_rb_used', code: null });
    // 补数可以重复执行：新程序再启动一次不再改任何行
    const again: string[] = [];
    migrate(db, MIGRATIONS, (m) => again.push(m));
    expect(again).toEqual([]);
    expectHealthy(db.raw);
    db.close();
  });
});
