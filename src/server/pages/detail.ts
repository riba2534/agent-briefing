/**
 * 网页的页面详情（PageDetailResponse）：版本列表、正在查看的版本、批阅、批注（含从更早版本带过来的，见 carry.ts）、
 * 上一版的批注和上一版的批阅，以及和上一版比改了什么（见 version-diff.ts）。
 */
import type { AppDeps } from '../context';
import type { AnnotationRow, FolderRow, PageRow, PageVersionRow, ReviewRow, SpaceRow } from '../auth/rows';
import { notFound } from '../lib/errors';
import type { AnnotationDTO, PageDetailResponse, PreviousReviewDTO } from '../../shared/web-api';
import { decisionsOfVersion, handedOver, toHandoverDTO } from './batches';
import { pageCarry, type PageCarry } from './carry';
import { getPageVersion, getReview, listAnnotations, parseAnswersJson, parseStoredAnchor } from './common';
import { loadPageListItem, toReviewDTO } from './dto';
import { itemCardFor, liveDetailOf } from './live';
import { versionType } from './page-type';
import { isLiveType, type BriefingBlock, type Decision } from '../../shared/briefing/types';
import { noteDTOs } from './notes';
import { seenReviews } from './seen';
import { versionDiffOf } from './version-diff';
import { boxTokenExpiry, issueBoxToken } from '../box/token';
import { BOX_PATH_PREFIX } from '../../shared/box';

function breadcrumbs(deps: AppDeps, folderId: string | null): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  let id = folderId;
  for (let guard = 0; id && guard < 32; guard++) {
    const f = deps.db.get<FolderRow>('SELECT * FROM folders WHERE id = ?', id);
    if (!f) break;
    out.unshift({ id: f.id, name: f.name });
    id = f.parent_id;
  }
  return out;
}

/** 按写的先后（created_at，再按 id）。 */
function byCreated(rows: AnnotationRow[]): AnnotationRow[] {
  return [...rows].sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1));
}

/** 某一版各题的题干、推荐和选项名。 */
function decisionsSeen(decisions: Iterable<Decision>): PreviousReviewDTO['decisions'] {
  return Object.fromEntries(
    [...decisions].map((d) => [
      d.id,
      { question: d.question, recommended: [...d.recommended], options: Object.fromEntries(d.options.map((o) => [o.id, o.label])) },
    ]),
  );
}

/**
 * 比 versionNo 早、最近一个有批阅记录的版本：答案、那一版没提交时的总评、各题的题干、推荐和选项名。
 * 那一版只是草稿时另带最近提交过批阅的那一版（lastSubmitted，细项要不要看一眼时也和它比，见 shared/briefing/minor.ts）。
 */
function previousReviewOf(deps: AppDeps, page: PageRow, versionNo: number, carry: PageCarry): PreviousReviewDTO | null {
  const [prev, submittedRow] = seenReviews(deps.db, page.id, versionNo);
  if (!prev) return null;
  const submitted = prev.state === 'submitted';
  const out: PreviousReviewDTO = {
    version: prev.version,
    answers: parseAnswersJson(prev.answers),
    comment: submitted ? '' : prev.comment,
    submitted,
    // 上一版这一次请求里多半已经解析过（带过来的批注要在上一版里定位），沿用同一份
    decisions: decisionsSeen(carry.parsed(prev.version)?.decisions ?? []),
  };
  if (submittedRow) {
    out.lastSubmitted = { version: submittedRow.version, answers: parseAnswersJson(submittedRow.answers), decisions: decisionsSeen(decisionsOfVersion(deps.db, page.id, submittedRow.version).values()) };
  }
  return out;
}

export function getPageDetail(deps: AppDeps, page: PageRow, requestedVersion: number | undefined): PageDetailResponse {
  const { db } = deps;
  const versionNo = requestedVersion ?? page.current_version;
  const version = getPageVersion(db, page.id, versionNo);
  if (!version) throw notFound('version_not_found', `第 ${versionNo} 版不存在`);
  const isCurrent = versionNo === page.current_version;

  const space = db.get<SpaceRow>('SELECT * FROM spaces WHERE id = ?', page.space_id)!;
  const versions = db.all<Pick<PageVersionRow, 'version' | 'created_at' | 'key_name'>>(
    'SELECT version, created_at, key_name FROM page_versions WHERE page_id = ? ORDER BY version',
    page.id,
  );
  const review = getReview(db, page.id, versionNo);
  const carry = pageCarry(deps, page);
  let annotations: AnnotationDTO[];
  let previousAnnotations: AnnotationDTO[] = [];
  let previousReview: PreviousReviewDTO | null = null;
  if (isCurrent) {
    // 这一版的批注，加上从更早版本带进来、还没搬的（这一版的批阅已提交时没有）；更早版本其余 open 的放「上一版的批注」
    const earlier = carry.earlierOpenRows();
    annotations = byCreated([...listAnnotations(db, page.id, versionNo), ...earlier.carried]).map((r) => carry.dto(r));
    previousAnnotations = earlier.others.map((r) => carry.dto(r));
    previousReview = previousReviewOf(deps, page, versionNo, carry);
  } else {
    // 旧版本：写在这一版的，加上原本写在这一版、后来搬到更新版本的（按原来的位置显示）
    const movedAway = db
      .all<AnnotationRow>('SELECT * FROM annotations WHERE page_id = ? AND version > ?', page.id, versionNo)
      .filter((r) => parseStoredAnchor(r.anchor).carried?.fromVersion === versionNo);
    annotations = byCreated([...listAnnotations(db, page.id, versionNo), ...movedAway]).map((r) => carry.dto(r, versionNo));
  }

  const pageItem = loadPageListItem(db, page.id);
  const currentType = pageItem.type ?? 'plan';
  return {
    page: {
      ...pageItem,
      space: { id: space.id, name: space.name },
      breadcrumbs: breadcrumbs(deps, page.folder_id),
      versions: versions.map((v) => ({ version: v.version, createdAt: v.created_at, keyName: v.key_name })),
      currentVersion: page.current_version,
    },
    version: {
      version: version.version,
      source: version.source_md,
      keyName: version.key_name,
      createdAt: version.created_at,
      isCurrent,
    },
    review: review ? toReviewDTO(review) : null,
    annotations,
    previousAnnotations,
    previousReview,
    versionDiff: versionDiffOf(deps, page.id, versionNo, carry.side),
    // 整页的，不受正在看哪一版影响；打开详情本身不标为已看（缓存的旧前端不显示 notes，不能替它标）
    notes: noteDTOs(db, page.id),
    // 按题提交：这一版已经交给 Agent 的题（锁住，整页结论只管其余的）；没有时为 null
    handover: toHandoverDTO(db, page.id, versionNo, handedOver(db, page.id, versionNo)),
    // 活页：卡片字段和挂在它下面的页面（按当前版本，看旧版本时也一样）
    live: isLiveType(currentType) ? liveDetailOf(deps, page, currentType) : null,
    // 方案、汇报：正在看的这一版用 item 挂的事项（批阅页的事项条）
    item: itemCardFor(deps, page, versionNo, versionType(db, page.id, versionNo)),
    // 盒子（html-box、mermaid、echarts）的地址：每个盒子一个令牌，iframe 只凭它加载，不带 cookie 也能取
    box: boxAccess(deps, page.id, versionNo, carry.parsed(versionNo)?.blocks ?? []),
  };
}

/** 第 version 版每个盒子的地址。没设 BOX_ORIGIN 时是站内路径（和页面同源），设了用那个源的完整地址。 */
function boxAccess(deps: AppDeps, pageId: string, version: number, blocks: readonly BriefingBlock[]): PageDetailResponse['box'] {
  const exp = boxTokenExpiry(deps.now());
  const urls: Record<string, string> = {};
  for (const b of blocks) {
    if (b.box) urls[b.id] = `${deps.config.boxOrigin ?? ''}${BOX_PATH_PREFIX}${issueBoxToken(deps, pageId, version, b.id, exp)}/${b.id}`;
  }
  return { urls, expiresAt: new Date(exp * 1000).toISOString() };
}
