/**
 * 网页接口（/api/web/*，会话 cookie + CSRF）的请求和响应类型。前后端共用，改动由 leader 负责。
 * 路由清单和错误码见 CONTRACT.md。时间字段都是 ISO 8601 UTC 字符串。
 */
import type { AnnotationAnchor, AnnotationKind, ReviewAnswers, Verdict } from './briefing/types';

/* ---------------- 账号 ---------------- */

export interface UserDTO {
  id: string;
  username: string;
  email: string | null;
  isAdmin: boolean;
  createdAt: string;
}

/** GET /api/web/session（未登录也是 200，user 为 null）。 */
export interface SessionResponse {
  user: UserDTO | null;
  /** 登录后每个写请求都要带请求头 X-CSRF-Token。未登录为 null。 */
  csrfToken: string | null;
  /** 站点对外地址，前端拼「交给 Agent 的说明」和「复制给 Agent 的提示」时用。 */
  publicUrl: string;
  /** 当前运行的版本（提交号）。 */
  version: string;
}

/** POST /api/web/login */
export interface LoginRequest {
  username: string;
  password: string;
}
/** 登录、注册成功都返回它，并设置会话 cookie。 */
export interface AuthResponse {
  user: UserDTO;
  csrfToken: string;
}

/** GET /api/web/invites/:token（公开） */
export interface InviteCheckResponse {
  valid: boolean;
  expiresAt: string | null;
}

/** POST /api/web/register */
export interface RegisterRequest {
  token: string;
  username: string;
  password: string;
  email?: string | null;
}

/** POST /api/web/account/password；成功后其他设备的会话全部失效，当前会话保留。 */
export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface InviteDTO {
  id: string;
  note: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  usedByUsername: string | null;
  revokedAt: string | null;
  status: 'active' | 'used' | 'expired' | 'revoked';
}

/** POST /api/web/admin/invites 的响应：url 里带一次性令牌，只在这里出现一次。 */
export interface CreateInviteResponse {
  invite: InviteDTO;
  url: string;
}

/* ---------------- 空间、目录、key ---------------- */

export interface SpaceDTO {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  counts: {
    /** 未归档页面数 */
    pages: number;
    /** 待批阅（status=pending，未归档） */
    pending: number;
    /** 已批阅、等 Agent 取走（status=reviewed，未归档） */
    reviewed: number;
    archived: number;
    folders: number;
    /** 有效（未吊销）的 key 数 */
    keys: number;
  };
}

export interface FolderNodeDTO {
  id: string;
  name: string;
  path: string;
  parentId: string | null;
  /** 直接放在这个目录下、未归档的页面数 */
  pageCount: number;
  /** 这个目录及子孙目录下待批阅的页面数 */
  pendingCount: number;
  children: FolderNodeDTO[];
}

export interface FolderTreeResponse {
  /** 空间根下的一级目录（按名称排序），子目录在 children 里。 */
  folders: FolderNodeDTO[];
  /** 直接放在空间根下、未归档的页面数 */
  rootPageCount: number;
}

export interface ApiKeyDTO {
  id: string;
  name: string;
  /** 显示用前缀，例如 abk_7hq2k9mx */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** POST /api/web/spaces/:spaceId/keys 的响应：secret 是完整 key，只在这里出现一次。 */
export interface CreateApiKeyResponse {
  key: ApiKeyDTO;
  secret: string;
}

/* ---------------- 页面与批阅 ---------------- */

/** 界面和 API 上显示的页面状态。archived 优先于其他三种。 */
export type PageStatusDTO = 'pending' | 'reviewed' | 'collected' | 'archived';

export interface PageListItemDTO {
  id: string;
  slug: string | null;
  title: string;
  summary: string;
  status: PageStatusDTO;
  version: number;
  folderId: string | null;
  path: string;
  /** 当前版本的必答题数量（状态为 pending 时界面显示「n 项必答」）。 */
  requiredCount: number;
  /** 当前版本的来源 key 名称 */
  keyName: string | null;
  updatedAt: string;
}

/**
 * GET /api/web/spaces/:spaceId/pages?folderId=&status=
 * - 不传 folderId：整个空间（递归）；folderId=root：只看空间根下直接放的页面；folderId=fd_...：只看这个目录下直接放的页面。
 * - status：all（默认，不含已归档）| pending | reviewed | collected | archived
 * counts 是同一个 folderId 范围内各状态的数量，用于标签页上的数字。
 */
export interface PageListResponse {
  items: PageListItemDTO[];
  counts: { all: number; pending: number; reviewed: number; collected: number; archived: number };
}

export interface PageVersionInfoDTO {
  version: number;
  createdAt: string;
  keyName: string | null;
}

export interface ReviewDTO {
  id: string;
  version: number;
  state: 'draft' | 'submitted';
  verdict: Verdict | null;
  comment: string;
  answers: ReviewAnswers;
  updatedAt: string;
  submittedAt: string | null;
  collectedAt: string | null;
  collectedByKeyName: string | null;
}

export interface AnnotationDTO {
  id: string;
  version: number;
  anchor: AnnotationAnchor;
  kind: AnnotationKind;
  body: string;
  status: 'open' | 'resolved';
  agentReply: string | null;
  agentReplyVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /api/web/pages/:pageId?version=N（不传 version 为当前版本） */
export interface PageDetailResponse {
  page: PageListItemDTO & {
    space: { id: string; name: string };
    /** 面包屑：从一级目录到所在目录。根目录下为空数组。 */
    breadcrumbs: { id: string; name: string }[];
    versions: PageVersionInfoDTO[];
    /** 当前（最新）版本号；page.version 也等于它。 */
    currentVersion: number;
  };
  /** 正在查看的版本。 */
  version: {
    version: number;
    /** Markdown 原文。前端用 parseBriefing 解析后渲染。 */
    source: string;
    keyName: string | null;
    createdAt: string;
    /** 是否为当前版本；只有当前版本可以批阅。 */
    isCurrent: boolean;
  };
  /** 这个版本的批阅（草稿或已提交）；还没开始批为 null。 */
  review: ReviewDTO | null;
  /** 写在这个版本上的批注。 */
  annotations: AnnotationDTO[];
  /** 更早版本上、还没标为已解决的批注（侧栏「上一版的批注」），带 Agent 的回复。只在查看当前版本时返回，否则为空数组。 */
  previousAnnotations: AnnotationDTO[];
  /**
   * 上一个有批阅记录的版本的答案（草稿或已提交），用于在当前版本还没开始批时，
   * 按题目 id 预填并标「沿用上一版」。只在查看当前版本、且当前版本还没有批阅记录时返回，否则为 null。
   */
  previousReview: { version: number; answers: ReviewAnswers } | null;
}

/** PUT /api/web/pages/:pageId/review/draft：自动保存草稿。只能保存当前版本、未提交的批阅。 */
export interface SaveDraftRequest {
  version: number;
  answers: ReviewAnswers;
  comment: string;
}

/**
 * POST /api/web/pages/:pageId/review/submit
 * approve：必答题都要答完；reject：comment 必填；revise：至少一条批注或 comment。
 * version 不是当前版本时返回 409 version_conflict（Agent 刚发布了新版本）。
 */
export interface SubmitReviewRequest {
  version: number;
  verdict: Verdict;
  answers: ReviewAnswers;
  comment: string;
}

/** POST /api/web/pages/:pageId/review/reopen：「修改批阅」，Agent 取走后返回 409 already_collected。 */
export interface ReopenReviewRequest {
  version: number;
}

export interface ReviewMutationResponse {
  review: ReviewDTO;
  page: PageListItemDTO;
}

/** POST /api/web/pages/:pageId/annotations：只能写在当前版本、批阅未提交时。 */
export interface CreateAnnotationRequest {
  version: number;
  anchor: AnnotationAnchor;
  kind: AnnotationKind;
  body: string;
}

/** PATCH /api/web/annotations/:annotationId */
export interface UpdateAnnotationRequest {
  kind?: AnnotationKind;
  body?: string;
}

/** POST /api/web/annotations/:annotationId/resolve */
export interface ResolveAnnotationRequest {
  resolved: boolean;
}

export interface AnnotationResponse {
  annotation: AnnotationDTO;
}

/** POST /api/web/pages/:pageId/move */
export interface MovePageRequest {
  /** null 表示移到空间根下 */
  folderId: string | null;
}

export interface PageResponse {
  page: PageListItemDTO;
}

/** 通用的成功响应 */
export interface OkResponse {
  ok: true;
}
