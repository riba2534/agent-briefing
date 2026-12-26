/**
 * 快照按节、按条记账：每一节、每一条是第几次变化时变的，以及最近一次显示的内容。
 * 网页据此只取变过的节、标出看过之后又变的条目，来源取不到时用上次好的内容顶上。
 *
 * 节按「网页上显示的样子」算变没变，不按快照里写的算：来源取不到、这一节变成空的时，网页上还是原来那些内容，不算变化；
 * 恢复以后确实清空了，才算变了。条目同理：来源取不到时少了的不当成消失，恢复以后内容照旧的不会变成一批新条目。
 */
import type { Db } from '../db/db';
import { sha256Hex } from '../lib/ids';
import { brokenSources, FACT_RULES, materialFacts } from '../../shared/dashboard/model';
import { DASHBOARD_PARTS, DASHBOARD_SECTIONS, type DashboardData, type DashboardEvent, type DashboardPart, type DashboardSection } from '../../shared/dashboard/types';
import { normalizeSnapshot } from '../../shared/dashboard/validate';
import { EVENTS_PAGE_MAX, type DashboardFallback } from '../../shared/dashboard/web';
import { pageOfEvents, trimEvents } from './events';

/** 网页上显示的内容。 */
export interface ShownData {
  /** events 是累积下来的最近 EVENTS_PAGE_MAX 条；别的节是快照里的，或者顶上来的上次好的内容。 */
  data: DashboardData;
  /** 哪几节是顶上来的。 */
  fallback: Partial<Record<DashboardSection, DashboardFallback>>;
  /** 更早的动态的游标。 */
  eventsCursor: string | null;
}

/** 快照（规范化后的）在网页上显示成什么样。 */
export function shownData(db: Db, dashboardId: string, snapshot: DashboardData): ShownData {
  const { events, nextCursor } = pageOfEvents(db, dashboardId, { limit: EVENTS_PAGE_MAX });
  const data: DashboardData = { ...snapshot, events };
  const fallback: ShownData['fallback'] = {};
  for (const section of DASHBOARD_SECTIONS) {
    if (snapshot[section].length > 0) continue;
    const broken = brokenSources(snapshot, section);
    if (broken.length === 0) continue;
    const good = db.get<{ good_checked_at: string | null; good_data: string | null }>(
      'SELECT good_checked_at, good_data FROM dashboard_parts WHERE dashboard_id = ? AND part = ?',
      dashboardId,
      section,
    );
    // 动态本来就是累积的，不另存一份
    const items = section === 'events' ? events : (JSON.parse(good?.good_data ?? '[]') as unknown[]);
    if (!good?.good_checked_at || items.length === 0) continue;
    Object.assign(data, { [section]: items });
    fallback[section] = { checkedAt: good.good_checked_at, source: broken.map((s) => s.label).join('、') };
  }
  return { data, fallback, eventsCursor: nextCursor };
}

/** 指纹规则的版本：规则写在 shared/dashboard/model.ts，改了那里这里自己就变，不靠人记得加一。 */
const RULES = sha256Hex(FACT_RULES).slice(0, 16);

/** 内容变了（第 revision 次）：更新每一条和每一节的账。在写事务里、库里那份快照换掉之前调用：账接不上时要拿上一份对账。 */
export function trackChange(db: Db, dashboardId: string, snapshot: DashboardData, revision: number, checkedAt: string): void {
  if (revision > 1 && !isLedgerCurrent(db, dashboardId)) recount(db, dashboardId, revision);
  const late = revision > 1 ? unrecorded(db, dashboardId) : [];
  for (const section of DASHBOARD_SECTIONS) {
    // 网站后来才认识的一节第一次有内容：算成一直就在的，谁都不会突然多出一批「新」
    upsertItems(db, dashboardId, section, snapshot[section], late.includes(section) ? 0 : revision);
    // 动态是历史，从快照里消失了也留着
    if (section === 'events' || !isGood(snapshot, section)) continue;
    db.run(
      'DELETE FROM dashboard_items WHERE dashboard_id = ? AND section = ? AND item_id NOT IN (SELECT value FROM json_each(?))',
      dashboardId,
      section,
      JSON.stringify(snapshot[section].map((x) => x.id)),
    );
  }
  trimEvents(db, dashboardId);
  // 动态并进历史以后再算网页上显示的样子
  const { data } = shownData(db, dashboardId, snapshot);
  for (const part of DASHBOARD_PARTS) {
    // 还没写过的先不记账：等发布方也升级、第一次写了内容，才轮到上面那一条
    if (part !== 'health' && late.includes(part) && data[part].length === 0) continue;
    const json = JSON.stringify(data[part]);
    const good = isGood(snapshot, part) || changedPartial(db, dashboardId, snapshot, part, json);
    db.run(
      `INSERT INTO dashboard_parts (dashboard_id, part, hash, changed_revision, good_checked_at, good_data) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (dashboard_id, part) DO UPDATE SET
         changed_revision = CASE WHEN hash = excluded.hash THEN changed_revision ELSE excluded.changed_revision END,
         hash = excluded.hash,
         good_checked_at = COALESCE(excluded.good_checked_at, good_checked_at),
         good_data = COALESCE(excluded.good_data, good_data)`,
      dashboardId,
      part,
      sha256Hex(json),
      revision,
      good ? checkedAt : null,
      part === 'health' ? markOf(revision, checkedAt) : good && part !== 'events' ? json : null,
    );
  }
}

/**
 * 账是按哪版规则、记到第几次变化、哪次核对的。写在 health 那一行的 good_data 里：健康状况没有「上次好的内容」，这一列本来空着，
 * 上一版程序不读也不会清掉它。对不上说明中间换过程序：网站升级过，或者回滚到上一版、又升级回来。
 */
const markOf = (revision: number, checkedAt: string): string => JSON.stringify({ rules: RULES, revision, checked_at: checkedAt });

/** 账接不接得上库里现在的这一份。要在这一份换掉、核对时间改掉之前问。 */
function isLedgerCurrent(db: Db, dashboardId: string): boolean {
  const now = db.get<{ revision: number; checked_at: string; mark: string | null }>(
    `SELECT d.revision, d.checked_at, p.good_data AS mark FROM dashboards d LEFT JOIN dashboard_parts p ON p.dashboard_id = d.id AND p.part = 'health' WHERE d.id = ?`,
    dashboardId,
  )!;
  return now.mark === markOf(now.revision, now.checked_at);
}

/** 账上还没有的节：工作台早就有内容，而这一节是网站后来才认识的，发布方到现在也还没写过。 */
function unrecorded(db: Db, dashboardId: string): DashboardSection[] {
  const known = new Set(db.all<{ part: string }>('SELECT part FROM dashboard_parts WHERE dashboard_id = ?', dashboardId).map((r) => r.part));
  return DASHBOARD_SECTIONS.filter((s) => !known.has(s));
}

/**
 * 账和现在的规则接不上：先用现在的规则把上一份重记一遍，再记这一份。发布方可能早就写了后加的字段，那时没算进指纹，
 * 不重记的话，没变的条目会因为规则换了全部变成「新」。只换指纹和「上次好的内容」，不动各条是第几次变的；动态没有后加的字段，不用重记。
 * 上一份正好有来源取不到时，账上还留着没写在里面的条目，手上没有它们的内容，先把指纹清空：下次出现时只补指纹，不算变过。
 */
function recount(db: Db, dashboardId: string, revision: number): void {
  const row = db.get<{ checked_at: string; data: string }>('SELECT checked_at, data FROM dashboards WHERE id = ?', dashboardId)!;
  const previous = normalizeSnapshot(JSON.parse(row.data));
  for (const section of DASHBOARD_SECTIONS) {
    if (section === 'events') continue;
    db.run(
      `UPDATE dashboard_items SET facts = '' WHERE dashboard_id = ? AND section = ? AND item_id NOT IN (SELECT value FROM json_each(?))`,
      dashboardId,
      section,
      JSON.stringify(previous[section].map((x) => x.id)),
    );
    if (previous[section].length === 0) continue;
    upsertItems(db, dashboardId, section, previous[section], 0, true);
    // hash 留空：这一节还没有按现在的样子发给过网页，接着记这一份时一定算变了
    db.run(
      `INSERT INTO dashboard_parts (dashboard_id, part, hash, changed_revision, good_checked_at, good_data) VALUES (?, ?, '', ?, ?, ?)
       ON CONFLICT (dashboard_id, part) DO UPDATE SET good_data = excluded.good_data, good_checked_at = COALESCE(?, good_checked_at)`,
      dashboardId,
      section,
      revision,
      row.checked_at,
      JSON.stringify(previous[section]),
      // 上一版程序不认识的节，核对时间没跟着走；上一份里来源不正常的不算核对过
      isGood(previous, section) ? row.checked_at : null,
    );
  }
}

/**
 * 来源不全、但还读到一部分，而且和上次显示的不一样：这份已经给人看过了，之后再取不到时用它，不能退回更早的内容。
 * 和上次一样的不算又核对过一次，时间留着原来的。
 */
function changedPartial(db: Db, dashboardId: string, snapshot: DashboardData, part: DashboardPart, json: string): boolean {
  if (part === 'health' || part === 'events' || snapshot[part].length === 0) return false;
  return db.get<{ good_data: string | null }>('SELECT good_data FROM dashboard_parts WHERE dashboard_id = ? AND part = ?', dashboardId, part)?.good_data !== json;
}

/** 内容没变、又核对了一次（还是第 revision 次变化）：来源正常的几节，「上次好的内容」的核对时间跟着往后走。在库里的核对时间改掉之前调用。 */
export function trackCheck(db: Db, dashboardId: string, snapshot: DashboardData, revision: number, checkedAt: string): void {
  // 账本来就接不上的留着不动，等下次有变化时重记
  if (isLedgerCurrent(db, dashboardId)) db.run(`UPDATE dashboard_parts SET good_data = ? WHERE dashboard_id = ? AND part = 'health'`, markOf(revision, checkedAt), dashboardId);
  db.run(
    'UPDATE dashboard_parts SET good_checked_at = ? WHERE dashboard_id = ? AND part IN (SELECT value FROM json_each(?))',
    checkedAt,
    dashboardId,
    JSON.stringify(DASHBOARD_PARTS.filter((p) => isGood(snapshot, p))),
  );
}

/** 这一节的来源是不是都正常；health 说的是来源本身，没有「上次好的」。 */
function isGood(snapshot: DashboardData, part: DashboardPart): boolean {
  return part !== 'health' && brokenSources(snapshot, part).length === 0;
}

/** 新条目和实质变了的条目记上 revision；动态的内容有一点不同就换成新的（例如补了材料链接），但不算实质变化。recounting：只换指纹，已有的条目不算变过。 */
function upsertItems<K extends DashboardSection>(db: Db, dashboardId: string, section: K, items: DashboardData[K], revision: number, recounting = false): void {
  for (const item of items) {
    const event = section === 'events' ? (item as DashboardEvent) : null;
    db.run(
      `INSERT INTO dashboard_items (dashboard_id, section, item_id, facts, changed_revision, at, project_id, kind, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (dashboard_id, section, item_id) DO UPDATE SET
         changed_revision = CASE WHEN facts IN (excluded.facts, '') OR ? THEN changed_revision ELSE excluded.changed_revision END,
         facts = excluded.facts, at = excluded.at, project_id = excluded.project_id, kind = excluded.kind, data = excluded.data
       WHERE facts <> excluded.facts OR data IS NOT excluded.data`,
      dashboardId,
      section,
      item.id,
      sha256Hex(materialFacts(section, item)),
      revision,
      event?.at ?? null,
      event?.project_id ?? null,
      event?.kind ?? null,
      event && JSON.stringify(event),
      Number(recounting),
    );
  }
}
