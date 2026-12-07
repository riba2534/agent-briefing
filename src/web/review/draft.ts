/**
 * 批阅草稿：本机缓存（localStorage）、与服务端草稿合并、按上一版答案预填（题目换了的不沿用）。都是纯函数。
 */
import { normalizeText } from '../../shared/text';
import { answerOf, validateAnswers, validCarriedFrom } from '../../shared/briefing/answers';
import { OTHER_OPTION_ID, type Decision, type DecisionAnswer, type ReviewAnswers } from '../../shared/briefing/types';
import { DRAFT_KEY_PREFIX } from '../../shared/pwa';
import type { PageDetailResponse, PreviousReviewDTO, ReviewDTO } from '../../shared/web-api';

export interface LocalDraft {
  /** 沿用的题目在答案里带 carriedFrom（旧格式另记在 carried / carriedFrom 两个字段里，读取时并进答案，见 readLocalDraft）。 */
  answers: ReviewAnswers;
  comment: string;
  /** 本机最后一次修改的时间（ISO 8601，浏览器时钟）。只用来和同一台机器上的保存请求对应，不和服务端时间比较。 */
  savedAt: string;
  /** 这份内容是否已经存到服务端。 */
  synced: boolean;
  /**
   * 这份本机草稿所基于的服务端批阅的 updatedAt（服务端时钟）：从服务端载入时、或最近一次保存成功时的值。
   * 服务端还没有批阅记录时为 null。载入时据此判断服务端在这期间有没有被别处改过。
   */
  baseUpdatedAt: string | null;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function draftStorageKey(pageId: string, version: number): string {
  return `${DRAFT_KEY_PREFIX}${pageId}:v${version}`;
}

export function readLocalDraft(storage: StorageLike | null, pageId: string, version: number): LocalDraft | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(draftStorageKey(pageId, version));
  } catch {
    return null;
  }
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(v) || !isObject(v.answers) || typeof v.savedAt !== 'string') return null;
  const answers = { ...v.answers } as ReviewAnswers;
  // 旧格式：沿用的题目 id 记在 carried、版本号记在 carriedFrom。并进各题答案（答案里已经带了的不覆盖）
  const legacyFrom = validCarriedFrom(v.carriedFrom);
  if (legacyFrom !== null && Array.isArray(v.carried)) {
    for (const id of v.carried) {
      if (typeof id !== 'string' || !Object.hasOwn(answers, id)) continue;
      const a: unknown = answers[id];
      if (isObject(a) && validCarriedFrom(a.carriedFrom) === null) answers[id] = { ...(a as Partial<DecisionAnswer>), carriedFrom: legacyFrom } as DecisionAnswer;
    }
  }
  return {
    answers,
    comment: typeof v.comment === 'string' ? v.comment : '',
    savedAt: v.savedAt,
    synced: v.synced === true,
    baseUpdatedAt: typeof v.baseUpdatedAt === 'string' ? v.baseUpdatedAt : null,
  };
}

/**
 * 保存成功后更新本机缓存：基准改成服务端返回的 updatedAt（取较晚的一个，防止乱序到达的响应把它改回去）；
 * 本机内容就是这次发出去的（savedAt 相同）时标为已同步，否则还有更新的修改没发出。
 */
export function markDraftSaved(local: LocalDraft, savedAt: string, serverUpdatedAt: string): LocalDraft {
  const base = local.baseUpdatedAt && time(local.baseUpdatedAt) > time(serverUpdatedAt) ? local.baseUpdatedAt : serverUpdatedAt;
  return { ...local, baseUpdatedAt: base, synced: local.synced || local.savedAt === savedAt };
}

/** 服务端的批阅在本机草稿所基于的版本之后被改过（两个时间都来自服务端时钟）。 */
export function serverChangedSince(review: ReviewDTO, baseUpdatedAt: string | null): boolean {
  if (baseUpdatedAt === null) return true;
  return time(review.updatedAt) > time(baseUpdatedAt);
}

export function writeLocalDraft(storage: StorageLike | null, pageId: string, version: number, draft: LocalDraft): void {
  if (!storage) return;
  try {
    storage.setItem(draftStorageKey(pageId, version), JSON.stringify(draft));
  } catch {
    /* 存储满了或被禁用：只能依赖服务端草稿 */
  }
}

/** 本机某一版的草稿。 */
export interface VersionedLocalDraft {
  version: number;
  draft: LocalDraft;
}

/** 读出这个页面 versions 里各版本的本机草稿（没有的跳过）。 */
export function readLocalDrafts(storage: StorageLike | null, pageId: string, versions: number[]): VersionedLocalDraft[] {
  const out: VersionedLocalDraft[] = [];
  for (const version of versions) {
    const draft = readLocalDraft(storage, pageId, version);
    if (draft) out.push({ version, draft });
  }
  return out;
}

/**
 * 断网时在旧版本上填的、还没同步的本机草稿（离开页面后、联网前 Agent 发了新版本）：当前版本既没有本机草稿、
 * 服务端也没有批阅时，用它按题目预填，不然离线填的内容就丢了。older 是更早版本的本机草稿。
 * 取版本最新的一份没同步、有内容的草稿；服务端的 previousReview 来自更晚的版本时，以服务端为准（返回 null）。
 * previousReview 和草稿是同一版时用本机的：没同步说明本机在服务端那份之后还改过。
 */
export function olderUnsyncedDraft(older: VersionedLocalDraft[], previousReview: PageDetailResponse['previousReview']): VersionedLocalDraft | null {
  let best: VersionedLocalDraft | null = null;
  for (const o of older) {
    const filled = Object.keys(o.draft.answers).length > 0 || o.draft.comment.trim() !== '';
    if (!o.draft.synced && filled && (!best || o.version > best.version)) best = o;
  }
  if (!best || (previousReview && previousReview.version > best.version)) return null;
  return best;
}

export function clearLocalDraft(storage: StorageLike | null, pageId: string, version: number): void {
  if (!storage) return;
  try {
    storage.removeItem(draftStorageKey(pageId, version));
  } catch {
    /* 忽略 */
  }
}

/** 一道题的答案是不是什么都没填（没选、没写、没备注）。 */
export function isEmptyAnswer(a: DecisionAnswer): boolean {
  return a.selected.length === 0 && !a.other && !a.text && !a.note;
}

/** 比较题干、选项文字前先整理：去掉首尾空白，连续空白合成一个空格（和改动标记的「题目改了」用同一个规整）。 */
export const normText = normalizeText;

/** 上一版这道题的题干、推荐和选项名；拿不到时为 undefined。 */
export function prevDecisionOf(prev: PreviousReviewDTO | null, id: string): PreviousReviewDTO['decisions'][string] | undefined {
  const all = prev?.decisions;
  return all && Object.hasOwn(all, id) ? all[id] : undefined;
}

/**
 * 答案 a 和这一版的题目对不上（题目换了、只是 id 没变）：上一版这道题的题干，或 a 所选的任一选项的文字，和这一版不同。
 * 文字比较前都经过 normText。所选选项这一版已经没有了的不在这里算（另有说明，见 carry.ts 的 goneChoice）；
 * 这一版有、上一版没有的选项算不同；「其他」不比。选项的补充说明、推荐理由、推荐项变了都不算。
 * 拿不到上一版这道题的题干（没有 previousReview、上一版没有这道题、旧服务端没给 question）时按对得上处理。
 */
export function carryMismatch(d: Decision, a: DecisionAnswer, prev: PreviousReviewDTO | null): boolean {
  const before = prevDecisionOf(prev, d.id);
  if (!before || typeof before.question !== 'string') return false;
  if (normText(before.question) !== normText(d.question)) return true;
  if (d.type === 'text') return false;
  const names: Record<string, unknown> = isObject(before.options) ? before.options : {};
  return (Array.isArray(a.selected) ? a.selected : []).some((id) => {
    const now = id === OTHER_OPTION_ID ? undefined : d.options.find((o) => o.id === id);
    if (!now) return false;
    const was = Object.hasOwn(names, id) ? names[id] : undefined;
    return typeof was !== 'string' || normText(was) !== normText(now.label);
  });
}

/** 和上一版对不上、没有沿用的一道题，上一版答的是什么（界面上写「这道题和第 N 版不同，上一版选的是「X」」）。 */
export interface ChangedCarry {
  /** 和第几版的题目比的（previousReview 的版本）。 */
  version: number;
  /** choice：上一版选的选项（items 是选项名，用上一版的名字；「其他」写成「其他：…」）；text：上一版填的内容（items 只有一项）。 */
  kind: 'choice' | 'text';
  items: string[];
}

/** 答案 a 和这一版对不上时（见 carryMismatch），说明它答的是什么；对得上、或它什么都没答（只有备注）时为 null。 */
export function changedCarry(d: Decision, a: DecisionAnswer | undefined, prev: PreviousReviewDTO | null): ChangedCarry | null {
  if (!prev || !isObject(a) || !carryMismatch(d, a, prev)) return null;
  const names: Record<string, unknown> = prevDecisionOf(prev, d.id)?.options ?? {};
  const items: string[] = [];
  for (const id of Array.isArray(a.selected) ? a.selected : []) {
    if (typeof id !== 'string') continue;
    if (id === OTHER_OPTION_ID) {
      const other = typeof a.other === 'string' ? a.other.trim() : '';
      if (other) items.push(`其他：${other}`);
      continue;
    }
    const was = Object.hasOwn(names, id) ? names[id] : undefined;
    items.push(typeof was === 'string' && was !== '' ? was : (d.options.find((o) => o.id === id)?.label ?? id));
  }
  if (items.length > 0) return { version: prev.version, kind: 'choice', items };
  const text = typeof a.text === 'string' ? a.text.trim() : '';
  return text ? { version: prev.version, kind: 'text', items: [text] } : null;
}

/**
 * 去掉沿用过来（带 carriedFrom）、但和上一版对不上的答案（见 carryMismatch），这道题按没答处理。
 * 预填时和每次载入草稿时都做：服务端草稿里早先沿用进来的也一样。这一版亲手改过的（没有 carriedFrom）不动。
 * 沿用自比 previousReview 还新的版本的（本机没同步的旧草稿，那一版没有批阅记录）拿不到那一版的题目，不比。
 * 去掉的题里，备注和上一版的不一样（是在这一版写的）时只留下备注。changed：去掉的题上一版答的是什么，键是题目 id。
 */
export function dropChangedCarries(
  decisions: Decision[],
  answers: ReviewAnswers,
  prev: PreviousReviewDTO | null,
): { answers: ReviewAnswers; changed: Record<string, ChangedCarry> } {
  const out: ReviewAnswers = { ...answers };
  const changed: Record<string, ChangedCarry> = {};
  for (const d of decisions) {
    const a = answerOf(answers, d.id);
    const from = validCarriedFrom(a?.carriedFrom);
    if (!a || !prev || from === null || from > prev.version || !carryMismatch(d, a, prev)) continue;
    const c = changedCarry(d, a, prev);
    if (c) changed[d.id] = c;
    const noteBefore = answerOf(prev.answers ?? {}, d.id)?.note ?? null;
    if (a.note && a.note !== noteBefore) out[d.id] = { selected: [], other: null, text: null, note: a.note };
    else delete out[d.id];
  }
  return { answers: out, changed };
}

/** 给没带 carriedFrom 的答案补上 version：链式沿用时保留最早那一版。 */
export function carryAnswers(answers: ReviewAnswers, version: number): ReviewAnswers {
  const out: ReviewAnswers = {};
  for (const [id, a] of Object.entries(answers)) out[id] = { ...a, carriedFrom: validCarriedFrom(a.carriedFrom) ?? version };
  return out;
}

/**
 * 按当前版本的题目整理一道题的答案：去掉不存在的选项、单选只留一个、多选去重并按上限截断、
 * 没开「其他」时去掉其他、非填空题清掉 text；合法的 carriedFrom 保留，不合法的去掉。什么都没填时返回 null。
 */
export function normalizeAnswer(decision: Decision, raw: unknown): DecisionAnswer | null {
  if (!isObject(raw)) return null;
  const str = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null);
  const note = str(raw.note);
  const from = validCarriedFrom(raw.carriedFrom);
  const carried = (a: DecisionAnswer): DecisionAnswer | null => (isEmptyAnswer(a) ? null : from === null ? a : { ...a, carriedFrom: from });
  if (decision.type === 'text') return carried({ selected: [], other: null, text: str(raw.text), note });
  const allowed = new Set(decision.options.map((o) => o.id));
  if (decision.allowOther) allowed.add(OTHER_OPTION_ID);
  const picked: string[] = [];
  for (const id of Array.isArray(raw.selected) ? raw.selected : []) {
    if (typeof id === 'string' && allowed.has(id) && !picked.includes(id)) picked.push(id);
  }
  let selected = picked;
  if (decision.type === 'single') selected = picked.slice(0, 1);
  else if (decision.max !== null && picked.length > decision.max) selected = picked.slice(0, decision.max);
  const other = selected.includes(OTHER_OPTION_ID) ? str(raw.other) ?? '' : null;
  return carried({ selected, other, text: null, note });
}

/** 只保留当前版本存在的题目，并逐题整理。 */
export function sanitizeAnswers(decisions: Decision[], raw: unknown): ReviewAnswers {
  const out: ReviewAnswers = {};
  if (!isObject(raw)) return out;
  for (const d of decisions) {
    if (!Object.hasOwn(raw, d.id)) continue;
    const a = normalizeAnswer(d, raw[d.id]);
    if (a) out[d.id] = a;
  }
  return out;
}

/** 在已有答案上改一处（用户改了选项或填写的内容时去掉沿用标记 carriedFrom，只改备注时保留）；改完什么都没填时返回 null（从答案里去掉这道题）。 */
export function patchAnswer(decision: Decision, prev: DecisionAnswer | undefined, patch: Partial<DecisionAnswer>): DecisionAnswer | null {
  const base: DecisionAnswer = prev ?? { selected: [], other: null, text: null, note: null };
  const next: DecisionAnswer = { ...base, ...patch };
  if (decision.type === 'text') {
    next.selected = [];
    next.other = null;
  } else {
    next.text = null;
    if (!next.selected.includes(OTHER_OPTION_ID)) next.other = null;
    else if (next.other === null) next.other = '';
  }
  if (next.text === '') next.text = null;
  if (next.note === '') next.note = null;
  // 选项或填写的内容变了才算用户改过这道题（去掉沿用标记）；只改备注不算，推荐已改的提示还要留着
  const choiceSame = next.other === base.other && next.text === base.text && next.selected.length === base.selected.length && next.selected.every((x, i) => x === base.selected[i]);
  if (!choiceSame) delete next.carriedFrom;
  return isEmptyAnswer(next) ? null : next;
}

/** 两份答案的内容是否相同（不比较 carriedFrom）。 */
export function sameAnswer(a: DecisionAnswer | undefined, b: DecisionAnswer | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.other === b.other &&
    a.text === b.text &&
    a.note === b.note &&
    a.selected.length === b.selected.length &&
    a.selected.every((x, i) => x === b.selected[i])
  );
}

export interface InitialDraft {
  /** 沿用的题目在答案里带 carriedFrom（界面上标「沿用第 N 版」）。 */
  answers: ReviewAnswers;
  comment: string;
  /** source 为 older-local / previous 时，预填自第几版；其余为 null。 */
  fromVersion: number | null;
  /** 草稿来自哪里：服务端、本机缓存、本机旧版本没同步的草稿（fromVersion 是哪一版）、上一版答案预填、空白。 */
  source: 'server' | 'local' | 'older-local' | 'previous' | 'empty';
  /** 本机缓存比服务端新：载入后要马上同步到服务端。 */
  needsSync: boolean;
  /** 沿用过来、但和上一版对不上而去掉的题，上一版答的是什么（见 dropChangedCarries），键是题目 id。 */
  changed: Record<string, ChangedCarry>;
}

export interface InitialDraftInput {
  decisions: Decision[];
  review: ReviewDTO | null;
  previousReview: PageDetailResponse['previousReview'];
  local: LocalDraft | null;
  /** 本机旧版本没同步的草稿（见 olderUnsyncedDraft）。 */
  olderLocal?: VersionedLocalDraft | null;
  /** 当前版本、批阅未提交时才能编辑；只读时只看服务端的数据。 */
  editable: boolean;
  /** 浏览器当前时间（毫秒），测试时传入；默认 Date.now()。只和本机草稿的 savedAt（同样是浏览器时钟）比较。 */
  now?: number;
}

/** 本机草稿在这段时间内修改过，就优先于服务端草稿（见 initialDraft 的取舍说明）。 */
export const LOCAL_DRAFT_FRESH_MS = 12 * 60 * 60 * 1000;

/**
 * 本机未同步的草稿要不要优先于服务端草稿：
 * - 服务端 updatedAt 不晚于 baseUpdatedAt（服务端在这期间没被别处改过），或
 * - 本机草稿的 savedAt 距现在不到 12 小时（两个都是浏览器自己的时钟）。
 * 取舍：在途保存的响应还没处理页面就崩了时，baseUpdatedAt 会停在旧值，服务端 updatedAt 看起来更新，
 * 只看第一条会把本机之后的修改丢掉。第一版按单用户、通常一台设备在批的场景，宁可在 12 小时内让本机覆盖服务端：
 * 代价是同一份批阅在两台设备上交替修改时，12 小时内另一台设备的修改可能被这台的本机草稿盖掉。
 */
export function preferLocalDraft(local: LocalDraft, review: ReviewDTO, now: number): boolean {
  if (local.synced) return false;
  if (!serverChangedSince(review, local.baseUpdatedAt)) return true;
  const savedAt = Date.parse(local.savedAt);
  return !Number.isNaN(savedAt) && now - savedAt < LOCAL_DRAFT_FRESH_MS;
}

function time(iso: string | null | undefined): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? -Infinity : t;
}

/**
 * 载入页面时决定用哪份草稿：
 * 1. 只读（旧版本或已提交）：用服务端的批阅。
 * 2. 本机有还没同步的修改，且服务端还没有批阅、或 preferLocalDraft() 成立（服务端没被别处改过，
 *    或本机 12 小时内改过）：用本机的，并同步到服务端。不拿浏览器时钟和服务端时钟比较。
 * 3. 服务端有草稿：用服务端的。
 * 4. 都没有，本机有旧版本没同步的草稿（olderLocal，已经和 previousReview 比过新旧）：用它按题目 id 预填，
 *    答案标 carriedFrom（「沿用第 N 版」），并同步到服务端（调用方把它存成这一版的本机草稿，删掉旧版本那份）。
 * 5. 都没有：用 previousReview 按题目 id 预填答案（标 carriedFrom），总评用那一版没随批阅提交的总评。
 * 预填时答案本身已经带 carriedFrom 的保留它（链式沿用记最早那一版），否则记成预填来源的版本号。
 * 2–5 都去掉带 carriedFrom、但和上一版对不上的答案（题目换了、id 没变，见 dropChangedCarries）。
 */
export function initialDraft(input: InitialDraftInput): InitialDraft {
  const { decisions, review, previousReview, local, olderLocal = null, editable, now = Date.now() } = input;
  if (!editable) {
    return {
      answers: sanitizeAnswers(decisions, review?.answers ?? {}),
      comment: review?.comment ?? '',
      fromVersion: null,
      source: review ? 'server' : 'empty',
      needsSync: false,
      changed: {},
    };
  }
  const keep = (answers: ReviewAnswers) => dropChangedCarries(decisions, answers, previousReview);
  if (local && (!review || preferLocalDraft(local, review, now))) {
    return { ...keep(sanitizeAnswers(decisions, local.answers)), comment: local.comment, fromVersion: null, source: 'local', needsSync: true };
  }
  if (review) {
    const answers = sanitizeAnswers(decisions, review.answers);
    // 以前沿用标记只记在本机（服务端草稿里没有 carriedFrom）：本机记着沿用、答案也没被改过的，继续标沿用
    for (const [id, a] of Object.entries(answers)) {
      const mine = local ? answerOf(local.answers, id) : undefined;
      const from = validCarriedFrom(mine?.carriedFrom);
      if (a.carriedFrom == null && from !== null && sameAnswer(a, mine)) answers[id] = { ...a, carriedFrom: from };
    }
    return { ...keep(answers), comment: review.comment, fromVersion: null, source: 'server', needsSync: false };
  }
  if (olderLocal) {
    return {
      ...keep(carryAnswers(sanitizeAnswers(decisions, olderLocal.draft.answers), olderLocal.version)),
      comment: olderLocal.draft.comment,
      fromVersion: olderLocal.version,
      source: 'older-local',
      needsSync: true,
    };
  }
  if (previousReview) {
    const { answers, changed } = keep(carryAnswers(sanitizeAnswers(decisions, previousReview.answers), previousReview.version));
    // 服务端只在那一版没随批阅提交时给总评
    const comment = previousReview.comment ?? '';
    const filled = Object.keys(answers).length > 0 || comment !== '';
    return { answers, comment, fromVersion: filled ? previousReview.version : null, source: filled ? 'previous' : 'empty', needsSync: false, changed };
  }
  return { answers: {}, comment: '', fromVersion: null, source: 'empty', needsSync: false, changed: {} };
}

/** 校验问题的 field（answers.<题目id>）对应的题目 id；不是某道题的问题返回 null。 */
export function issueDecisionId(field: string | null | undefined): string | null {
  return field?.startsWith('answers.') ? field.slice('answers.'.length) : null;
}

/**
 * 存草稿前去掉结构暂不合法的题（按草稿规则校验），免得一道题的问题让整份草稿被服务端拒绝。
 * 完整内容仍在本机缓存里，改对之后下一次保存会带上。
 */
export function answersForDraftSave(decisions: Decision[], answers: ReviewAnswers): ReviewAnswers {
  const issues = validateAnswers(decisions, answers, { draft: true });
  if (issues.length === 0) return answers;
  const bad = new Set<string>();
  for (const issue of issues) {
    const id = issueDecisionId(issue.field);
    if (id === null) return {};
    bad.add(id);
  }
  const out: ReviewAnswers = {};
  for (const [id, a] of Object.entries(answers)) if (!bad.has(id)) out[id] = a;
  return out;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
