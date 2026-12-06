/**
 * 网页的页面详情（PageDetailResponse）：版本列表、正在查看的版本、批阅、批注、
 * 上一版的批注和上一版的答案。
 */
import type { AppDeps } from '../context';
import type { AnnotationRow, FolderRow, PageRow, PageVersionRow, ReviewRow, SpaceRow } from '../auth/rows';
import { notFound } from '../lib/errors';
import type { PageDetailResponse } from '../../shared/web-api';
import { getPageVersion, getReview, listAnnotations, parseAnswersJson } from './common';
import { loadPageListItem, toAnnotationDTO, toReviewDTO } from './dto';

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
  const annotations = listAnnotations(db, page.id, versionNo);
  const previousAnnotations = isCurrent
    ? db.all<AnnotationRow>(
        `SELECT * FROM annotations WHERE page_id = ? AND version < ? AND status = 'open' ORDER BY version, created_at, id`,
        page.id,
        versionNo,
      )
    : [];
  let previousReview: PageDetailResponse['previousReview'] = null;
  if (isCurrent && !review) {
    const prev = db.get<ReviewRow>(
      'SELECT * FROM reviews WHERE page_id = ? AND version < ? ORDER BY version DESC LIMIT 1',
      page.id,
      versionNo,
    );
    // 过渡实现：子项 C 补上 comment / decisions，并在当前版本已有批阅时也返回
    if (prev) previousReview = { version: prev.version, answers: parseAnswersJson(prev.answers), comment: '', submitted: prev.state === 'submitted', decisions: {} };
  }

  return {
    page: {
      ...loadPageListItem(db, page.id),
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
    annotations: annotations.map(toAnnotationDTO),
    previousAnnotations: previousAnnotations.map(toAnnotationDTO),
    previousReview,
  };
}
