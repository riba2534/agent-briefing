/** 数据库行类型（和 db/schema.ts 一一对应）。 */
export interface UserRow {
  id: string;
  username: string;
  username_lower: string;
  email: string | null;
  password_hash: string;
  is_admin: number;
  disabled_at: string | null;
  created_at: string;
  password_changed_at: string;
  /** 注册时用的邀请（迁移 2 新增）；管理员初始化的为 null。 */
  invite_id: string | null;
}

export interface SessionRow {
  id: string;
  user_id: string;
  csrf_token: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  user_agent: string | null;
  ip: string | null;
}

export interface InviteRow {
  id: string;
  token_hash: string;
  created_by: string;
  note: string;
  created_at: string;
  expires_at: string;
  /** 次数用完的时间（旧邀请链接：注册的时间）。 */
  used_at: string | null;
  /** 用掉最后一次的用户。完整的注册用户列表看 users.invite_id。 */
  used_by: string | null;
  revoked_at: string | null;
  /** 规范化后的邀请码（大写、无连字符）；旧的一次性邀请链接为 null。 */
  code: string | null;
  max_uses: number;
  use_count: number;
}

export type InviteRequestRowStatus = 'pending' | 'approved' | 'rejected';

export interface InviteRequestRow {
  id: string;
  status_token_hash: string;
  name: string;
  contact: string;
  reason: string;
  status: InviteRequestRowStatus;
  reject_reason: string | null;
  invite_id: string | null;
  decided_by: string | null;
  created_at: string;
  decided_at: string | null;
}

export interface SettingRow {
  key: string;
  value: string;
  updated_at: string;
}

export interface SpaceRow {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface FolderRow {
  id: string;
  space_id: string;
  parent_id: string | null;
  name: string;
  path: string;
  path_lower: string;
  created_at: string;
}

export interface ApiKeyRow {
  id: string;
  space_id: string;
  name: string;
  public_id: string;
  secret_hash: string;
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export type PageStatus = 'pending' | 'reviewed' | 'collected';

export interface PageRow {
  id: string;
  space_id: string;
  folder_id: string | null;
  slug: string | null;
  title: string;
  summary: string;
  status: PageStatus;
  archived_at: string | null;
  current_version: number;
  created_by_key_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PageVersionRow {
  page_id: string;
  version: number;
  source_md: string;
  content_hash: string;
  title: string;
  summary: string;
  decision_count: number;
  required_count: number;
  key_id: string | null;
  key_name: string | null;
  created_at: string;
}

export interface ReviewRow {
  id: string;
  page_id: string;
  version: number;
  state: 'draft' | 'submitted';
  verdict: 'approve' | 'revise' | 'reject' | null;
  comment: string;
  answers: string;
  updated_at: string;
  submitted_at: string | null;
  collected_at: string | null;
  collected_by_key_id: string | null;
  collected_by_key_name: string | null;
}

/** 按题提交时先交的一批（review_batches，见 schema.ts 第 4 版）。整页结论不在这里，在 reviews。 */
export interface ReviewBatchRow {
  id: string;
  page_id: string;
  version: number;
  seq: number;
  /** JSON：这一批交出去的题和答案（ReviewAnswers）。 */
  answers: string;
  submitted_at: string;
  collected_at: string | null;
  collected_by_key_id: string | null;
  collected_by_key_name: string | null;
}

export interface AnnotationRow {
  id: string;
  page_id: string;
  version: number;
  anchor: string;
  kind: 'comment' | 'change_request' | 'question';
  body: string;
  status: 'open' | 'resolved';
  agent_reply: string | null;
  agent_reply_version: number | null;
  created_at: string;
  updated_at: string;
}

/** Agent 的回复和进展（迁移 3 新增）。 */
export interface AgentNoteRow {
  id: string;
  page_id: string;
  /** 写的时候页面是第几版。 */
  version: number;
  kind: 'comment_reply' | 'annotation_reply' | 'progress';
  /** comment_reply：回复第几版的总评；其他为 null。 */
  target_version: number | null;
  /** annotation_reply：回复的批注；其他为 null。 */
  annotation_id: string | null;
  body: string;
  /** JSON：[{url, label}]。 */
  links: string;
  key_id: string | null;
  key_name: string | null;
  created_at: string;
  /** 用户在网页上看到的时间；null 表示还没看。 */
  seen_at: string | null;
}
