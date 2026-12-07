/**
 * 没随批阅提交的批注跟到新版本。
 *
 * 「已随批阅提交」= 批注所在版本（annotations.version）的批阅 state 是 submitted；Agent 已经回复过的也算（它看到过）。
 * 当前版本 C 的批阅没提交时，这个页面里版本比 C 早、open、还没随批阅提交的批注都「带进 C」：
 * 读详情时现算它在 C 里的位置，不写库；提交 C 时在同一个事务里把这些行的 version 改成 C、
 * anchor 改成新位置并记下 carried（原始版本、块和章节），之后按版本查批注的逻辑（结果、计数、编辑、replies）自然生效。
 *
 * 前半是纯函数（在另一个版本里给锚点重新定位），后半是按页面读库的上下文。
 */
import { toString } from 'mdast-util-to-string';
import { normalizeText } from '../../shared/text';
import type { AppDeps } from '../context';
import type { AnnotationRow, PageRow } from '../auth/rows';
import { isAnnotatableBlock } from '../../shared/briefing/markdown';
import type { AnnotationAnchor, BriefingBlock, ParsedBriefing } from '../../shared/briefing/types';
import type { AnnotationDTO, AnnotationPlacement } from '../../shared/web-api';
import { getPageVersion, parseSource, parseStoredAnchor, storedAnchorJson, type CarriedInfo } from './common';
import { toAnnotationDTO } from './dto';

/* ---------------- 重新定位（纯函数） ---------------- */

/** 比较文字前的规整：连续空白压成一个空格，去掉首尾空白（和沿用答案、改动标记用同一个）。 */
export { normalizeText };

const plainTexts = new WeakMap<BriefingBlock, string>();

/** 块的纯文本（规整过空白）。 */
export function blockPlainText(block: BriefingBlock): string {
  let text = plainTexts.get(block);
  if (text === undefined) {
    text = normalizeText(toString(block.node));
    plainTexts.set(block, text);
  }
  return text;
}

export interface Relocation {
  anchor: AnnotationAnchor;
  placement: AnnotationPlacement;
}

/** 多个块命中时按 score 取最高的，同分取文档里靠前的。 */
function best(candidates: BriefingBlock[], score: (b: BriefingBlock) => number): BriefingBlock | undefined {
  let top: BriefingBlock | undefined;
  let topScore = -1;
  for (const b of candidates) {
    const s = score(b);
    if (s > topScore) {
      top = b;
      topScore = s;
    }
  }
  return top;
}

/** 同一节加 2 分；原来的块号加 1 分（内容没变时块号多半也没变，但前面插一段就整体挪位，所以分量轻一些）。 */
function nearOrigin(origin: AnnotationAnchor, b: BriefingBlock): number {
  return (b.section === origin.section ? 2 : 0) + (b.id === origin.block ? 1 : 0);
}

/** 换个位置，类型不变；文字批注保留原文 quote。 */
function placeAt(origin: AnnotationAnchor, block: string, section: string | null): AnnotationAnchor {
  return origin.type === 'text' ? { type: 'text', block, section, quote: origin.quote } : { type: 'block', block, section };
}

/**
 * 把写在旧版本的锚点放进另一个版本 target：
 * 文字批注找包含原文的块（quote）；整段批注找纯文本相同的块（block）；都没找到时挂到同名二级标题（section）；
 * 还没有就挂整页（page，block 为空字符串）。选择题块不参与。
 * originParsed 是原锚点所在版本的解析结果，整段批注用它取原来那段的文字；块号在那一版里找不到时当没找到。
 */
export function relocateAnchor(origin: AnnotationAnchor, originParsed: ParsedBriefing | null, target: ParsedBriefing): Relocation {
  if (origin.type === 'text') {
    const needle = normalizeText(origin.quote.exact);
    if (needle) {
      // 原文出现在好几处时，前后文也对得上的优先（选中时记下的前后各最多 32 个字），再看同一节和原来的块号
      const withBefore = normalizeText(origin.quote.prefix + origin.quote.exact);
      const withAfter = normalizeText(origin.quote.exact + origin.quote.suffix);
      const hit = best(
        target.blocks.filter((b) => !b.decisionId && blockPlainText(b).includes(needle)),
        (b) => {
          const text = blockPlainText(b);
          return (text.includes(withBefore) ? 4 : 0) + (text.includes(withAfter) ? 4 : 0) + nearOrigin(origin, b);
        },
      );
      if (hit) return { anchor: placeAt(origin, hit.id, hit.section), placement: 'quote' };
    }
  } else {
    const from = originParsed?.blocks.find((b) => b.id === origin.block);
    const text = from && !from.decisionId ? blockPlainText(from) : '';
    if (text) {
      const hit = best(
        target.blocks.filter((b) => isAnnotatableBlock(b) && blockPlainText(b) === text),
        (b) => nearOrigin(origin, b),
      );
      if (hit) return { anchor: placeAt(origin, hit.id, hit.section), placement: 'block' };
    }
  }
  const heading = origin.section === null ? undefined : target.toc.find((t) => t.text === origin.section);
  if (heading) return { anchor: placeAt(origin, heading.blockId, heading.text), placement: 'section' };
  return { anchor: placeAt(origin, '', null), placement: 'page' };
}

/* ---------------- 按页面读库 ---------------- */

export interface PageCarry {
  /** 还没随批阅提交、等着带进当前版本的批注：版本比当前早、open、所在版本的批阅没提交。不看当前版本提交了没有。 */
  awaitsCarry(row: AnnotationRow): boolean;
  /**
   * 版本比当前早、open 的批注（按版本、写的先后），分成现在就算带进当前版本、还没搬的（carried：awaitsCarry，
   * 且当前版本的批阅也没提交；当前版本的批阅已提交时为空）和其余的（others）。
   */
  earlierOpenRows(): { carried: AnnotationRow[]; others: AnnotationRow[] };
  /** 在当前版本里的新位置，以及搬过去时要记的 carried（原始版本、块和章节第一次搬时定下，之后不变）。 */
  relocate(row: AnnotationRow): Relocation & { carried: CarriedInfo };
  /**
   * 查看第 view 版（默认当前版本）时这条批注的 DTO。
   * 带进当前版本的：version 写当前版本、submitted 为 false；查看当前版本时 anchor 用新位置。
   * 原本写在 view 那一版、后来搬到更新版本的：anchor 用原始的块和章节。其他照存的给。
   */
  dto(row: AnnotationRow, view?: number): AnnotationDTO;
  /** 第 version 版解析后的结果，同一个上下文里每版只读、只解析一次；版本不存在为 null。 */
  parsed(version: number): ParsedBriefing | null;
  /** 第 version 版的原文和解析结果（和 parsed 共用同一份缓存）；版本不存在为 null。 */
  side(version: number): { source: string; parsed: ParsedBriefing } | null;
}

/** 页面的批注上下文。批阅状态在创建时读一次，同一个请求（事务）里用。 */
export function pageCarry(deps: AppDeps, page: PageRow): PageCarry {
  const { db } = deps;
  const current = page.current_version;
  const submitted = new Set(
    db.all<{ version: number }>(`SELECT version FROM reviews WHERE page_id = ? AND state = 'submitted'`, page.id).map((r) => r.version),
  );
  const cache = new Map<number, { source: string; parsed: ParsedBriefing } | null>();

  const side = (version: number): { source: string; parsed: ParsedBriefing } | null => {
    if (!cache.has(version)) {
      const v = getPageVersion(db, page.id, version);
      cache.set(version, v ? { source: v.source_md, parsed: parseSource(deps, v.source_md) } : null);
    }
    return cache.get(version)!;
  };
  const parsed = (version: number): ParsedBriefing | null => side(version)?.parsed ?? null;
  const isSubmitted = (version: number) => submitted.has(version);
  /** 交给过 Agent：所在版本的批阅提交了，或者 Agent 已经回复过（用 peek 看过结果、之后用户撤回了提交）。 */
  const delivered = (row: AnnotationRow) => isSubmitted(row.version) || row.agent_reply !== null;
  const awaitsCarry = (row: AnnotationRow) => row.version < current && row.status === 'open' && !delivered(row);
  const isCarried = (row: AnnotationRow) => !isSubmitted(current) && awaitsCarry(row);

  /** 原本写在哪一版、什么位置。 */
  const originOf = (row: AnnotationRow): { version: number; anchor: AnnotationAnchor } => {
    const { anchor, carried } = parseStoredAnchor(row.anchor);
    return carried
      ? { version: carried.fromVersion, anchor: placeAt(anchor, carried.fromBlock, carried.fromSection) }
      : { version: row.version, anchor };
  };

  const relocate = (row: AnnotationRow): Relocation & { carried: CarriedInfo } => {
    const origin = originOf(row);
    const target = parsed(current);
    const r: Relocation = target
      ? relocateAnchor(origin.anchor, origin.anchor.type === 'block' ? parsed(origin.version) : null, target)
      : { anchor: placeAt(origin.anchor, '', null), placement: 'page' };
    return {
      ...r,
      carried: { fromVersion: origin.version, fromBlock: origin.anchor.block, fromSection: origin.anchor.section, placement: r.placement },
    };
  };

  return {
    awaitsCarry,
    parsed,
    side,
    relocate,
    earlierOpenRows() {
      const carried: AnnotationRow[] = [];
      const others: AnnotationRow[] = [];
      const rows = db.all<AnnotationRow>(
        `SELECT * FROM annotations WHERE page_id = ? AND version < ? AND status = 'open' ORDER BY version, created_at, id`,
        page.id,
        current,
      );
      for (const row of rows) (isCarried(row) ? carried : others).push(row);
      return { carried, others };
    },
    dto(row, view = current) {
      const carriedNow = isCarried(row) ? relocate(row) : null;
      let anchor: AnnotationAnchor | undefined;
      if (carriedNow && view === current) anchor = carriedNow.anchor;
      else if (row.version > view) anchor = originOf(row).anchor;
      return toAnnotationDTO(row, {
        submitted: !carriedNow && delivered(row),
        version: carriedNow ? current : undefined,
        anchor,
        placement: carriedNow?.placement,
      });
    },
  };
}

/**
 * 提交当前版本时调用（和提交在同一个事务里、在检查「要求修改至少一条批注」之前）：
 * 把带进来的批注搬到当前版本。返回搬了几条。
 */
export function moveCarriedAnnotations(deps: AppDeps, page: PageRow): number {
  const carry = pageCarry(deps, page);
  const rows = carry.earlierOpenRows().carried;
  for (const row of rows) {
    const r = carry.relocate(row);
    deps.db.run('UPDATE annotations SET version = ?, anchor = ? WHERE id = ?', page.current_version, storedAnchorJson(r.anchor, r.carried), row.id);
  }
  return rows.length;
}
