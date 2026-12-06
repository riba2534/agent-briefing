/**
 * 批阅草稿：本机缓存（localStorage）、与服务端草稿合并、按上一版答案预填。都是纯函数。
 */
import { answerOf, validateAnswers, validCarriedFrom } from '../../shared/briefing/answers';
import { OTHER_OPTION_ID, type Decision, type DecisionAnswer, type ReviewAnswers } from '../../shared/briefing/types';
import { DRAFT_KEY_PREFIX } from '../../shared/pwa';
import type { PageDetailResponse, ReviewDTO } from '../../shared/web-api';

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
    };
  }
  if (local && (!review || preferLocalDraft(local, review, now))) {
    return { answers: sanitizeAnswers(decisions, local.answers), comment: local.comment, fromVersion: null, source: 'local', needsSync: true };
  }
  if (review) {
    const answers = sanitizeAnswers(decisions, review.answers);
    // 以前沿用标记只记在本机（服务端草稿里没有 carriedFrom）：本机记着沿用、答案也没被改过的，继续标沿用
    for (const [id, a] of Object.entries(answers)) {
      const mine = local ? answerOf(local.answers, id) : undefined;
      const from = validCarriedFrom(mine?.carriedFrom);
      if (a.carriedFrom == null && from !== null && sameAnswer(a, mine)) answers[id] = { ...a, carriedFrom: from };
    }
    return { answers, comment: review.comment, fromVersion: null, source: 'server', needsSync: false };
  }
  if (olderLocal) {
    return {
      answers: carryAnswers(sanitizeAnswers(decisions, olderLocal.draft.answers), olderLocal.version),
      comment: olderLocal.draft.comment,
      fromVersion: olderLocal.version,
      source: 'older-local',
      needsSync: true,
    };
  }
  if (previousReview) {
    const answers = carryAnswers(sanitizeAnswers(decisions, previousReview.answers), previousReview.version);
    // 服务端只在那一版没随批阅提交时给总评
    const comment = previousReview.comment ?? '';
    const filled = Object.keys(answers).length > 0 || comment !== '';
    return { answers, comment, fromVersion: filled ? previousReview.version : null, source: filled ? 'previous' : 'empty', needsSync: false };
  }
  return { answers: {}, comment: '', fromVersion: null, source: 'empty', needsSync: false };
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
