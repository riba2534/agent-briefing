/**
 * 机主在更早的版本上见过什么（细项要不要看一眼，见 shared/briefing/minor.ts）：最近有批阅记录的那一版（草稿或已提交），
 * 加上最近提交过批阅的那一版。网页详情的 previousReview / lastSubmitted 和给 Agent 的结果用同一组版本，说法一致。
 */
import type { Db } from '../db/db';
import type { ReviewRow } from '../auth/rows';
import type { SeenDecision } from '../../shared/briefing/minor';
import type { ReviewAnswers } from '../../shared/briefing/types';
import { decisionsOfVersion } from './batches';
import { parseAnswersJson } from './common';

/** 比 version 早的：最近有批阅记录的那一版，和最近提交过批阅的那一版（同一版只算一次），从新到旧。 */
export function seenReviews(db: Db, pageId: string, version: number): ReviewRow[] {
  const latest = db.get<ReviewRow>('SELECT * FROM reviews WHERE page_id = ? AND version < ? ORDER BY version DESC LIMIT 1', pageId, version);
  if (!latest) return [];
  if (latest.state === 'submitted') return [latest];
  const submitted = db.get<ReviewRow>(
    "SELECT * FROM reviews WHERE page_id = ? AND version < ? AND state = 'submitted' ORDER BY version DESC LIMIT 1",
    pageId,
    version,
  );
  return submitted ? [latest, submitted] : [latest];
}

/** 某道题在这几版里的样子（给 minorNotice），按 seenReviews 的顺序。 */
export function seenDecisionsFor(db: Db, pageId: string, version: number): (id: string) => SeenDecision[] {
  const seen = seenReviews(db, pageId, version).map((r) => ({ version: r.version, answers: parseAnswersJson(r.answers) as ReviewAnswers, decisions: decisionsOfVersion(db, pageId, r.version) }));
  return (id) =>
    seen.map((s) => {
      const d = s.decisions.get(id);
      return {
        version: s.version,
        decision: d ? { recommended: d.recommended, options: Object.fromEntries(d.options.map((o) => [o.id, o.label])) } : null,
        answer: Object.hasOwn(s.answers, id) ? s.answers[id] : undefined,
      };
    });
}
