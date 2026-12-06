/**
 * 没随批阅提交的批注跟到新版本。
 *
 * 「已随批阅提交」= 批注所在版本（annotations.version）的批阅 state 是 submitted。
 * 当前版本 C 的批阅没提交时，这个页面里版本比 C 早、open、还没随批阅提交的批注都「带进 C」：
 * 读详情时现算它在 C 里的位置，不写库；提交 C 时在同一个事务里把这些行的 version 改成 C、
 * anchor 改成新位置并记下 carried（原始版本、块和章节），之后按版本查批注的逻辑（结果、计数、编辑、replies）自然生效。
 *
 * 前半是纯函数（在另一个版本里给锚点重新定位），后半是按页面读库的上下文。
 */
import { toString } from 'mdast-util-to-string';
import type { AppDeps } from '../context';
import type { AnnotationRow, PageRow } from '../auth/rows';
import type { AnnotationAnchor, BriefingBlock, ParsedBriefing } from '../../shared/briefing/types';
import type { AnnotationDTO, AnnotationPlacement } from '../../shared/web-api';
import { getPageVersion, parseSource, parseStoredAnchor, storedAnchorJson, type CarriedInfo } from './common';
import { toAnnotationDTO } from './dto';

/* ---------------- 重新定位（纯函数） ---------------- */

/** 前端不能写整段批注的块类型，同 src/web/review/markdown.tsx 的 isAnnotatableBlock。 */
const NOT_ANNOTATABLE_TYPES: ReadonlySet<string> = new Set(['heading', 'thematicBreak', 'definition', 'html', 'yaml']);

/** 比较文字前的规整：连续空白压成一个空格，去掉首尾空白。 */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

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

/** 多个块命中时优先和原来同一节的，再取第一个。 */
function pick(candidates: BriefingBlock[], section: string | null): BriefingBlock | undefined {
  return candidates.find((b) => b.section === section) ?? candidates[0];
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
      const hit = pick(
        target.blocks.filter((b) => !b.decisionId && blockPlainText(b).includes(needle)),
        origin.section,
      );
      if (hit) return { anchor: placeAt(origin, hit.id, hit.section), placement: 'quote' };
    }
  } else {
    const from = originParsed?.blocks.find((b) => b.id === origin.block);
    const text = from && !from.decisionId ? blockPlainText(from) : '';
    if (text) {
      const hit = pick(
        target.blocks.filter((b) => !b.decisionId && !NOT_ANNOTATABLE_TYPES.has(b.node.type) && blockPlainText(b) === text),
        origin.section,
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
  /** 第 version 版的批阅提交了没有。 */
  isSubmitted(version: number): boolean;
  /** 还没随批阅提交、等着带进当前版本的批注：版本比当前早、open、所在版本的批阅没提交。不看当前版本提交了没有。 */
  awaitsCarry(row: AnnotationRow): boolean;
  /** 现在就算带进当前版本（awaitsCarry，且当前版本的批阅也没提交）。 */
  isCarried(row: AnnotationRow): boolean;
  /** 带进当前版本、还没搬的批注行，按写的先后。当前版本的批阅已提交时为空。 */
  carriedRows(): AnnotationRow[];
  /** 在当前版本里的新位置，以及搬过去时要记的 carried（原始版本、块和章节第一次搬时定下，之后不变）。 */
  relocate(row: AnnotationRow): Relocation & { carried: CarriedInfo };
  /**
   * 查看第 view 版（默认当前版本）时这条批注的 DTO。
   * 带进当前版本的：version 写当前版本、submitted 为 false；查看当前版本时 anchor 用新位置。
   * 原本写在 view 那一版、后来搬到更新版本的：anchor 用原始的块和章节。其他照存的给。
   */
  dto(row: AnnotationRow, view?: number): AnnotationDTO;
  /** 第 version 版解析后的结果，同一个上下文里每版只解析一次；版本不存在为 null。 */
  parsed(version: number): ParsedBriefing | null;
}

/** 页面的批注上下文。批阅状态在创建时读一次，同一个请求（事务）里用。 */
export function pageCarry(deps: AppDeps, page: PageRow): PageCarry {
  const { db } = deps;
  const current = page.current_version;
  const submitted = new Set(
    db.all<{ version: number }>(`SELECT version FROM reviews WHERE page_id = ? AND state = 'submitted'`, page.id).map((r) => r.version),
  );
  const cache = new Map<number, ParsedBriefing | null>();

  const parsed = (version: number): ParsedBriefing | null => {
    if (!cache.has(version)) {
      const v = getPageVersion(db, page.id, version);
      cache.set(version, v ? parseSource(deps, v.source_md) : null);
    }
    return cache.get(version)!;
  };
  const isSubmitted = (version: number) => submitted.has(version);
  const awaitsCarry = (row: AnnotationRow) => row.version < current && row.status === 'open' && !isSubmitted(row.version);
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
    isSubmitted,
    awaitsCarry,
    isCarried,
    parsed,
    relocate,
    carriedRows() {
      if (isSubmitted(current)) return [];
      return db.all<AnnotationRow>(
        `SELECT a.* FROM annotations a
         WHERE a.page_id = ? AND a.version < ? AND a.status = 'open'
           AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.page_id = a.page_id AND r.version = a.version AND r.state = 'submitted')
         ORDER BY a.created_at, a.id`,
        page.id,
        current,
      );
    },
    dto(row, view = current) {
      const carriedNow = isCarried(row) ? relocate(row) : null;
      let anchor: AnnotationAnchor | undefined;
      if (carriedNow && view === current) anchor = carriedNow.anchor;
      else if (row.version > view) anchor = originOf(row).anchor;
      return toAnnotationDTO(row, {
        submitted: !carriedNow && isSubmitted(row.version),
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
  const rows = carry.carriedRows();
  for (const row of rows) {
    const r = carry.relocate(row);
    deps.db.run('UPDATE annotations SET version = ?, anchor = ? WHERE id = ?', page.current_version, storedAnchorJson(r.anchor, r.carried), row.id);
  }
  return rows.length;
}
