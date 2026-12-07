/**
 * 按题提交：一页多题时先把答好的几题交给 Agent（一批），其余的以后再交，或者给整页结论。
 *
 * - 每一批存在 review_batches（见 schema.ts 第 4 版）：交了哪几题、各题当时的答案（之后不能再改）、提交和取走的时间。
 *   整页结论仍是 reviews 那一行，只管还没交的题；给 Agent 时算作这一版的最后一批（序号 = 这一版的批数 + 1）。
 * - 「已经交给 Agent 的题」= 这一版各批里的题 + 之前版本交的、到这一版题目一直没变的题（sameDecisionFor，逐版比较）。
 *   这些题锁住：存草稿、整页提交时都按交出去的答案，不按前端传的。
 * - 不用按题提交的页面这张表里没有行，所有逻辑都和以前一样。
 */
import type { Db } from '../db/db';
import type { PageRow, ReviewBatchRow, ReviewRow } from '../auth/rows';
import { VersionCache } from '../lib/version-cache';
import { parseBriefing } from '../../shared/briefing';
import { sameDecisionFor } from '../../shared/briefing/answers';
import type { Decision, DecisionAnswer, ReviewAnswers } from '../../shared/briefing/types';
import type { HandoverDTO, PageHandoverSummaryDTO } from '../../shared/web-api';
import { getPageVersion, parseAnswersJson } from './common';

/** 交给 Agent 的一题。 */
export interface HandedOver {
  /** 交在哪一版（小于正在看的这一版：之前的版本交的，题目一直没变）。 */
  version: number;
  /** 那一版的第几批。 */
  batch: number;
  batchId: string;
  submittedAt: string;
  collectedAt: string | null;
  answer: DecisionAnswer;
}

/** 键是题目 id。 */
export type HandedOverMap = Map<string, HandedOver>;

/**
 * 每一版的选择题（解析原文，按文档顺序）；page_versions 只插入不修改，按 (页面, 版本) 缓存在进程内。
 * 只取选择题，不需要错误项里的说明文档链接，所以不用 parseSource。
 */
const decisionCache = new VersionCache<Map<string, Decision>>(2000);

export function decisionsOfVersion(db: Db, pageId: string, version: number): Map<string, Decision> {
  const hit = decisionCache.get(db, pageId, version);
  if (hit) return hit;
  const row = getPageVersion(db, pageId, version);
  const map = new Map((row ? parseBriefing(row.source_md).decisions : []).map((d) => [d.id, d]));
  decisionCache.set(db, pageId, version, map);
  return map;
}

/** 某一版的各批，按序号。 */
export function listBatches(db: Db, pageId: string, version: number): ReviewBatchRow[] {
  return db.all<ReviewBatchRow>('SELECT * FROM review_batches WHERE page_id = ? AND version = ? ORDER BY seq', pageId, version);
}

/** 一批的答案（只留题目 id 为键的对象；损坏的数据按空处理）。 */
export function batchAnswers(row: Pick<ReviewBatchRow, 'answers'>): ReviewAnswers {
  return parseAnswersJson(row.answers);
}

/** 某一版有没有 Agent 还没取走的批次。 */
export function hasUncollectedBatch(db: Db, pageId: string, version: number): boolean {
  return !!db.get('SELECT 1 FROM review_batches WHERE page_id = ? AND version = ? AND collected_at IS NULL LIMIT 1', pageId, version);
}

/** 某一版交过几批（不含整页结论）。 */
export function batchCount(db: Db, pageId: string, version: number): number {
  return db.get<{ n: number }>('SELECT COUNT(*) AS n FROM review_batches WHERE page_id = ? AND version = ?', pageId, version)?.n ?? 0;
}

function handedOverOf(row: ReviewBatchRow, answer: DecisionAnswer): HandedOver {
  return { version: row.version, batch: row.seq, batchId: row.id, submittedAt: row.submitted_at, collectedAt: row.collected_at, answer };
}

/**
 * 第 version 版已经交给 Agent 的题：这一版各批里的，加上之前版本交的、一版一版比下来题目都没变的。
 * 某一版里题目变了（或被删掉）就断开：之后的版本不再算已交，即使后来又改回去了。
 */
export function handedOver(db: Db, pageId: string, version: number): HandedOverMap {
  const rows = db.all<ReviewBatchRow>(
    'SELECT * FROM review_batches WHERE page_id = ? AND version <= ? ORDER BY version, seq',
    pageId,
    version,
  );
  let held: HandedOverMap = new Map();
  let i = 0;
  let v = rows[0]?.version ?? version + 1;
  while (v <= version) {
    for (; i < rows.length && rows[i]!.version === v; i++) {
      const row = rows[i]!;
      for (const [id, answer] of Object.entries(batchAnswers(row))) held.set(id, handedOverOf(row, answer));
    }
    if (v === version) break;
    if (held.size === 0) {
      // 没有要往后带的：直接跳到下一批所在的版本
      v = i < rows.length ? rows[i]!.version : version + 1;
      continue;
    }
    const before = decisionsOfVersion(db, pageId, v);
    const now = decisionsOfVersion(db, pageId, v + 1);
    const next: HandedOverMap = new Map();
    for (const [id, h] of held) {
      const b = before.get(id);
      const n = now.get(id);
      if (b && n && sameDecisionFor(b, n, h.answer)) next.set(id, h);
    }
    held = next;
    v++;
  }
  return held;
}

/** 答案里锁住的题换成交出去的答案（存草稿、整页提交时用）。 */
export function withHandedOver(answers: ReviewAnswers, held: HandedOverMap): ReviewAnswers {
  if (held.size === 0) return answers;
  const out: ReviewAnswers = { ...answers };
  for (const [id, h] of held) out[id] = h.answer;
  return out;
}

/** 网页详情里的「已经交给 Agent 的题」；没有时为 null。 */
export function toHandoverDTO(db: Db, page: Pick<PageRow, 'id'>, version: number, held: HandedOverMap): HandoverDTO | null {
  const batches = listBatches(db, page.id, version);
  if (held.size === 0 && batches.length === 0) return null;
  return {
    decisions: Object.fromEntries(
      [...held].map(([id, h]) => [id, { version: h.version, batch: h.batch, submittedAt: h.submittedAt, collectedAt: h.collectedAt, answer: h.answer }]),
    ),
    batches: batches.length,
    uncollected: batches.filter((b) => b.collected_at === null).length,
  };
}

/**
 * 列表里的「已交 6/9」：当前版本交给 Agent 的题数（含之前版本交的、题目没变的）、题目总数、当前版本交过几批。
 * 只查这张表里有行的页面；没有的不在返回的 Map 里。
 */
export function handoverSummaries(db: Db, pages: Pick<PageRow, 'id' | 'current_version'>[]): Map<string, PageHandoverSummaryDTO> {
  const out = new Map<string, PageHandoverSummaryDTO>();
  if (pages.length === 0) return out;
  const withBatches = new Set(
    db
      .all<{ page_id: string }>('SELECT DISTINCT page_id FROM review_batches WHERE page_id IN (SELECT value FROM json_each(?))', JSON.stringify(pages.map((p) => p.id)))
      .map((r) => r.page_id),
  );
  for (const p of pages) {
    if (!withBatches.has(p.id)) continue;
    const held = handedOver(db, p.id, p.current_version);
    if (held.size === 0) continue;
    out.set(p.id, {
      done: held.size,
      total: decisionsOfVersion(db, p.id, p.current_version).size,
      batches: batchCount(db, p.id, p.current_version),
    });
  }
  return out;
}

/** 一批页面当前版本交过几批、其中几批 Agent 还没取走（只返回交过的页面），列表一次查好。 */
export function currentBatchStats(db: Db, pageIds: string[]): Map<string, { count: number; open: number }> {
  const out = new Map<string, { count: number; open: number }>();
  if (pageIds.length === 0) return out;
  for (const r of db.all<{ page_id: string; n: number; open: number }>(
    `SELECT b.page_id, COUNT(*) AS n, SUM(b.collected_at IS NULL) AS open
     FROM review_batches b JOIN pages p ON p.id = b.page_id AND b.version = p.current_version
     WHERE b.page_id IN (SELECT value FROM json_each(?)) GROUP BY b.page_id`,
    JSON.stringify(pageIds),
  )) {
    out.set(r.page_id, { count: r.n, open: r.open });
  }
  return out;
}

/**
 * 给 Agent 的批次序号：这一版交过几批（部分批次），整页结论已提交时再加一（整页结论算最后一批）。
 * 这一版没有用按题提交时为 null（返回里不出现 batch，和以前一样）。
 */
export function latestBatchNo(db: Db, pageId: string, version: number, review: Pick<ReviewRow, 'state'> | undefined): number | null {
  const n = batchCount(db, pageId, version);
  if (n === 0) return null;
  return review?.state === 'submitted' ? n + 1 : n;
}
