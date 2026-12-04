/**
 * 数据库迁移。只能在末尾追加新的迁移，不能修改已经发布的条目。
 * 时间一律存 ISO 8601 UTC 字符串（new Date().toISOString()）。
 * 布尔值存 0/1。JSON 字段存字符串。
 */
export const MIGRATIONS: string[] = [
  /* 1：初始结构 */ `
CREATE TABLE users (
  id TEXT PRIMARY KEY,                 -- us_
  username TEXT NOT NULL,              -- 显示用，保留大小写
  username_lower TEXT NOT NULL UNIQUE, -- 唯一标识，登录时按小写匹配
  email TEXT,
  password_hash TEXT NOT NULL,         -- argon2id，格式见 auth/password.ts
  is_admin INTEGER NOT NULL DEFAULT 0,
  disabled_at TEXT,
  created_at TEXT NOT NULL,
  password_changed_at TEXT NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                 -- 会话令牌的 SHA-256（hex），库里不存令牌原文
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent TEXT,
  ip TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,                 -- iv_
  token_hash TEXT NOT NULL UNIQUE,     -- 邀请令牌的 SHA-256（hex）
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TEXT
);

CREATE TABLE spaces (
  id TEXT PRIMARY KEY,                 -- sp_
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX spaces_owner ON spaces(owner_id);

CREATE TABLE folders (
  id TEXT PRIMARY KEY,                 -- fd_
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,  -- NULL 表示在空间根下
  name TEXT NOT NULL,
  path TEXT NOT NULL,                  -- 冗余缓存，例如 /基础设施/备份
  path_lower TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(space_id, path_lower)
);
CREATE INDEX folders_parent ON folders(space_id, parent_id);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,                 -- ak_
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  public_id TEXT NOT NULL UNIQUE,      -- key 里 abk_ 后面的 8 位
  secret_hash TEXT NOT NULL,           -- 完整 key 的 SHA-256（hex）
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX api_keys_space ON api_keys(space_id);

CREATE TABLE pages (
  id TEXT PRIMARY KEY,                 -- pg_
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,  -- NULL 表示在空间根下
  slug TEXT,
  title TEXT NOT NULL,                 -- 当前版本的标题
  summary TEXT NOT NULL,               -- 当前版本的摘要
  status TEXT NOT NULL CHECK (status IN ('pending', 'reviewed', 'collected')),
  archived_at TEXT,                    -- 非空表示已归档，界面和 API 上显示为 archived
  current_version INTEGER NOT NULL,
  created_by_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX pages_space_slug ON pages(space_id, slug) WHERE slug IS NOT NULL;
CREATE INDEX pages_space_folder ON pages(space_id, folder_id);

CREATE TABLE page_versions (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  source_md TEXT NOT NULL,
  content_hash TEXT NOT NULL,          -- source_md 的 SHA-256（hex），判断内容是否变化
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  decision_count INTEGER NOT NULL,
  required_count INTEGER NOT NULL,
  key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
  key_name TEXT,                       -- 冗余，key 被删后仍能显示来源
  created_at TEXT NOT NULL,
  PRIMARY KEY (page_id, version)
);

CREATE TABLE reviews (
  id TEXT PRIMARY KEY,                 -- rv_
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft', 'submitted')),
  verdict TEXT CHECK (verdict IN ('approve', 'revise', 'reject')),
  comment TEXT NOT NULL DEFAULT '',    -- 整页总评
  answers TEXT NOT NULL DEFAULT '{}',  -- JSON：ReviewAnswers（src/shared/briefing/types.ts）
  updated_at TEXT NOT NULL,
  submitted_at TEXT,
  collected_at TEXT,
  collected_by_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
  collected_by_key_name TEXT,
  UNIQUE (page_id, version)
);

CREATE TABLE annotations (
  id TEXT PRIMARY KEY,                 -- an_
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,            -- 写在哪个版本上
  anchor TEXT NOT NULL,                -- JSON：AnnotationAnchor
  kind TEXT NOT NULL CHECK (kind IN ('comment', 'change_request', 'question')),
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  agent_reply TEXT,                    -- Agent 在后续版本 front matter 的 replies 里写的回复
  agent_reply_version INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX annotations_page ON annotations(page_id, version);

CREATE TABLE idempotency_keys (
  key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  idem_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (key_id, idem_key)
);
`,
];
