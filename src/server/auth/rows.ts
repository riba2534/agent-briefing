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
  used_at: string | null;
  used_by: string | null;
  revoked_at: string | null;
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
