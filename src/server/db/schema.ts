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
  /*
   * 2：邀请码与邀请申请。
   * 只加新表和新列（新列都可为空或有默认值），不改写已有列，上一版程序可以照常读写迁移后的库：
   * - invites 扩展成邀请码：code 是人能手输的短码（旧的一次性邀请链接为 NULL，继续按 token_hash 使用），
   *   max_uses / use_count 记可用次数和已用次数（旧链接默认 1 次）；次数用完时照旧写 used_at / used_by。
   *   有效期「长期」写成 9999-12-31T23:59:59.999Z（expires_at 原本是 NOT NULL）。
   * - users.invite_id 记录注册时用的邀请。
   * - 新列的回填（已用过的旧链接 use_count = 1、用旧链接注册的用户补上 invite_id）放在 REPAIRS，每次启动都执行。
   */ `
ALTER TABLE invites ADD COLUMN code TEXT;                              -- 规范化后的邀请码（大写、无连字符）；旧邀请链接为 NULL
ALTER TABLE invites ADD COLUMN max_uses INTEGER NOT NULL DEFAULT 1;    -- 可用次数
ALTER TABLE invites ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0;   -- 已用次数，注册时在事务里原子加一
CREATE UNIQUE INDEX invites_code ON invites(code) WHERE code IS NOT NULL;

ALTER TABLE users ADD COLUMN invite_id TEXT REFERENCES invites(id) ON DELETE SET NULL;  -- 注册时用的邀请；管理员初始化的为 NULL
CREATE INDEX users_invite ON users(invite_id);

CREATE TABLE invite_requests (
  id TEXT PRIMARY KEY,                 -- rq_
  status_token_hash TEXT NOT NULL UNIQUE, -- 申请人查询链接里令牌的 SHA-256（hex），库里不存令牌原文
  name TEXT NOT NULL,                  -- 称呼
  contact TEXT NOT NULL,               -- 联系方式（自由填写，只有管理员能看）
  reason TEXT NOT NULL,                -- 申请理由（多行纯文本）
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  reject_reason TEXT,                  -- 拒绝时给申请人看的一句原因，可为空
  invite_id TEXT REFERENCES invites(id) ON DELETE SET NULL,  -- 通过时生成的邀请码
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX invite_requests_status ON invite_requests(status, created_at);
CREATE INDEX invite_requests_invite ON invite_requests(invite_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,                -- 例如 invite_requests_open
  value TEXT NOT NULL,                 -- JSON
  updated_at TEXT NOT NULL
);
`,
  /*
   * 3：Agent 的回复和进展（不发新版本时写给用户的话）。
   * 只加一张新表和它的四个索引，不动已有的表和列，上一版程序可以照常在迁移后的库上运行（回滚只换容器）：
   * 上一版不读这张表；删空间、删用户、删批注时，这张表里的行由外键级联删除，key 被删时 key_id 置空。
   * 语句都带 IF NOT EXISTS，可以重复执行。
   */ `
CREATE TABLE IF NOT EXISTS agent_notes (
  id TEXT PRIMARY KEY,                 -- nt_
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,            -- 写的时候页面是第几版
  kind TEXT NOT NULL CHECK (kind IN ('comment_reply', 'annotation_reply', 'progress')),
  target_version INTEGER,              -- comment_reply：回复第几版的总评
  annotation_id TEXT REFERENCES annotations(id) ON DELETE CASCADE,  -- annotation_reply：回复哪条批注
  body TEXT NOT NULL,
  links TEXT NOT NULL DEFAULT '[]',    -- JSON：[{url, label}]
  key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
  key_name TEXT,                       -- 冗余，key 被删后仍能显示来源
  created_at TEXT NOT NULL,
  seen_at TEXT                         -- 用户在网页上看到的时间；NULL 表示还没看
);
CREATE INDEX IF NOT EXISTS agent_notes_page ON agent_notes(page_id, created_at);
-- 删批注、删 key 时外键级联要按这两列找行；不建索引的话每删一条都要扫整张表（删空间时是平方级）
CREATE INDEX IF NOT EXISTS agent_notes_annotation ON agent_notes(annotation_id) WHERE annotation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_notes_key ON agent_notes(key_id) WHERE key_id IS NOT NULL;
-- 列表、空间卡片数「还没看的」：只给没看的行建索引，看过的多了也不用逐行回表
CREATE INDEX IF NOT EXISTS agent_notes_unseen ON agent_notes(page_id) WHERE seen_at IS NULL;
`,
  /*
   * 4：按题提交（一页多题时先交已答的几题）。
   * 只加一张新表和一个索引，不动已有的表和列，上一版程序可以照常在迁移后的库上运行（回滚只换容器）：上一版不读这张表。
   * 整页结论仍然存在 reviews 那一行；这张表只放「先交的几题」这种部分批次，每批交出去后答案不再改，Agent 按批取走。
   * 删页面、空间、用户时由外键级联删除，key 被删时 collected_by_key_id 置空。语句都带 IF NOT EXISTS，可以重复执行。
   */ `
CREATE TABLE IF NOT EXISTS review_batches (
  id TEXT PRIMARY KEY,                 -- rb_
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,            -- 交在哪一版
  seq INTEGER NOT NULL,                -- 这一版的第几批，从 1 开始；整页结论不在这张表里，给 Agent 时算作最后一批
  answers TEXT NOT NULL,               -- JSON：这一批交出去的题和答案（ReviewAnswers，键是题目 id）
  submitted_at TEXT NOT NULL,
  collected_at TEXT,                   -- Agent 取走的时间；同一次取走的几批写同一个时间
  collected_by_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
  collected_by_key_name TEXT,
  UNIQUE (page_id, version, seq)
);
-- 删 key 时外键置空要按这一列找行
CREATE INDEX IF NOT EXISTS review_batches_key ON review_batches(collected_by_key_id) WHERE collected_by_key_id IS NOT NULL;
`,
  /*
   * 5：工作台（Agent 定时发的项目进展快照、个人已读、自定义视图的模板）。
   * 只加五张新表和它们的索引，不动已有的表和列，上一版程序可以照常在迁移后的库上运行（回滚只换容器）：上一版不读这些表。
   * 删空间、删用户时由外键级联删除，key 被删时 key_id 置空。语句都带 IF NOT EXISTS，可以重复执行。
   * 快照、模板、个人已读各有各的版本，互不影响：发快照不动模板，换模板不动数据，标已读两样都不动。
   */ `
CREATE TABLE IF NOT EXISTS dashboards (
  id TEXT PRIMARY KEY,                 -- db_
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,                  -- 地址里的标识，例如 work-progress
  created_at TEXT NOT NULL,
  template_version INTEGER,            -- 现在用的自定义视图是第几版；NULL 用默认视图
  revision INTEGER NOT NULL DEFAULT 0, -- 内容变化的次数；0 表示还没有快照
  content_hash TEXT,                   -- data 按键名排序的紧凑 JSON 的 SHA-256（hex）
  checked_at TEXT,                     -- 来源最近一次核对的时间（内容没变也更新，只增不减）
  updated_at TEXT,                     -- 内容最近一次变化的时间
  key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
  key_name TEXT,                       -- 冗余，key 被删后仍能显示来源
  data TEXT,                           -- 快照原文（JSON），放在最后：它可能很长
  UNIQUE (space_id, slug)
);
CREATE INDEX IF NOT EXISTS dashboards_key ON dashboards(key_id) WHERE key_id IS NOT NULL;

-- 快照的每一节（projects、tasks……、health）：第几次变化时变的，以及最近一次显示的内容和它的核对时间（来源取不到、这一节变成空的时拿它顶上）
CREATE TABLE IF NOT EXISTS dashboard_parts (
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  part TEXT NOT NULL,
  hash TEXT NOT NULL,
  changed_revision INTEGER NOT NULL,
  good_checked_at TEXT,
  good_data TEXT,                      -- JSON 列表；health 那一行没有「上次好的」，放账是按哪版规则、记到第几次的（见 dashboards/parts.ts 的 markOf）
  PRIMARY KEY (dashboard_id, part)
);

-- 快照里的每一条：第几次变化时变的（和个人已读比，得出「看过之后又变了」）。
-- 动态（events）另存时间和内容，从快照里消失后仍然保留，就是完整的历史；别的节消失了就删掉
CREATE TABLE IF NOT EXISTS dashboard_items (
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  section TEXT NOT NULL,
  item_id TEXT NOT NULL,
  facts TEXT NOT NULL,                 -- 算得上实质变化的部分的 SHA-256（hex）
  changed_revision INTEGER NOT NULL,
  at TEXT,                             -- 下面几列只有 events 有
  project_id TEXT,
  kind TEXT,
  data TEXT,                           -- JSON
  PRIMARY KEY (dashboard_id, section, item_id)
);
CREATE INDEX IF NOT EXISTS dashboard_items_events ON dashboard_items(dashboard_id, at, item_id) WHERE section = 'events';
CREATE INDEX IF NOT EXISTS dashboard_items_changed ON dashboard_items(dashboard_id, changed_revision);

-- 自定义视图：每版只插入不修改
CREATE TABLE IF NOT EXISTS dashboard_templates (
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  bytes INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,   -- Agent 建的
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,     -- 机主在网页上建的
  author TEXT NOT NULL,                -- 冗余：key 名或用户名
  created_at TEXT NOT NULL,
  html TEXT NOT NULL,
  css TEXT NOT NULL,
  js TEXT NOT NULL,
  PRIMARY KEY (dashboard_id, version)
);
CREATE INDEX IF NOT EXISTS dashboard_templates_key ON dashboard_templates(key_id) WHERE key_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS dashboard_templates_user ON dashboard_templates(user_id) WHERE user_id IS NOT NULL;

-- 每个人在每个工作台上看到第几次变化，跨设备共用
CREATE TABLE IF NOT EXISTS dashboard_reads (
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (dashboard_id, user_id)
);
CREATE INDEX IF NOT EXISTS dashboard_reads_user ON dashboard_reads(user_id);
`,
];

/**
 * 补数：每次启动、执行完迁移后都跑一遍（见 db.ts 的 migrate）。每条都可以重复执行，只写迁移新增的列。
 * 用途：迁移后回滚到上一版程序时，上一版不认识新列，它写入的数据缺这些列；再升级时迁移不会重跑，在这里补上。
 * since：库的结构版本至少是多少时才执行。
 */
export const REPAIRS: { since: number; sql: string }[] = [
  // 旧的一次性邀请链接（code 为空）用过以后，上一版只写 used_at，这里补上已用次数
  { since: 2, sql: 'UPDATE invites SET use_count = 1 WHERE code IS NULL AND used_at IS NOT NULL AND use_count = 0' },
  // 用旧邀请链接注册的用户，补上注册时用的邀请（上一版只在 invites.used_by 里记了用户）
  {
    since: 2,
    sql: `UPDATE users SET invite_id = (SELECT i.id FROM invites i WHERE i.used_by = users.id ORDER BY i.used_at, i.rowid LIMIT 1)
          WHERE invite_id IS NULL AND EXISTS (SELECT 1 FROM invites i WHERE i.used_by = users.id)`,
  },
  // 回滚到上一版期间，旧程序不知道分批：整页提交并被 Agent 取走时，已经连同先交的几题一起交了。再升级回来后，
  // 这一版还没标取走的批次照整页那一行补标取走，不再交给 Agent 一次。只改符合条件的行，重复执行不会再改
  {
    since: 4,
    sql: `UPDATE review_batches SET (collected_at, collected_by_key_id, collected_by_key_name) = (
            SELECT r.collected_at, r.collected_by_key_id, r.collected_by_key_name FROM reviews r
            WHERE r.page_id = review_batches.page_id AND r.version = review_batches.version)
          WHERE collected_at IS NULL AND EXISTS (
            SELECT 1 FROM reviews r WHERE r.page_id = review_batches.page_id AND r.version = review_batches.version
              AND r.state = 'submitted' AND r.collected_at IS NOT NULL)`,
  },
];
