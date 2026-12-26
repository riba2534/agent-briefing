/**
 * 网页接口（/api/web/*，会话 cookie + CSRF）的请求和响应类型。前后端共用，改动由 leader 负责。
 * 路由清单和错误码见 CONTRACT.md。时间字段都是 ISO 8601 UTC 字符串。
 */
import type {
  AnnotationAnchor,
  AnnotationKind,
  ApprovalInfo,
  BaseVerdict,
  DecisionAnswer,
  ItemState,
  LivePageType,
  PageType,
  ProjectInfo,
  QuickVerdict,
  ReviewAnswers,
  StageInfo,
  Verdict,
} from './briefing/types';
import type { VersionDiff } from './briefing/version-diff';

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
  /** 申请邀请码的入口是否打开（管理员可以在后台关闭）；关闭时登录页和注册页不显示入口。 */
  inviteRequestsOpen: boolean;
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

/**
 * GET /api/web/invites/:code（公开，按 IP 限速）：注册页预先检查邀请码。
 * :code 可以是邀请码（不区分大小写，可带连字符），也可以是旧邀请链接 /invite/<token> 里的令牌。
 */
export interface InviteCheckResponse {
  valid: boolean;
  /** 有效时的过期时间；长期有效为 null。无效时也是 null。 */
  expiresAt: string | null;
}

/**
 * POST /api/web/register（公开，按 IP 限速）：用邀请码注册，成功后直接登录（返回 AuthResponse）。
 * 邀请码无效、已用完、已过期或已吊销都返回 400 invalid_invite。
 */
export interface RegisterRequest {
  /** 邀请码，或旧邀请链接里的令牌。为兼容旧页面，服务端也接受字段名 token。 */
  code: string;
  username: string;
  password: string;
  email?: string | null;
}

/** POST /api/web/account/password；成功后其他设备的会话全部失效，当前会话保留。 */
export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

/* ---------------- 管理员：邀请码 ---------------- */

/** 有效、已用完、已过期、已吊销。同时满足多个时按 已吊销 > 已用完 > 已过期 的顺序取。 */
export type InviteStatusDTO = 'active' | 'exhausted' | 'expired' | 'revoked';

export interface InviteDTO {
  id: string;
  /** code：邀请码；link：上一版生成的一次性邀请链接（库里只有令牌哈希，看不到原文，不能复制）。 */
  kind: 'code' | 'link';
  /** 显示形式的邀请码 XXXX-XXXX-XXXX；kind=link 时为 null。 */
  code: string | null;
  /** 带邀请码预填的注册链接 <PUBLIC_URL>/register?code=XXXX-XXXX-XXXX；kind=link 时为 null。 */
  registerUrl: string | null;
  note: string;
  createdAt: string;
  createdByUsername: string | null;
  /** 长期有效为 null。 */
  expiresAt: string | null;
  maxUses: number;
  useCount: number;
  revokedAt: string | null;
  status: InviteStatusDTO;
  /** 用它注册的用户，按注册时间升序（被删除的用户不在里面）。 */
  users: { id: string; username: string; createdAt: string }[];
  /** 通过申请生成的邀请码：那条申请（申请被删除后为 null）。 */
  request: { id: string; name: string } | null;
}

/** GET /api/web/admin/invites → { items: InviteDTO[] }，按创建时间倒序。 */
export interface InviteListResponse {
  items: InviteDTO[];
}

/** POST /api/web/admin/invites */
export interface CreateInviteRequest {
  /** 备注：给谁用。最多 100 字，单行。 */
  note?: string;
  /** 可用次数 1–1000，默认 1。 */
  maxUses?: number;
  /** 有效期天数 1–365，null 表示长期；不传默认 7 天。 */
  expiresInDays?: number | null;
}

/** POST /api/web/admin/invites 的响应（201）。 */
export interface CreateInviteResponse {
  invite: InviteDTO;
}

/** POST /api/web/admin/invites/:inviteId/revoke → InviteResponse（已吊销、已用完、已过期的原样返回当前状态）。 */
export interface InviteResponse {
  invite: InviteDTO;
}

/* DELETE /api/web/admin/invites/:inviteId → OkResponse。还有效的邀请码要先吊销，否则 409 invite_active。 */

/* ---------------- 邀请申请 ---------------- */

export type InviteRequestStatusDTO = 'pending' | 'approved' | 'rejected';

/**
 * POST /api/web/invite-requests（公开）：提交申请。
 * 入口关闭时 403 requests_closed；按 IP 限速 429 rate_limited；待处理总数到上限时 429 too_many_pending。
 * website 是给机器人的隐藏字段，真人不会填；填了的请求返回看起来正常的 201，但不保存。
 */
export interface CreateInviteRequestRequest {
  name: string;
  contact: string;
  reason: string;
  website?: string;
}

/** 提交成功（201）：statusUrl 是申请人的专属查询链接 <PUBLIC_URL>/apply/<token>，只在这里出现一次。 */
export interface CreateInviteRequestResponse {
  statusUrl: string;
  token: string;
}

/**
 * GET /api/web/invite-requests/status/:token（公开，入口关闭时也能查）：申请人查看进度。
 * 不返回联系方式和申请理由。令牌不对时 404 request_not_found。
 */
export interface InviteRequestStatusResponse {
  status: InviteRequestStatusDTO;
  name: string;
  createdAt: string;
  decidedAt: string | null;
  /** 未通过时管理员填的原因（可能为 null）。 */
  rejectReason: string | null;
  /** 已通过时生成的邀请码；邀请码被删除后为 null（status 仍是 approved）。 */
  invite: { code: string; status: InviteStatusDTO; expiresAt: string | null; registerUrl: string } | null;
}

/** 管理员看到的申请。 */
export interface InviteRequestDTO {
  id: string;
  name: string;
  contact: string;
  reason: string;
  status: InviteRequestStatusDTO;
  createdAt: string;
  decidedAt: string | null;
  decidedByUsername: string | null;
  rejectReason: string | null;
  /** 通过时生成的邀请码（被删除后为 null）。 */
  invite: { id: string; code: string; status: InviteStatusDTO; useCount: number; maxUses: number } | null;
}

/** GET /api/web/admin/invite-requests：待处理的排前面（按提交时间升序），其余按处理时间倒序。 */
export interface InviteRequestListResponse {
  items: InviteRequestDTO[];
  /** 待处理的条数。 */
  pending: number;
  /** 申请入口是否打开。 */
  open: boolean;
}

/** GET /api/web/admin/invite-requests/summary：头像菜单上的待处理数。 */
export interface InviteRequestSummaryResponse {
  pending: number;
  open: boolean;
}

/** POST /api/web/admin/invite-requests/:requestId/approve：生成一个绑定这条申请的邀请码。只能处理待处理的申请，否则 409 request_decided。 */
export interface ApproveInviteRequestRequest {
  /** 默认 1。 */
  maxUses?: number;
  /** 默认 30 天；null 表示长期。 */
  expiresInDays?: number | null;
  /** 邀请码备注，默认「申请：<称呼>」。 */
  note?: string;
}

/** POST /api/web/admin/invite-requests/:requestId/reject：只能处理待处理的申请，否则 409 request_decided。 */
export interface RejectInviteRequestRequest {
  /** 给申请人看的一句原因，可为空，最多 200 字。 */
  reason?: string;
}

/** approve / reject 的响应。 */
export interface InviteRequestResponse {
  request: InviteRequestDTO;
}

/* DELETE /api/web/admin/invite-requests/:requestId → OkResponse。已生成的邀请码保留。 */

/** PUT /api/web/admin/invite-requests/settings：打开或关闭申请入口，返回当前状态。 */
export interface InviteRequestSettings {
  open: boolean;
}

/* ---------------- 管理员：用户 ---------------- */

/** 管理员看到的用户。 */
export interface AdminUserDTO extends UserDTO {
  /** 注册时用的邀请；管理员初始化的用户、邀请已被删除时为 null。code 为 null 表示旧的邀请链接。 */
  invite: { id: string; code: string | null; note: string } | null;
}

/** GET /api/web/admin/users，按注册时间升序。 */
export interface AdminUserListResponse {
  items: AdminUserDTO[];
}

/**
 * DELETE /api/web/admin/users/:userId：删除用户和他的全部空间、页面、key、会话。
 * 不能删自己（400 cannot_delete_self）和管理员（400 cannot_delete_admin）；confirmUsername 要和用户名一致（400 confirm_mismatch）。
 */
export interface DeleteUserRequest {
  confirmUsername: string;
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
    /** 待处理（status=pending，未归档），方案和汇报都算 */
    pending: number;
    /** pending 里当前版本是汇报的（待阅）；pending - pendingReports 是要做决定的方案。旧服务端不返回 */
    pendingReports?: number;
    /** 已批阅、等 Agent 取走（status=reviewed，未归档） */
    reviewed: number;
    archived: number;
    folders: number;
    /** 有效（未吊销）的 key 数 */
    keys: number;
    /** 有 Agent 新回复或新进展（机主还没看过）的页面数，不含已归档。旧服务端不返回。 */
    unseenNotes?: number;
    /** 未归档的活页（事项和展示页）数；大于 0 时进入空间默认落在看板。旧服务端不返回。 */
    live?: number;
    /** 未归档、还没完结的事项数（空间卡片上的「事项 N 件」）。旧服务端不返回。 */
    items?: number;
    /** 其中等你（state: needs_you）的事项数。旧服务端不返回。 */
    itemsNeedYou?: number;
  };
  /**
   * 空间里的工作台（发过快照或模板才有），先建的在前，侧栏据此显示入口。没有时不带；旧服务端不返回。
   * hasSnapshot：发没发过快照，只存了模板的是 false，打开是空页，不当空间的默认入口。旧服务端不返回，当作有。
   */
  dashboards?: { slug: string; hasSnapshot?: boolean }[];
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
  /** 页面最近一次变动的时间：发布新版本、提交、撤回、取走、移动、归档、恢复都会改它。 */
  updatedAt: string;
  /**
   * Agent 发布当前版本的时间。待处理队列按它从早到晚排（最早来的在前），其他列表按它从新到旧排；取走、移动、归档、恢复都不改它。
   * 旧服务端不返回，前端用 updatedAt 代替。
   */
  publishedAt?: string;
  /**
   * 当前版本的类型：plan 方案、report 汇报、item 事项、display 展示页。旧服务端不返回，按 plan 处理。
   * 事项和展示页（活页）不批阅：status 是库里存的 collected（已归档时 archived），新前端按 type 显示，不显示批阅状态。
   */
  type?: PageType;
  /** 事项的状态（type 为 item 时才有）。旧服务端不返回。 */
  state?: ItemState;
  /**
   * Agent 写的回复和进展（见 AgentNoteDTO）：count 总条数，unseen 机主还没看过的条数，latest 最新一条的开头。
   * 页面没有回复和进展时为 null；旧服务端不返回。
   */
  notes?: PageNotesSummaryDTO | null;
  /**
   * 按题提交：当前版本已经交给 Agent 的题数（含之前版本交的、题目没变的）和题目总数（列表上「已交 6/9」），
   * 以及当前版本交过几批（大于 0 表示这一版交了一部分；提交后自动进入下一份时跳过这样的页面）。
   * 没有交过任何一题时不返回；旧服务端不返回。
   */
  handover?: PageHandoverSummaryDTO;
  /**
   * 方案的审批信息（front matter 的 approval：动作、对象、同意后谁做、风险），硬边界动作的 executor 一律是 owner。
   * 没写、不是方案时不返回；旧服务端不返回。
   */
  approval?: ApprovalInfo;
}

export interface PageHandoverSummaryDTO {
  done: number;
  total: number;
  batches: number;
}

export interface PageNotesSummaryDTO {
  count: number;
  unseen: number;
  latest: {
    kind: AgentNoteKind;
    /** 最新一条文字的开头，最多 80 个字（码点），去掉换行；截断时末尾带「…」。 */
    excerpt: string;
    createdAt: string;
  };
}

/**
 * GET /api/web/spaces/:spaceId/pages?folderId=&status=&type=
 * 顺序：status=pending 按 publishedAt 从早到晚（最早来的在前，是待处理队列的顺序），其他按 publishedAt 从新到旧；同一时间按 id。
 * - 不传 folderId：整个空间（递归）；folderId=root：只看空间根下直接放的页面；folderId=fd_...：只看这个目录下直接放的页面。
 * - status：all（默认，不含已归档）| pending | reviewed | collected | archived。活页（事项、展示页）只在 all 和 archived 里。
 * - type：不传为全部；plan 只看方案；report 只看汇报；item 只看事项；display 只看展示页（按当前版本的类型）。其他值 400 invalid_request。
 * counts 是同一个 folderId、同一个 type 范围内各状态的数量，用于状态标签页上的数字（活页只算进 all 和 archived）。
 * typeCounts 是同一个 folderId、同一个 status 范围内各类型有多少，用于类型筛选上的数字。
 */
export interface PageListResponse {
  items: PageListItemDTO[];
  counts: { all: number; pending: number; reviewed: number; collected: number; archived: number };
  /** 旧服务端不返回；item、display 更早的服务端也不返回。 */
  typeCounts?: { plan: number; report: number; item?: number; display?: number };
}

/**
 * 页面来到队列的时间：Agent 发布当前版本的时间（publishedAt）。取走、移动、归档、恢复、撤回都不改它。
 * 旧服务端不返回 publishedAt，用 updatedAt 代替。
 */
export function arrivedAt(p: Pick<PageListItemDTO, 'publishedAt' | 'updatedAt'>): string {
  return p.publishedAt ?? p.updatedAt;
}

/** 列表的类型筛选：all 为全部，其余只看这一类（按当前版本的类型）。 */
export const PAGE_TYPE_FILTERS = ['all', 'plan', 'report', 'item', 'display'] as const satisfies readonly ('all' | PageType)[];
export type PageTypeFilter = (typeof PAGE_TYPE_FILTERS)[number];

export function isPageTypeFilter(v: string): v is PageTypeFilter {
  return (PAGE_TYPE_FILTERS as readonly string[]).includes(v);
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
  /**
   * 结论里缓存的旧前端认得的三种：「不归我管，别跟了」「先放着」在这里是 reject（旧前端显示成「否决」），
   * 真实的结论在 exactVerdict。新前端用 verdictOf() 取。
   */
  verdict: BaseVerdict | null;
  /** 结论是 not_mine / on_hold 时才有。旧服务端不返回。 */
  exactVerdict?: QuickVerdict;
  comment: string;
  answers: ReviewAnswers;
  updatedAt: string;
  submittedAt: string | null;
  collectedAt: string | null;
  collectedByKeyName: string | null;
}

/** 批阅的结论（五种之一）：not_mine / on_hold 在 exactVerdict 里，其余就是 verdict。草稿、没有批阅为 null。 */
export function verdictOf(review: Pick<ReviewDTO, 'verdict' | 'exactVerdict'> | null | undefined): Verdict | null {
  return review?.exactVerdict ?? review?.verdict ?? null;
}

/**
 * 从更早版本带过来的批注在所属版本里怎么定位的：
 * quote 按引用的原文找到了；block 找到了内容相同的段落；section 原文没找到，挂在同名章节的标题上；page 都没找到，挂在整页（anchor.block 为空字符串）。
 */
export type AnnotationPlacement = 'quote' | 'block' | 'section' | 'page';

export interface AnnotationDTO {
  id: string;
  /** 所属版本：会随这一版的批阅提交给 Agent。从更早版本带过来、还没提交的批注，这里是它要跟着提交的版本。 */
  version: number;
  /**
   * anchor 按所属版本（version）的块编号；查看旧版本时，写在那一版、后来带到更新版本的批注按写的那一版定位。
   * 挂在整页时 block 为空字符串。
   */
  anchor: AnnotationAnchor;
  kind: AnnotationKind;
  body: string;
  status: 'open' | 'resolved';
  agentReply: string | null;
  agentReplyVersion: number | null;
  createdAt: string;
  updatedAt: string;
  /** 原本写在第几版。小于 version 表示是从更早版本带过来的（写的那一版没有随批阅提交）。 */
  fromVersion: number;
  /** 从更早版本带过来时在所属版本里的定位方式；不是带过来的为 null。 */
  placement: AnnotationPlacement | null;
  /** 已经随批阅提交给 Agent：version 那一版的批阅已提交。 */
  submitted: boolean;
}

/** 盒子的地址（PageDetailResponse.box）。 */
export interface BoxAccessDTO {
  /**
   * 这一版每个盒子的地址：块 id → /api/box/<令牌>/<块 id>（设了 BOX_ORIGIN 时是那个源上的完整地址）。
   * 每个盒子的令牌只能取它自己；没有盒子时是空对象。
   */
  urls: Record<string, string>;
  /** 令牌的过期时间（ISO 8601）。 */
  expiresAt: string;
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
  /**
   * 属于这个版本的批注（version 等于这一版），按写的先后。
   * 查看当前版本、且这一版的批阅还没提交时，也包括从更早版本带过来、还没发给 Agent 的批注（fromVersion 小于 version，anchor 已按这一版重新定位）。
   * 查看旧版本时，也包括写在这一版、后来带到更新版本的批注（version 大于这一版，anchor 按这一版定位）。
   */
  annotations: AnnotationDTO[];
  /**
   * 更早版本上、还没标为已解决的批注（侧栏「上一版的批注」），带 Agent 的回复。只在查看当前版本时返回，否则为空数组。
   * submitted 为 true 的已经发给 Agent；为 false 的是没随批阅提交过、又没能带进这一版的（这一版已经提交了），Agent 发布下一版时会带过去。
   */
  previousAnnotations: AnnotationDTO[];
  /**
   * 最近一个有批阅记录的更早版本（草稿或已提交）。只在查看当前版本时返回（这一版已有批阅记录时也返回），否则为 null。
   * 当前版本还没开始批时，按题目 id 预填 answers 并标「沿用第 N 版」，comment 不为空时预填总评。
   */
  previousReview: PreviousReviewDTO | null;
  /**
   * 正在看的这一版和紧挨着的上一版比改了什么（章节、选择题、页头字段）。第 1 版、上一版读不出来时为 null；
   * 旧服务端不返回（undefined），前端按没有处理。查看旧版本时也返回（和那一版的上一版比）。
   */
  versionDiff?: VersionDiff | null;
  /**
   * Agent 写给这个页面的回复和进展（不分版本，整页的，按写的先后）。没有时为空数组；旧服务端不返回（undefined）。
   * 不受正在看哪一版影响：看旧版本时也返回整页的。
   */
  notes?: AgentNoteDTO[];
  /**
   * 按题提交：正在看的这一版已经交给 Agent 的题（这一版先交的几批，加上之前版本交的、题目一直没变的）。
   * 这些题锁住不能再改；整页结论只管其余的题。没有交过任何一题时为 null；旧服务端不返回（undefined）。
   */
  handover?: HandoverDTO | null;
  /** 页面当前是活页（事项、展示页）时：卡片字段和挂在它下面的方案、汇报。方案、汇报为 null；旧服务端不返回。 */
  live?: LiveDetailDTO | null;
  /** 方案、汇报用 front matter 的 item 挂在某件事项上时，那件事项的卡片（批阅页的事项条）。没挂或找不到为 null；旧服务端不返回。 */
  item?: LiveCardDTO | null;
  /**
   * 这一版的盒子（```html-box、```mermaid、```echarts）从哪里加载：页面用 iframe 打开 box.urls[块 id]。
   * 令牌绑定这个页面、正在看的这一版和那个盒子，12 小时后过期，服务端重启后也失效（盒子加载失败时重新取一次详情）。
   * 旧服务端不返回（undefined），前端把盒子按普通代码块显示。
   */
  box?: BoxAccessDTO;
}

/* ---------------- 活页（事项、展示页）和看板 ---------------- */

/** 看板上的一张卡（事项或展示页），也用在活页的页头和批阅页的事项条上。时间都是 ISO 8601 UTC。 */
export interface LiveCardDTO {
  id: string;
  slug: string | null;
  type: LivePageType;
  title: string;
  /** 事项的现状一句话；展示页的摘要。 */
  summary: string;
  version: number;
  /** 所在目录。 */
  path: string;
  /** 事项的状态；展示页为 null。 */
  state: ItemState | null;
  /** 事项的阶段条；没写、展示页为 null。 */
  stage: StageInfo | null;
  /** 事项的下一步；没写、展示页为 null。 */
  next: string | null;
  /** 事项的截止日期 YYYY-MM-DD；没写、展示页为 null。 */
  due: string | null;
  /** 预期多久更新一次（30m、4h、1d）；没写为 null。 */
  refresh: string | null;
  /** 当前这个 state 从什么时候开始（往回找连续同一 state 的最早那一版的发布时间）；展示页为 null。 */
  stateSince: string | null;
  /** 当前版本的发布时间。 */
  publishedAt: string;
  /** 最近更新：当前版本的发布时间和 Agent 最近一条进展的时间里较晚的那个。 */
  lastUpdate: string;
  /** 可能过时：写了 refresh 时超过 1.5 倍没更新；事项没写 refresh、还在等你 / 在做 / 等外部时超过 72 小时没更新。 */
  stale: boolean;
  /** 已归档（看板上不出现；活页详情、事项条上要说明）。 */
  archived: boolean;
  /** 挂在这件事项下、还在待处理队列里的方案和汇报（最早来的在前）。展示页为空数组。approval 是方案的审批信息（没写为 null，旧服务端不返回）。 */
  pending: { id: string; title: string; type: 'plan' | 'report'; approval?: ApprovalInfo | null }[];
  /** Agent 的回复和进展的摘要（unseen 是机主还没看过的条数）；没有为 null。 */
  notes: PageNotesSummaryDTO | null;
  /** 事项的项目信息（front matter 的 project，Agent 本地策略的展示副本）；没写、展示页为 null；旧服务端不返回。 */
  project?: ProjectInfo | null;
}

/** 挂在某件事项下的一份方案或汇报（活页详情的「相关页面」）。 */
export interface RelatedPageDTO {
  id: string;
  title: string;
  summary: string;
  type: 'plan' | 'report';
  status: PageStatusDTO;
  version: number;
  publishedAt: string;
  /** 当前版本已经提交的结论；还没提交为 null。 */
  verdict: Verdict | null;
  /** 方案当前版本的审批信息；没写、汇报为 null；旧服务端不返回。 */
  approval?: ApprovalInfo | null;
}

export interface LiveDetailDTO {
  card: LiveCardDTO;
  /** 挂在这件事项下的方案和汇报（当前版本的 item 是它的 slug），待处理的在前（最早来的在前），其余最新发布的在前；不含已归档。展示页为空数组。 */
  related: RelatedPageDTO[];
}

/**
 * GET /api/web/spaces/:spaceId/board：空间的看板。只含未归档的活页。
 * items 包括已完结的；按列分组、列内排序由前端做（src/shared/live.ts 的 boardColumns），这里按最近更新从新到旧。
 */
export interface BoardResponse {
  /** 展示页，最近更新的在前。 */
  displays: LiveCardDTO[];
  /** 事项，最近更新的在前。 */
  items: LiveCardDTO[];
  /**
   * 待处理的方案和汇报：份数、其中汇报几份、队首（最早来的一份，「开始处理」打开它；没有为 null）。
   * approvals：其中带审批信息（approval）的方案几份；ownerActions：其中同意后要你本人手动做的几份（硬边界动作都算）。旧服务端不返回这两个。
   */
  pending: { count: number; reports: number; first: string | null; approvals?: number; ownerActions?: number };
}

/* ---------------- 项目时间线 ---------------- */

/**
 * 时间线上的一条：
 * - item_version：事项发了一版（第 1 版是「建立」）；changes 是这一版写的「改了什么」。
 * - state_change：事项的 state 变了（from → to）。
 * - project_change：项目的阶段、环境、自动化等级或策略版本变了（changed 列出变了的字段和前后的值）。
 * - progress：Agent 写的一条进展（POST …/notes 不带 reply_to）。
 * - page_published：挂在这件事项下的方案、汇报发了一版。
 * - review_batch：用户按题先交了几题。
 * - review_submitted：用户提交了结论（汇报是「已阅」）。
 * - review_collected：Agent 取走了结果。
 * - page_archived：挂在下面的方案、汇报被归档。
 */
export type TimelineEventKind =
  | 'item_version'
  | 'state_change'
  | 'project_change'
  | 'progress'
  | 'page_published'
  | 'review_batch'
  | 'review_submitted'
  | 'review_collected'
  | 'page_archived';

/** project_change 里变了的一项。 */
export interface ProjectFieldChange {
  field: 'phase' | 'env' | 'automation' | 'policy_rev';
  from: string | null;
  to: string | null;
}

/** 时间线上一条记录里提到的方案、汇报。 */
export interface TimelinePageRef {
  id: string;
  slug: string | null;
  title: string;
  type: 'plan' | 'report';
}

export interface TimelineEventDTO {
  /** 稳定的 id（同一条记录每次都一样），翻页游标用它。 */
  id: string;
  kind: TimelineEventKind;
  /** 发生时间（ISO 8601 UTC）。 */
  at: string;
  /** 一句话说明，例如「发布第 3 版」「Agent 在做 → 等你」「你同意了：备份保留多久」。 */
  title: string;
  /** 补充：这一版的 changes、进展的正文、按题交的几题……；没有为 null。 */
  detail: string | null;
  /** 事项或挂着的页面的第几版；进展是写的时候页面的版本。 */
  version: number | null;
  /** state_change 的前后状态。 */
  state?: { from: ItemState | null; to: ItemState | null };
  /** project_change 变了的字段。 */
  changed?: ProjectFieldChange[];
  /** 挂着的方案、汇报（page_published、review_*、page_archived）。 */
  page?: TimelinePageRef;
  /** review_submitted 的结论（汇报是 acknowledged）。 */
  verdict?: Verdict | 'acknowledged';
  /** page_published 那一版方案的审批信息。 */
  approval?: ApprovalInfo | null;
  /** 进展带的链接（只有 http(s)；label 为 null 时显示域名）。 */
  links?: { url: string; label: string | null }[];
}

/**
 * GET /api/web/pages/:pageId/timeline?limit=&before=：事项的时间线，新的在前。
 * nextCursor 是下一页（更早的）的游标，传给 before；没有更早的为 null。只有事项有时间线（别的类型 400 not_item）。
 */
export interface ProjectTimelineResponse {
  events: TimelineEventDTO[];
  nextCursor: string | null;
}

/** 交给 Agent 的一题。 */
export interface HandedOverDTO {
  /** 交在哪一版：小于正在看的这一版时，是之前的版本交的、题目一直没变（界面上写「已交（第 N 版）」）。 */
  version: number;
  /** 那一版的第几批。 */
  batch: number;
  submittedAt: string;
  /** Agent 取走的时间；还没取走为 null（取走之前可以撤回）。 */
  collectedAt: string | null;
  /** 交出去时的答案。 */
  answer: DecisionAnswer;
}

export interface HandoverDTO {
  /** 键是题目 id。 */
  decisions: Record<string, HandedOverDTO>;
  /** 正在看的这一版交过几批（不含整页结论）。 */
  batches: number;
  /** 其中 Agent 还没取走的批数；撤回时一起撤回。 */
  uncollected: number;
}

/* ---------------- Agent 的回复和进展 ---------------- */

/**
 * Agent 不发新版本时写给机主的话：progress 进展（例如「已按你的选择执行，PR #123 已合并」）；
 * comment_reply 回复机主某一版的总评；annotation_reply 回复某条批注。
 * 发新版本时 front matter 的 replies 回复总评，也存成 comment_reply（version 是新版本号）。
 */
export type AgentNoteKind = 'progress' | 'comment_reply' | 'annotation_reply';

export interface AgentNoteDTO {
  /** nt_ 开头。 */
  id: string;
  kind: AgentNoteKind;
  /** 写的时候页面是第几版。 */
  version: number;
  /** 纯文本，可多行（最多 1000 字）。渲染时 http(s) 地址显示成链接、旁边标域名；不解析 Markdown，原始 HTML 不会出现。 */
  text: string;
  /** Agent 附的链接（最多 5 个），只有 http(s)；label 为 null 时显示域名。 */
  links: { url: string; label: string | null }[];
  /** comment_reply：被回复的总评（第几版、机主写的原文）。其他类型为 null。 */
  comment: { version: number; text: string } | null;
  /**
   * annotation_reply：被回复的批注（id、写在第几版、类型、选中的原文、批注内容）。其他类型、批注已不存在时为 null。
   * quote 是整段批注时为 null。
   */
  annotation: { id: string; version: number; kind: AnnotationKind; quote: string | null; body: string } | null;
  /** 写它的 key 的名称（key 被删后仍保留）。 */
  keyName: string | null;
  createdAt: string;
  /** 机主在网页上看过（POST /api/web/pages/:pageId/notes/seen 标记过）。 */
  seen: boolean;
}

/**
 * POST /api/web/pages/:pageId/notes/seen：机主看到了这些回复和进展。upTo 是前端显示出来的最新一条的 createdAt，
 * 这个时间及之前写的都标为已看（之后才写的不标，免得没显示出来就算看过）。返回这个页面还剩几条没看。
 * 只改已读状态，不改页面状态、更新时间和队列顺序。
 */
export interface MarkNotesSeenRequest {
  upTo: string;
}
export interface MarkNotesSeenResponse {
  unseen: number;
}

export interface PreviousReviewDTO {
  version: number;
  answers: ReviewAnswers;
  /** 那一版没有提交时写的总评（没随批阅发给 Agent）；那一版已提交时为空字符串。 */
  comment: string;
  /** 那一版的批阅提交了没有。 */
  submitted: boolean;
  /**
   * 那一版各题的题干、推荐和选项名，键是题目 id：用来判断题目有没有换（题干或所选选项的文字变了就不沿用答案）、
   * 推荐有没有变（「推荐已改为 …」），以及说明沿用的选项在这一版已经不存在。options 的键是选项 id，值是选项名。
   */
  decisions: Record<string, { question: string; recommended: string[]; options: Record<string, string> }>;
  /**
   * 那一版只是草稿时，最近提交过批阅的那一版的答案和各题（结构同上）。细项要不要机主看一眼也和它比（推荐和他提交时见到的不一样、
   * 他当时答过），见 shared/briefing/minor.ts。那一版已提交、或者更早没有提交过时不带；旧服务端不返回。
   */
  lastSubmitted?: { version: number; answers: ReviewAnswers; decisions: PreviousReviewDTO['decisions'] };
}

/** PUT /api/web/pages/:pageId/review/draft：自动保存草稿。只能保存当前版本、未提交的批阅。 */
export interface SaveDraftRequest {
  version: number;
  answers: ReviewAnswers;
  comment: string;
}

/**
 * POST /api/web/pages/:pageId/review/submit
 * approve：必答题都要答完；reject：comment 必填；revise：至少一条批注或 comment；
 * not_mine（不归我管，别跟了）、on_hold（先放着）：不要求作答、总评和批注，答了的题照草稿的规则检查。
 * version 不是当前版本时返回 409 version_conflict（Agent 刚发布了新版本）。
 * 汇报（这一版的 type 为 report）：前端传 approve，表示「已阅」，批注和总评都可以为空。服务端对汇报一律按 approve 存
 * （还在用缓存旧前端的浏览器可能传 revise / reject），不检查必答和总评；返回的 review.verdict 也是 approve。
 * 给 Agent 的结果里，汇报这一版的 approve 显示为 acknowledged（已阅）。
 */
export interface SubmitReviewRequest {
  version: number;
  verdict: Verdict;
  answers: ReviewAnswers;
  comment: string;
}

/**
 * POST /api/web/pages/:pageId/review/reopen：「修改批阅」「撤回」。把这一版 Agent 还没取走的都撤回：
 * 已提交的整页结论回到草稿，按题提交还没取走的几批删掉（那几题回到可以改的草稿）。已经取走的不动。
 * 整页结论已被取走返回 409 already_collected；没有可撤回的返回 409 review_not_submitted。
 */
export interface ReopenReviewRequest {
  version: number;
}

export interface ReviewMutationResponse {
  review: ReviewDTO;
  page: PageListItemDTO;
  /** 提交、撤回之后这一版已经交给 Agent 的题（见 PageDetailResponse.handover）。旧服务端不返回。 */
  handover?: HandoverDTO | null;
}

/**
 * POST /api/web/pages/:pageId/review/handover：按题提交，先把 ids 这几题交给 Agent，其余的留着以后再批。
 * answers、comment 是当前的整份草稿（一起存下，和存草稿一样）。规则：
 * - 只用于方案、当前版本、整页结论还没提交、页面没归档；这一版至少要有两道题；
 * - ids 里每题都要答了或写了备注（canHandOver），按提交的规则检查（多选要够下限）；
 * - 已经交过的题 409 already_handed_over（别的设备刚交过，刷新后再交）；
 * - 交完至少还要剩一道题没交（全部交完用整页结论）：否则 400 handover_all。
 * 批注和总评不随这一批交出，留到整页提交时一起交。撤回用 POST …/review/reopen（Agent 取走之前，撤回全部还没取走的）。
 */
export interface HandOverRequest {
  version: number;
  ids: string[];
  answers: ReviewAnswers;
  comment: string;
}

/** POST /api/web/pages/:pageId/annotations：只能写在当前版本、批阅未提交时。 */
export interface CreateAnnotationRequest {
  version: number;
  anchor: AnnotationAnchor;
  kind: AnnotationKind;
  body: string;
}

/**
 * PATCH /api/web/annotations/:annotationId。
 * 删除（DELETE 同一地址）没有请求体，页面所在的版本放在查询参数 `?pageVersion=` 里，规则和这里的 pageVersion 一样。
 */
export interface UpdateAnnotationRequest {
  kind?: AnnotationKind;
  body?: string;
  /**
   * 页面所在的版本（正在看的那一版）。传了且不是当前版本（Agent 已经发了新版本）时 409 `version_conflict`，
   * 和新建批注、存草稿、提交的版本冲突一样（currentVersion 是最新版本号），不管这条批注写在哪一版、是不是从更早版本带过来的。
   * 不传时不查（缓存的旧前端），按批注本身能不能改判断。
   */
  pageVersion?: number;
}

/** POST /api/web/annotations/:annotationId/resolve */
export interface ResolveAnnotationRequest {
  resolved: boolean;
  /**
   * 页面所在的版本，规则同 UpdateAnnotationRequest.pageVersion：在最新版本的侧栏里操作，
   * 页面停在旧版本时 409 `version_conflict`（先刷新，看到 Agent 在新版本里的回复再决定）。
   */
  pageVersion?: number;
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
