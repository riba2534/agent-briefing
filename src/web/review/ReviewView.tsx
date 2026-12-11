/**
 * 批阅视图主体：页头、横幅、概要卡、正文与选择题、侧栏批注、底部提交栏。
 * 数据由 ReviewPage 加载并解析好后传进来；切换版本时整个组件重新挂载。
 * 回到前台、恢复联网时重新取详情（refreshDetail，规则见 refresh.ts）：同一版时 ReviewPage 把 data 整体换成新的、不重新挂载，
 * 直接读 data 的只读字段（版本列表、标题、面包屑，以及以后加进详情的只读字段）跟着更新；拷进 state 的批阅、批注、页面状态
 * 由 refreshDetail 更新；草稿（答案、总评）只在挂载时按详情初始化一次（init），刷新不重算、不覆盖。
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router';
import { isDecisionAnswered } from '../../shared/briefing';
import { canHandOver, isMinor } from '../../shared/briefing/answers';
import { effectivePageType } from '../../shared/briefing/front-matter';
import { isAnnotatableBlock } from '../../shared/briefing/markdown';
import { isQuickVerdict, QUICK_VERDICTS, type AnnotationAnchor, type AnnotationKind, type BriefingBlock, type Decision, type DecisionAnswer, type PageType, type ParsedBriefing, type QuickVerdict, type ReviewAnswers, type Verdict } from '../../shared/briefing/types';
import type {
  AnnotationDTO,
  AnnotationResponse,
  CreateAnnotationRequest,
  HandOverRequest,
  HandoverDTO,
  PageDetailResponse,
  ReopenReviewRequest,
  ReviewMutationResponse,
  SubmitReviewRequest,
} from '../../shared/web-api';
import { verdictOf } from '../../shared/web-api';
import { api, errorCode, errorField, errorMessage } from '../api';
import { pageHref } from '../pages/lib/space-view';
import { useSession } from '../session';
import { copyText } from '../ui/clipboard';
import { PageCrumbs } from '../components/Crumbs';
import { CancelButton } from '../components/dialogs';
import { Dropdown } from '../components/Dropdown';
import { IconCaretRight, IconCheck, IconClose, IconMore, IconPencil, IconSparkle } from '../components/icons';
import { formatDateTime, formatRelative } from '../ui/format';
import { Modal } from '../ui/Modal';
import { MARK_GLYPH, MarkLabel, StatusChip, StatusMark, TypeTag, VERDICT_MARK, VerdictChip } from '../ui/StatusChip';
import { browserStorage } from '../ui/storage';
import { useToast } from '../ui/toast';
import { isNetworkError, useOnline, useReconnect } from '../ui/network';
import { useForegroundRefresh } from '../ui/foreground';
import { inputModality, useInputModality, type InputModality } from '../ui/viewport';
import { notifyPendingChanged } from '../pwa/badge';
import {
  annotationApi,
  annotationCountText,
  AnnotationItem,
  AnnotationPopover,
  carriedSummary,
  isPageAnchor,
  PreviousAnnotationItem,
  sideEditorOpen,
  splitPrevious,
  type AnnotationView,
  type PopoverState,
  type ReplyView,
} from './annotations';
import { annotationReplies, placeNotes } from './agent-notes';
import { AgentNotesCard, useNotesSeen } from './AgentNotes';
import { DecisionCard, MinorRow, type NextTarget } from './DecisionCard';
import { dockClearance, scrollIntoClearView, useDockHeight, useRevealTabFocus } from './dock';
import { blockText, highlightSupported, rangeFromOffsets, selectionOffsets, setHighlight } from './dom-text';
import {
  answersForDraftSave,
  carryAnswers,
  clearLocalDraft,
  dropChangedCarries,
  initialDraft,
  issueDecisionId,
  markDraftSaved,
  olderUnsyncedDraft,
  readLocalDraft,
  readLocalDrafts,
  sanitizeAnswers,
  writeLocalDraft,
} from './draft';
import { blockSnippet, BriefingDocument, headingAnchorId, IN_APP_ATTR, openDetailsFor } from './markdown';
import { autoNext, isTypingTarget, lastDecision, nextUnanswered, previousDecision, queueAnchorOf } from './navigation';
import type { MinorNotice } from '../../shared/briefing/minor';
import { attentionMinors, attentionText, canCollapseMinor, collapsedMinors, decisionNumbers, minorNotices, minorRecapText, pendingMinorText } from './minor';
import { findNextReview, within, type QueueData, type SubmittedPage } from './advance';
import { AdvanceNotice, cameFromQueue, FROM_QUEUE, NextUp, QueueNav, useFocusWhenFresh, useReviewQueue } from './PageQueue';
import { buildQuote, locateQuote } from './quote';
import { Overview, ReportOverview } from './Overview';
import { RecapDecision } from './RecapDecision';
import { ACKNOWLEDGED_LABEL, VERDICT_LABEL } from '../../shared/review';
import { ackButtonLabel, ackSuffix, ackToast, feedbackText, type ReportFeedback } from './report';
import { agentPrompt, COMMENT_MAX_CHARS, isOneTap, submitStep } from './submit';
import { applyRecommended, appliedRecommendedMessage, carryByDecision, type CarryMap } from './carry';
import { draftSyncNote, OFFLINE_ACTION_MESSAGE, OFFLINE_ANNOTATION_MESSAGE, OFFLINE_SUBMIT_MESSAGE } from './offline';
import { nextPicked, pendingHighlight, tappedBlock, TOUCH_ACTION_LABEL, TOUCH_SELECTION_SETTLE_MS, touchActionKind } from './touch';
import { useDraftSync } from './useDraftSync';
import { HANDOVER_HINT, countRequiredSettled, handedIds, handedOf, handedToast, handoverActionHint, handoverActionLabel, handoverPlan, handoverProgress, withHanded } from './handover';
import { decisionChanges, decisionTags, SECTION_MARK_LABEL, sectionMarks } from './version-diff';
import { VersionNote } from './VersionNote';
import { conflictAnnotationMessage, conflictFromDetail, conflictNote, heldMessage, submittedElsewhereMessage, versionOptions, type VersionConflict } from './versions';
import { planRefresh, refreshPath, sameJson } from './refresh';

interface DraftState {
  /** 沿用的题目在答案里带 carriedFrom。 */
  answers: ReviewAnswers;
  comment: string;
}

export interface ReviewViewProps {
  data: PageDetailResponse;
  parsed: ParsedBriefing;
  /** 重新加载当前地址。 */
  onReload: () => void;
  /** 切换到某个版本；null 表示最新版。 */
  onGoVersion: (version: number | null) => void;
  /** 提交成功后进入同一空间的下一份待批阅（详情已经取回）；返回 false 表示没有切过去。没传时提交后留在本页。 */
  onAdvance?: (from: SubmittedPage, next: PageDetailResponse) => boolean;
  /** 刚从上一份自动进入这一份：上一份的标题和结论，显示在页头下面。 */
  advancedFrom?: SubmittedPage | null;
  /** 那条提示到时间收起了。 */
  onAdvancedDismiss?: () => void;
  /**
   * 回到前台时重新取到了同一版的详情：rebuild 为 false 时原地换上（不重新挂载）；为 true 时用它重建批阅视图（批阅在别处提交、撤回了），
   * 不显示整页加载。没传时只更新这个组件自己的状态，重建改用 onReload。
   */
  onFreshDetail?: (detail: PageDetailResponse, rebuild: boolean) => void;
  /** 这份页面挂在某件事项上时，概要卡上方的事项条（见 src/web/live/ItemBar.tsx）。 */
  itemBar?: ReactNode;
}

/** 提交后找下一份最多等多久；超过了就留在本页，给「下一份」的入口。 */
const ADVANCE_TIMEOUT_MS = 4000;

/** 提交后、Agent 取走之前横幅里的一句说明：还能不能改、取走以后会怎样（同意、要求修改、否决是 SUBMITTED_SUB）。 */
const SUBMITTED_SUB = '等待 Agent 来取。取走之前你还可以修改；取走后页面变为只读，Agent 发布新版本时会回到「待批阅」。';
const QUICK_SUBMITTED_SUB: Record<QuickVerdict, string> = {
  not_mine: '等待 Agent 来取。取走之前你还可以撤回；取走后 Agent 停止跟进这件事，并归档这个页面。',
  on_hold: '等待 Agent 来取。取走之前你还可以撤回；取走后 Agent 先不做也不催，等你回来说或者事情有了变化，再发新版本回到「待批阅」。',
};

/** 「更多结论」菜单里每种结论下面的一句说明：Agent 会怎么做。 */
const QUICK_VERDICT_HINT: Record<QuickVerdict, string> = {
  not_mine: 'Agent 停止跟进，不再发新版本',
  on_hold: '现在不做也不催，等你回来再说',
};

/** 接在主语后面的时间短语：「刚刚」「 5 分钟前」「在今天 10:58 」「在 11-20 」。 */
export function atTime(iso: string | null | undefined): string {
  const rel = formatRelative(iso);
  const digit = /^\d/.test(rel);
  if (rel === '刚刚') return rel;
  if (rel.endsWith('前')) return ` ${rel}`;
  return digit ? `在 ${rel} ` : `在${rel} `;
}

/**
 * 滚到题目并闪一下：题目摆在顶栏和提交栏之间的区域中间（比这块区域高时顶端对齐），不会落在提交栏后面。focus 为 true 时（用键盘在概要卡上跳转）把焦点放进题目的选项或输入框，可以直接作答；
 * 为 'choice' 时（快捷键 J / K）只放进单选、多选框，填空题落在卡片上，免得接着按 J 把字母打进答案里；
 * 否则焦点落在题目卡片上，免得手机弹出键盘。
 */
function scrollToDecision(id: string, focus: boolean | 'choice' = false) {
  const el = document.getElementById(`dec-${id}`);
  if (!el) return;
  scrollIntoClearView(el, 'center');
  el.classList.remove('dec-flash');
  void el.offsetWidth; // 连续点同一题时重新播放动画
  el.classList.add('dec-flash');
  window.setTimeout(() => el.classList.remove('dec-flash'), 1400);
  const input = focus
    ? (el.querySelector<HTMLElement>('input:checked:not(:disabled)') ??
      el.querySelector<HTMLElement>(focus === 'choice' ? 'input.opt-input:not(:disabled)' : 'input:not(:disabled), textarea:not(:disabled)'))
    : null;
  if (input) {
    input.focus({ preventScroll: true });
  } else {
    // 鼠标、触屏、读屏点按或只读页面：焦点落在题目卡片上（不弹键盘），读屏光标也跟过去
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
  }
}

/** 给元素重新播放一次闪烁动画（连续触发时也会重播）。 */
function flash(el: HTMLElement | null, cls: string, ms: number) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  window.setTimeout(() => el.classList.remove(cls), ms);
}

/** 底部提交栏的进度小圆环；必答题全部答完时环里打勾（check 为 false 时不打：有推荐已改的沿用题，还要看一眼）。 */
function ProgressRing({ pct, check = true }: { pct: number; check?: boolean }) {
  const r = 9;
  const len = 2 * Math.PI * r;
  return (
    <svg className="ring" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle className="ring-track" cx="12" cy="12" r={r} />
      {pct > 0 ? <circle className="ring-val" cx="12" cy="12" r={r} strokeDasharray={`${(len * pct) / 100} ${len}`} transform="rotate(-90 12 12)" /> : null}
      {pct >= 100 && check ? <path className="ring-check" d="M8.4 12.2l2.4 2.4 4.8-5" /> : null}
    </svg>
  );
}

const POP_WIDTH = 320;

/** 不能作答时没有「要看一眼」的细项。 */
const NO_NOTICES: ReadonlyMap<string, MinorNotice> = new Map();

/** 窄屏版面（没有右侧栏，批注和目录收进底部面板），和 review.css 的断点一致。 */
const SHEET_LAYOUT_QUERY = '(max-width: 999px)';

function popGeometry(clientX: number, clientY: number): { x: number; y: number } {
  const vw = document.documentElement.clientWidth;
  const width = Math.min(POP_WIDTH, vw - 24);
  const x = Math.max(12, Math.min(clientX, vw - width - 12));
  return { x: window.scrollX + x, y: window.scrollY + clientY };
}

/** 给整段写批注时弹层里显示的引用和锚点。 */
function blockPopContent(block: BriefingBlock): { preview: string; anchor: AnnotationAnchor } {
  return { preview: `整段：${blockSnippet(block)}`, anchor: { type: 'block', block: block.id, section: block.section } };
}

export function ReviewView({ data, parsed, onReload, onGoVersion, onAdvance, advancedFrom = null, onAdvancedDismiss, onFreshDetail, itemBar }: ReviewViewProps) {
  const toast = useToast();
  const { publicUrl } = useSession();
  const pageId = data.page.id;
  const version = data.version.version;
  const isCurrent = data.version.isCurrent;
  const { decisions, blocks } = parsed;
  const title = parsed.frontMatter?.title || data.page.title;
  /** 看的这一版的类型：汇报（看完点「已阅」）或方案。同一页面不同版本可以不同。 */
  // 带选择题的一律按方案（和服务端 page-type.ts 同一条规则）：上线前旧程序存下的、front matter 里恰好写了 type: report 的方案照旧当方案
  // 已经给过「要求修改」「否决」的也按方案（新程序给汇报存的结论只有同意 = 已阅，那只可能是旧数据）
  const storedVerdict = data.review?.verdict;
  const pageType: PageType =
    effectivePageType(parsed) === 'report' && (!storedVerdict || storedVerdict === 'approve') ? 'report' : 'plan';
  const isReport = pageType === 'report';
  const blockById = useMemo(() => new Map(blocks.map((b) => [b.id, b])), [blocks]);
  /** 题目编号：主要的题 1、2、3……，细项不占编号（见 decisionNumbers；没有细项的页面就是在全部题目里的位置）。 */
  const numbers = useMemo(() => decisionNumbers(decisions), [decisions]);

  const [pageStatus, setPageStatus] = useState(data.page.status);
  const [review, setReview] = useState(data.review);
  const [annotations, setAnnotations] = useState(data.annotations);
  const [prevAnnotations, setPrevAnnotations] = useState(data.previousAnnotations);
  /** 按题提交：这一版已经交给 Agent 的题（锁住）。提交、撤回、回到前台刷新时跟着服务端换。 */
  const [handover, setHandover] = useState<HandoverDTO | null>(data.handover ?? null);
  const handoverRef = useRef(handover);
  handoverRef.current = handover;
  const [conflict, setConflict] = useState<VersionConflict | null>(null);
  const submitted = review?.state === 'submitted';
  const collected = !!review?.collectedAt;
  /** 已归档的页面不能提交（Agent 那边被告知不要再等），恢复后才能批阅。 */
  const archived = isCurrent && pageStatus === 'archived';
  /**
   * 批阅在别处提交了，而这里还有没保存的内容（草稿没存上、批注编辑框开着）：先不换成提交后的样子，页面变成只读、
   * 写的东西留在原处，页头横幅让机主复制完再点「换成提交后的样子」。值是提示文字。
   */
  const [held, setHeld] = useState<string | null>(null);
  const editable = isCurrent && !submitted && !conflict && !archived && !held;
  /** 页面在别处变成只读（发现了新版本、在别处归档、在别处提交）时，已经打开的批注编辑框不收起：写了一半的文字留着。 */
  const keepEditors = isCurrent && !submitted && (conflict !== null || archived || held !== null);
  const [busy, setBusy] = useState(false);
  /** 正在点一下就提交的结论（汇报的「已阅」、方案的「不归我管，别跟了」「先放着」），从点下去到跳走或留在本页；没有为 null。 */
  const [oneTap, setOneTap] = useState<Verdict | null>(null);
  /**
   * 能不能写、改批注。点一下就提交的结论没有确认弹窗挡着，点了之后到跳走之前写的批注服务端会拒绝、页面又马上跳走，
   * 所以先关掉批注入口。方案的另外三种结论提交时有确认弹窗挡着，和 editable 一样。
   */
  const annotatable = editable && oneTap === null;

  /** 这个空间的待处理队列（页头的上一份、下一份，提交后的「下一份」）。锚点用这一份来到队列的时间（发布当前版本的时间），提交、撤回都不改它。回到前台刷新详情后 data.page 会换成新的，锚点只在打开时定一次。 */
  const [queueAnchor] = useState(() => queueAnchorOf(data.page));
  const queueState = useReviewQueue(data.page.space.id, queueAnchor);
  const online = useOnline();
  // 断网时没拿到待批阅队列：联网后再取一次
  useReconnect(() => {
    if (!queueState.queue) queueState.reload();
  });
  const h1Ref = useRef<HTMLHeadingElement>(null);
  const advancedMsgId = useId();
  const quickHintId = useId();
  const nextActionRef = useRef<HTMLAnchorElement>(null);
  // 提交、先交几题之后等队列回来再挪焦点：每次开始等换一个新的数（见 useFocusWhenFresh），0 表示不等
  const [focusNextUp, setFocusNextUp] = useState(0);
  useFocusWhenFresh(focusNextUp, queueState.fresh, nextActionRef, h1Ref, () => setFocusNextUp(0));
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    // 从上一份、下一份跳过来：焦点放到标题上，键盘和读屏从这一份的开头开始。
    // 用过就清掉这个标记，之后重新加载（版本冲突、刷新）时不再抢焦点。
    if (!cameFromQueue(location.state)) return;
    h1Ref.current?.focus({ preventScroll: true });
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    // 只在挂载时执行一次
  }, []);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);
  /**
   * 本机的写操作（批注、提交、撤回、恢复）：在途的个数，和开始、结束的次数。回到前台刷新时，请求在途期间有过写操作，
   * 取回来的详情可能比本机的旧（或者已经含有刚写的、本机随后还要再加一遍），不用它。
   */
  const writesRef = useRef({ inFlight: 0, count: 0 });
  const writing = useCallback(async <T,>(request: () => Promise<T>): Promise<T> => {
    const w = writesRef.current;
    w.inFlight++;
    w.count++;
    try {
      return await request();
    } finally {
      w.inFlight--;
      w.count++;
    }
  }, []);

  /* ---------------- 草稿 ---------------- */

  const storage = useMemo(() => browserStorage(), []);
  const [init] = useState(() => {
    const older = isCurrent ? readLocalDrafts(storage, pageId, data.page.versions.map((v) => v.version).filter((v) => v < version)) : [];
    const d = initialDraft({
      decisions,
      review: data.review,
      previousReview: data.previousReview,
      local: readLocalDraft(storage, pageId, version),
      olderLocal: olderUnsyncedDraft(older, data.previousReview),
      editable: isCurrent && data.review?.state !== 'submitted',
    });
    // 已经交给 Agent 的题按交出去的答案（之前版本交的、题目没变的也是），不按沿用或本机草稿
    return { ...d, answers: withHanded(d.answers, data.handover) };
  });
  const [draft, setDraft] = useState<DraftState>({ answers: init.answers, comment: init.comment });
  const draftRef = useRef(draft);
  const reviewRef = useRef(review);
  reviewRef.current = review;
  /** 本机草稿所基于的服务端 updatedAt（见 LocalDraft.baseUpdatedAt）：载入时的值，之后跟着每次保存成功更新。 */
  const baseRef = useRef<string | null>(data.review?.updatedAt ?? null);

  const handleWriteErrorRef = useRef<(err: unknown, offlineMessage?: string, fromDraft?: boolean) => void>(() => {});
  const { status: saveStatus, schedule, flush, cancel } = useDraftSync({
    pageId,
    // 总评超长时服务端会拒绝整份草稿：先截断再发，完整内容仍在本机，提交前 checkSubmit 会提示删减。
    prepare: (body) => ({ ...body, answers: answersForDraftSave(decisions, body.answers), comment: body.comment.slice(0, COMMENT_MAX_CHARS) }),
    onSaved: (r, savedAt) => {
      setReview((prev) => (prev?.state === 'submitted' ? prev : r));
      const local = readLocalDraft(storage, pageId, version);
      const next = local ? markDraftSaved(local, savedAt, r.updatedAt) : null;
      baseRef.current = next?.baseUpdatedAt ?? r.updatedAt;
      if (next) writeLocalDraft(storage, pageId, version, next);
    },
    onRejected: (err) => handleWriteErrorRef.current(err, undefined, true),
  });

  useEffect(() => {
    if (data.review?.state === 'submitted') {
      clearLocalDraft(storage, pageId, version);
    } else if (init.source === 'older-local' && init.fromVersion !== null) {
      // 旧版本没同步的草稿带到这一版：存成这一版的本机草稿、发到服务端，旧版本那份删掉，免得下次再带一遍
      const savedAt = new Date().toISOString();
      writeLocalDraft(storage, pageId, version, {
        answers: init.answers,
        comment: init.comment,
        savedAt,
        synced: false,
        baseUpdatedAt: null,
      });
      clearLocalDraft(storage, pageId, init.fromVersion);
      schedule({ version, answers: init.answers, comment: init.comment }, savedAt);
    } else if (init.needsSync && isCurrent) {
      const local = readLocalDraft(storage, pageId, version);
      schedule({ version, answers: init.answers, comment: init.comment }, local?.savedAt ?? new Date().toISOString());
    }
    // 只在挂载时执行一次
  }, []);

  /** 每次修改：先同步写本机缓存，再防抖保存到服务端。 */
  const commit = useCallback(
    (patch: Partial<DraftState>) => {
      const next = { ...draftRef.current, ...patch };
      draftRef.current = next;
      setDraft(next);
      const savedAt = new Date().toISOString();
      writeLocalDraft(storage, pageId, version, {
        ...next,
        savedAt,
        synced: false,
        baseUpdatedAt: baseRef.current,
      });
      schedule({ version, answers: next.answers, comment: next.comment }, savedAt);
    },
    [storage, pageId, version, schedule],
  );

  /** 换上服务端最新的「已经交给 Agent 的题」：草稿里这些题跟着换成交出去的答案（锁住的题不会再被改，不用另存）。 */
  const applyHandover = useCallback((next: HandoverDTO | null) => {
    handoverRef.current = next;
    setHandover(next);
    if (!next) return;
    const d = { ...draftRef.current, answers: withHanded(draftRef.current.answers, next) };
    draftRef.current = d;
    setDraft(d);
  }, []);

  const [need, setNeed] = useState<ReadonlySet<string>>(new Set());
  /** 机主点开的细项（点了「改」、或者在概要卡里点了它）：不再收成一行。 */
  const [openedMinors, setOpenedMinors] = useState<ReadonlySet<string>>(() => new Set());
  /** 正文里收起的细项（见 collapsedMinors），每次渲染更新：「下一题」、J / K 跳过它们。 */
  const collapsedRef = useRef<ReadonlySet<string>>(new Set());

  /** 最近一次作答、聚焦或跳到的题：「下一题」「上一题」从这里算起（见 currentDecision）。 */
  const lastDecRef = useRef<string | null>(null);

  const minorIds = useMemo(() => new Set(decisions.filter(isMinor).map((d) => d.id)), [decisions]);

  /** 用户改了一道题（answer 由 patchAnswer 得出，已经去掉沿用标记）。 */
  const onAnswer = useCallback(
    (decisionId: string, answer: DecisionAnswer | null) => {
      lastDecRef.current = decisionId;
      // 改过的细项这一次会话里保持展开：清空输入、取消最后一个勾选时卡片不收起，正在编辑的输入框和焦点都还在
      if (minorIds.has(decisionId)) setOpenedMinors((prev) => (prev.has(decisionId) ? prev : new Set(prev).add(decisionId)));
      const answers = { ...draftRef.current.answers };
      if (answer) answers[decisionId] = answer;
      else delete answers[decisionId];
      commit({ answers });
      setNeed((prev) => {
        if (!prev.has(decisionId)) return prev;
        const next = new Set(prev);
        next.delete(decisionId);
        return next;
      });
    },
    [commit, minorIds],
  );

  /** 全部按推荐：改没答的题和推荐已改的沿用题（见 recommendedTargets），这一版亲手改过的不动。 */
  const onAllRecommended = () => {
    const current = draftRef.current.answers;
    const { answers, touched, changed } = applyRecommended(decisions, current, carryByDecision(decisions, current, data.previousReview, init.changed));
    toast(appliedRecommendedMessage(touched.length, changed));
    if (touched.length === 0) return;
    commit({ answers });
    setNeed((prev) => new Set([...prev].filter((id) => !touched.includes(id))));
  };

  /* ---------------- 冲突与写操作的错误 ---------------- */

  const detectConflict = useCallback(async () => {
    cancel();
    let conflict: VersionConflict = { latest: null, latestHasReview: false, latestSubmitted: false };
    try {
      conflict = conflictFromDetail(await api<PageDetailResponse>('GET', `/api/web/pages/${encodeURIComponent(pageId)}`));
    } catch {
      /* 拿不到最新版本号时只提示有新版本 */
    }
    setConflict(conflict);
  }, [cancel, pageId]);

  /** 写操作失败：版本冲突、已提交、已被取走按各自的情况处理；断网时说清楚没改成功（offlineMessage）。 */
  /** 批阅在别处提交了、这里还有没保存的内容：停止发送草稿，页面变成只读，等机主复制完自己点「换成提交后的样子」。 */
  const holdForCopy = useCallback(
    (message: string) => {
      cancel();
      setHeld((prev) => prev ?? message);
    },
    [cancel],
  );
  useEffect(() => {
    if (held) toast(held);
  }, [held, toast]);

  const handleWriteError = useCallback(
    (err: unknown, offlineMessage: string = OFFLINE_ACTION_MESSAGE, fromDraft = false) => {
      if (isNetworkError(err)) {
        toast(offlineMessage);
        return;
      }
      const code = errorCode(err);
      if (code === 'version_conflict') {
        void detectConflict();
        return;
      }
      if (code === 'review_submitted') {
        // 自己刚提交时在途的草稿请求会收到这个错误，忽略。
        if (reviewRef.current?.state === 'submitted') return;
        // 草稿没存上、批注写了一半：先不重新加载（重新加载会清掉本机草稿），停止发送，让机主先复制
        if (fromDraft || popOpenRef.current || sideEditorOpen()) {
          holdForCopy(heldMessage(isReport));
          return;
        }
        toast(submittedElsewhereMessage(isReport));
        onReload();
        return;
      }
      if (code === 'already_collected') {
        toast(isReport ? 'Agent 已经取走了结果，不能再撤回' : 'Agent 已经取走了批阅结果，不能再修改');
        onReload();
        return;
      }
      if (code === 'page_archived') {
        // 在别处归档了：页面刷新成只读，草稿还在，恢复后接着批
        toast(isReport ? '这个页面已经归档，恢复后才能点「已阅」；写的批注和总评都还在' : '这个页面已经归档，恢复后才能提交；填的内容都还在');
        onReload();
        return;
      }
      toast(errorMessage(err));
    },
    [detectConflict, onReload, toast, isReport, holdForCopy],
  );
  handleWriteErrorRef.current = handleWriteError;

  /** 跳到最新版：把这一版还没提交的答案带过去（新版本还没有批阅记录时），标沿用这一版（本来就是沿用的保留更早的版本号）。 */
  const goLatestCarrying = () => {
    // 这一版已经提交过：交过的答案和总评不带到新版本（打开新版本时按上一版的答案预填，已提交的总评不预填，和正常打开一样）
    if (conflict?.latest && !conflict.latestHasReview && reviewRef.current?.state !== 'submitted') {
      const d = draftRef.current;
      if (Object.keys(d.answers).length > 0 || d.comment.trim()) {
        writeLocalDraft(storage, pageId, conflict.latest, {
          answers: carryAnswers(d.answers, version),
          comment: d.comment,
          savedAt: new Date().toISOString(),
          synced: false,
          baseUpdatedAt: null,
        });
      }
    }
    onGoVersion(null);
  };

  /* ---------------- 批注：选中文字、整段、高亮 ---------------- */

  const docRef = useRef<HTMLElement>(null);
  /**
   * 选中了正文里的文字。鼠标：选区旁的「批注」浮钮（x、y 是文档坐标）；触屏：屏幕下方的操作条（见 touch.ts）。
   * range 是选区的副本：触屏上输入框聚焦后系统选区会消失，用它标出正在批注的文字。
   */
  const [sel, setSel] = useState<{ x: number; y: number; anchor: AnnotationAnchor; preview: string; via: InputModality; range: Range } | null>(null);
  /** 正在写的新批注；range 是触屏上选中的文字（输入框聚焦后系统选区会消失，靠它标着正在批注的文字）。 */
  const [pop, setPop] = useState<(PopoverState & { anchor: AnnotationAnchor; range?: Range }) | null>(null);
  // 「正在批注的文字」的高亮跟着状态走：面板关掉（保存、取消、页面变成只读）时一起消失
  useLayoutEffect(() => setHighlight('anno-pending', pendingHighlight(pop, editable)), [pop, editable]);
  const popOpenRef = useRef(false);
  popOpenRef.current = pop !== null;
  const selRef = useRef(sel);
  selRef.current = sel;
  /** 触屏上点选的段落（准备给它写整段批注），淡淡标出。 */
  const [picked, setPicked] = useState<string | null>(null);
  /** 焦点在正文里的输入框（题目的填空、备注、「其他」）里：触屏上提交栏让开，接了外接键盘、不弹软键盘时也一样。 */
  const [typingInDoc, setTypingInDoc] = useState(false);
  useEffect(() => {
    // 输入框被移除时（页面变成只读、重新加载）浏览器不一定发 blur，按当前焦点重新算一次
    const active = document.activeElement;
    setTypingInDoc(editable && !!active && !!docRef.current?.contains(active) && isTypingTarget(active));
  }, [editable, blocks]);
  const touch = useInputModality() === 'touch';

  const checkSelection = useCallback(() => {
    if (popOpenRef.current) return;
    const selection = window.getSelection();
    const doc = docRef.current;
    if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !doc) {
      setSel(null);
      return;
    }
    const range = selection.getRangeAt(0);
    // 选区跨块时（例如三击选中整段会延伸到下一块开头）只取起点所在的块。
    const blockOf = (n: Node): [Element, BriefingBlock] | null => {
      const el = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
      const blockEl = el?.closest('[data-block]');
      const block = blockEl ? blockById.get(blockEl.getAttribute('data-block') ?? '') : undefined;
      return blockEl && block && !block.decisionId && doc.contains(blockEl) ? [blockEl, block] : null;
    };
    const found = blockOf(range.startContainer) ?? blockOf(range.commonAncestorContainer);
    if (!found) {
      setSel(null);
      return;
    }
    const [blockEl, block] = found;
    const off = selectionOffsets(blockEl, range);
    const q = off ? buildQuote(off.text, off.start, off.end) : null;
    if (!q) {
      setSel(null);
      return;
    }
    const via = inputModality();
    const rect = range.getBoundingClientRect();
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const vw = document.documentElement.clientWidth;
    const x = Math.max(8, Math.min(rect.left + rect.width / 2 - 40, vw - 100));
    // 触屏上系统菜单在选区上方，按钮放到选区下方。
    const y = coarse || rect.top < 110 ? rect.bottom + 10 : rect.top - 42;
    const exact = q.quote.exact;
    setSel({
      x: window.scrollX + x,
      y: window.scrollY + y,
      anchor: { type: 'text', block: block.id, section: block.section, quote: q.quote },
      preview: exact.length > 80 ? `${exact.slice(0, 80)}…` : exact,
      via,
      range: range.cloneRange(),
    });
    // 选了文字就不再标着点选的段落：底部操作条一次只做一件事
    if (via === 'touch') setPicked(null);
  }, [blockById]);

  /** 这次点按只是收起已有的选区（手指点一下屏幕，系统先取消选择），不算点选段落。 */
  const dismissTapRef = useRef(false);

  useEffect(() => {
    if (!annotatable) {
      setSel(null);
      setPicked(null);
      // 在别处变成只读（keepEditors）时写了一半的批注留着；自己提交、点了「已阅」时收起
      if (!keepEditors) setPop(null);
      return;
    }
    let timer = 0;
    const later = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(checkSelection, ms);
    };
    const touchNow = () => inputModality() === 'touch';
    const onUp = (e: Event) => {
      const t = e.target as Element | null;
      if (t && typeof t.closest === 'function' && t.closest('.sel-btn, .pop, .touch-act')) return;
      later(touchNow() ? TOUCH_SELECTION_SETTLE_MS : 10);
    };
    const onSelChange = () => {
      // 触屏：拖动选择柄时会连续触发，等选区稳定了再显示底部操作条（不拦触摸事件，不影响系统的选择柄和菜单）
      if (touchNow()) later(TOUCH_SELECTION_SETTLE_MS);
      else if (window.getSelection()?.isCollapsed) setSel(null);
    };
    const onPointerDown = (e: PointerEvent) => {
      const selection = window.getSelection();
      dismissTapRef.current = e.pointerType !== 'mouse' && (selRef.current !== null || (!!selection && !selection.isCollapsed));
    };
    document.addEventListener('mouseup', onUp);
    document.addEventListener('keyup', onUp);
    document.addEventListener('touchend', onUp);
    document.addEventListener('selectionchange', onSelChange);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('keyup', onUp);
      document.removeEventListener('touchend', onUp);
      document.removeEventListener('selectionchange', onSelChange);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [annotatable, keepEditors, checkSelection]);

  const openPopFromSelection = () => {
    if (!sel) return;
    if (sel.via === 'touch') {
      setPop({ x: 0, y: 0, sheet: true, preview: sel.preview, anchor: sel.anchor, range: sel.range });
    } else {
      const { x, y } = popGeometry(sel.x - window.scrollX, sel.y - window.scrollY + 40);
      setPop({ x, y, preview: sel.preview, anchor: sel.anchor });
    }
    setSel(null);
  };

  const onBlockAnnotate = useCallback((block: BriefingBlock, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const { x, y } = popGeometry(rect.left + Math.min(40, Math.max(0, rect.width - POP_WIDTH)), rect.top + 28);
    window.getSelection()?.removeAllRanges();
    setSel(null);
    setPop({ x, y, ...blockPopContent(block) });
  }, []);

  /** 触屏上给点选的段落写批注：底部面板，这一段在写的时候一直标着。 */
  const openPickedBlock = () => {
    const block = picked ? blockById.get(picked) : undefined;
    if (!block) return;
    setSel(null);
    setPop({ x: 0, y: 0, sheet: true, ...blockPopContent(block) });
  };

  const isAnnotatableId = useCallback((id: string) => {
    const b = blockById.get(id);
    return !!b && isAnnotatableBlock(b);
  }, [blockById]);

  /**
   * 正文里的点按：指向本站应用页面的链接在应用里跳转；触屏上点一下段落（不是链接、按钮、选项）就点选这一段，
   * 再点一次或点别处取消。
   */
  const onDocClick = (e: ReactMouseEvent<HTMLElement>) => {
    const target = e.target as Element;
    const inApp = target.closest(`a[${IN_APP_ATTR}]`);
    if (inApp) {
      // 按着修饰键或用中键时照浏览器的默认处理（例如在新标签页打开）
      if (!e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        navigate(inApp.getAttribute('href') ?? '/');
      }
      return;
    }
    const dismissed = dismissTapRef.current;
    dismissTapRef.current = false;
    if (!annotatable || pop || dismissed || inputModality() !== 'touch') return;
    const tapped = tappedBlock(target, isAnnotatableId);
    setPicked((cur) => nextPicked(cur, tapped));
  };

  useEffect(() => {
    if (picked === null) return;
    // 点到正文以外（顶栏、概要卡、提交栏……）取消；正文里的点按由 onDocClick 处理
    const onClick = (e: MouseEvent) => {
      const t = e.target;
      if (t instanceof Node && docRef.current?.contains(t)) return;
      if (t instanceof Element && t.closest('.touch-act, .pop')) return;
      setPicked(null);
    };
    document.addEventListener('click', onClick, true);
    // 这一段整个滚出屏幕时自动收起
    const el = docRef.current?.querySelector(`[data-block="${CSS.escape(picked)}"]`);
    const io =
      el && typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries) => {
            if (entries.some((x) => !x.isIntersecting)) setPicked(null);
          })
        : null;
    if (el) io?.observe(el);
    return () => {
      document.removeEventListener('click', onClick, true);
      io?.disconnect();
    };
  }, [picked]);

  const closePop = () => {
    setPop(null);
    setPicked(null);
    window.getSelection()?.removeAllRanges();
  };

  const createAnnotation = async (kind: AnnotationKind, body: string): Promise<boolean> => {
    if (!pop) return false;
    if (conflict) {
      // 发现新版本后还开着的编辑框：这一版存不进去了（服务端会回 409），文字留在框里
      toast(conflictAnnotationMessage(conflict));
      return false;
    }
    try {
      const req: CreateAnnotationRequest = { version, anchor: pop.anchor, kind, body };
      const res = await writing(() => api<AnnotationResponse>('POST', `/api/web/pages/${encodeURIComponent(pageId)}/annotations`, req));
      setAnnotations((list) => [...list, res.annotation]);
      closePop();
      toast('批注已保存，提交时一起发出');
      return true;
    } catch (err) {
      // 保存失败时编辑框和文字都留着（AnnotationEditor 只在成功后关闭）
      handleWriteError(err, OFFLINE_ANNOTATION_MESSAGE);
      return false;
    }
  };

  // 改、删、标为已解决都带上正在看的版本：Agent 已经发了新版本时服务端回 version_conflict，和新建批注一样走 handleWriteError
  const updateAnnotation = async (a: AnnotationDTO, kind: AnnotationKind, body: string): Promise<boolean> => {
    if (conflict) {
      toast(conflictAnnotationMessage(conflict));
      return false;
    }
    try {
      const res = await writing(() => annotationApi.update(a.id, version, kind, body));
      setAnnotations((list) => list.map((x) => (x.id === a.id ? res.annotation : x)));
      return true;
    } catch (err) {
      handleWriteError(err, OFFLINE_ANNOTATION_MESSAGE);
      return false;
    }
  };

  const deleteAnnotation = async (a: AnnotationDTO) => {
    try {
      await writing(() => annotationApi.remove(a.id, version));
      setAnnotations((list) => list.filter((x) => x.id !== a.id));
      toast('批注已删除');
    } catch (err) {
      handleWriteError(err);
    }
  };

  const [resolving, setResolving] = useState<string | null>(null);
  const toggleResolved = async (a: AnnotationDTO) => {
    setResolving(a.id);
    try {
      const res = await writing(() => annotationApi.resolve(a.id, version, a.status !== 'resolved'));
      setPrevAnnotations((list) => list.map((x) => (x.id === a.id ? res.annotation : x)));
    } catch (err) {
      handleWriteError(err);
    } finally {
      setResolving(null);
    }
  };

  // 文字批注的原文高亮：CSS Custom Highlight API，不支持时只在侧栏显示。
  const rangesRef = useRef(new Map<string, Range>());
  useLayoutEffect(() => {
    const doc = docRef.current;
    const ranges = new Map<string, Range>();
    if (doc && highlightSupported()) {
      for (const a of annotations) {
        if (a.anchor.type !== 'text') continue;
        const el = doc.querySelector(`[data-block="${CSS.escape(a.anchor.block)}"]`);
        if (!el) continue;
        const pos = locateQuote(blockText(el).text, a.anchor.quote);
        const r = pos ? rangeFromOffsets(el, pos.start, pos.end) : null;
        if (r) ranges.set(a.id, r);
      }
    }
    rangesRef.current = ranges;
    setHighlight('anno', [...ranges.values()]);
  }, [annotations, blocks]);
  useEffect(
    () => () => {
      setHighlight('anno', []);
      setHighlight('anno-flash', []);
      setHighlight('anno-pending', []);
    },
    [],
  );

  const [flashBlock, setFlashBlock] = useState<string | null>(null);
  const flashTimer = useRef(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const annoBtnRef = useRef<HTMLButtonElement>(null);
  const sheetCloseRef = useRef<HTMLButtonElement>(null);
  /** 收起底部面板（收起按钮、遮罩、Esc），焦点回到提交栏里的「批注」按钮。 */
  const closeSheet = useCallback(() => {
    setSheetOpen(false);
    window.setTimeout(() => annoBtnRef.current?.focus({ preventScroll: true }), 0);
  }, []);
  useEffect(() => {
    if (!sheetOpen) return;
    sheetCloseRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSheet();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sheetOpen, closeSheet]);

  const jumpToAnnotation = (a: AnnotationDTO) => {
    // 从底部面板跳转时，面板收起后焦点回到批注按钮，不留在被隐藏的面板里
    if (sheetOpen) closeSheet();
    window.clearTimeout(flashTimer.current);
    const range = rangesRef.current.get(a.id);
    if (range) {
      openDetailsFor(range.startContainer);
      scrollIntoClearView(range, 'center');
      setHighlight('anno-flash', [range]);
      flashTimer.current = window.setTimeout(() => setHighlight('anno-flash', []), 1200);
      return;
    }
    const doc = docRef.current;
    const el = isPageAnchor(a) ? null : doc?.querySelector(`[data-block="${CSS.escape(a.anchor.block)}"]`);
    if (!el) {
      // 挂在整页（或这一段已经不在正文里）：滚到正文开头，正文的纸面描一圈，再用轻提示说一句，不能点了没反应
      if (doc) {
        scrollIntoClearView(doc, 'center');
        flash(doc, 'doc-flash', 1400);
      }
      toast(isPageAnchor(a) ? '这条批注挂在整页，没有对应的段落' : '正文里找不到这条批注对应的段落');
      return;
    }
    openDetailsFor(el);
    scrollIntoClearView(el, 'center');
    setFlashBlock(a.anchor.block);
    flashTimer.current = window.setTimeout(() => setFlashBlock(null), 1200);
  };

  const annotatedBlocks = useMemo(
    () => new Set(annotations.filter((a) => a.anchor.type === 'block' && !isPageAnchor(a)).map((a) => a.anchor.block)),
    [annotations],
  );

  const quoteOf = (a: AnnotationDTO) => {
    if (a.anchor.type === 'text') return a.anchor.quote.exact;
    if (isPageAnchor(a)) return '整页';
    const snippet = blockSnippet(blockById.get(a.anchor.block));
    return `整段：${snippet || a.anchor.section || a.anchor.block}`;
  };

  /* ---------------- 提交、修改批阅、复制提示 ---------------- */

  const [confirm, setConfirm] = useState<Verdict | null>(null);
  const commentRef = useRef<HTMLInputElement>(null);
  /**
   * 总评框展开着（平板和手机上提交栏放不下一直摆着的总评框，点「总评」才换出来；电脑上总评框一直在，这个状态不起作用）。
   * 展开时总评框占掉进度、「下一题」「批注」的位置，三个结论按钮不动；离开总评框就收回去。
   */
  const [commentOpen, setCommentOpen] = useState(false);
  useEffect(() => {
    if (!commentOpen) return;
    // 切到别的应用时总评框失焦但不收（见 onBlur）；回来时焦点没回到总评框里就收起
    const onBack = () => {
      if (document.visibilityState !== 'visible') return;
      window.setTimeout(() => {
        if (document.activeElement !== commentRef.current) setCommentOpen(false);
      }, 0);
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [commentOpen]);
  const openComment = () => {
    // 同步渲染出输入框再聚焦：还在这次点按里，手机才会弹出键盘
    flushSync(() => setCommentOpen(true));
    commentRef.current?.focus();
  };

  /**
   * 方案的同意、要求修改、否决：校验后弹确认框。汇报的「已阅」（verdict 一律 approve）、方案的「不归我管，别跟了」「先放着」：
   * 点一下就提交，不弹确认框（见 submitStep）。
   */
  const startSubmit = (verdict: Verdict) => {
    // 一点就提交、没有确认弹窗：正在写的批注（浮层或侧栏里的编辑框）还没存，先让人保存或取消，免得提交后跟着页面跳走丢掉
    if (isOneTap(pageType, verdict) && (pop || sideEditorOpen())) {
      toast(`先保存或取消正在写的批注，再点「${isReport ? ACKNOWLEDGED_LABEL : VERDICT_LABEL[verdict]}」`);
      return;
    }
    const step = submitStep({
      type: pageType,
      online,
      verdict,
      decisions,
      answers: draft.answers,
      comment: draft.comment,
      annotationCount: annotations.length,
      settled: handedIds(handoverRef.current),
    });
    if (step.kind === 'invalid') {
      const { check } = step;
      toast(check.message);
      if (check.code === 'required_unanswered') setNeed(new Set(check.missing));
      if (check.decisionId) scrollToDecision(check.decisionId);
      else openComment();
      return;
    }
    if (step.kind === 'offline') {
      // 不打开确认弹窗：草稿已经在本机，什么都不会丢
      toast(OFFLINE_SUBMIT_MESSAGE);
      return;
    }
    if (step.kind === 'confirm') setConfirm(step.verdict);
    else {
      setOneTap(step.verdict);
      void doSubmit(step.verdict);
    }
  };

  /** 提交成功、正在找下一份：确认弹窗留着，按钮写「已提交，正在找下一份…」（点一下就提交的没有弹窗：点的那个按钮写「正在找下一份…」）。 */
  const [advancing, setAdvancing] = useState(false);
  /**
   * 点一下就提交的结论提交成功、还在找下一份时先不换成提交后的样子（没有确认弹窗挡着，换了会先闪一下再跳走）：
   * 结果先放在这里，留在本页时（stayAfterSubmit）再用上。
   */
  const heldRef = useRef<ReviewMutationResponse | null>(null);

  /** 随「已阅」交给 Agent 的批注和总评（N 和确认框的条数算法一致，含从更早版本带过来的）。 */
  const reportFeedback = (comment: string | null | undefined): ReportFeedback => ({ annotations: annotations.length, comment: !!comment?.trim() });

  const doSubmit = async (verdict: Verdict) => {
    setBusy(true);
    let submittedVerdict: Verdict;
    try {
      await flush();
      const d = draftRef.current;
      const req: SubmitReviewRequest = { version, verdict, answers: d.answers, comment: d.comment };
      const res = await writing(() => api<ReviewMutationResponse>('POST', `/api/web/pages/${encodeURIComponent(pageId)}/review/submit`, req));
      cancel();
      reviewRef.current = res.review;
      if (res.handover !== undefined) applyHandover(res.handover);
      if (isOneTap(pageType, verdict)) {
        heldRef.current = res;
      } else {
        setReview(res.review);
        setPageStatus(res.page.status);
      }
      clearLocalDraft(storage, pageId, version);
      setNeed(new Set());
      notifyPendingChanged();
      submittedVerdict = verdictOf(res.review) ?? verdict;
    } catch (err) {
      setConfirm(null);
      setBusy(false);
      setOneTap(null);
      if (errorCode(err) === 'required_unanswered') {
        const id = issueDecisionId(errorField(err));
        if (id) {
          setNeed(new Set([id]));
          scrollToDecision(id);
        }
      }
      handleWriteError(err, OFFLINE_SUBMIT_MESSAGE);
      return;
    }
    // 批完一份：直接进入同一空间的下一份（顺序和「下一份」一致，打不开的跳过）。锚点和页头的队列一样
    const from = isReport
      ? { id: pageId, title, verdict: submittedVerdict, type: pageType, feedback: reportFeedback(draftRef.current.comment) }
      : { id: pageId, title, verdict: submittedVerdict };
    await advanceFrom(from, stayAfterSubmit);
  };

  /** 交出去之后找下一份：找到就切过去（详情已取回），找不到（批完了、没取到）调 stay 留在本页。 */
  const advanceFrom = async (from: SubmittedPage, stay: (data: QueueData | null) => void) => {
    setAdvancing(true);
    const found = onAdvance ? await within(findNextReview((path) => api('GET', path), data.page.space.id, queueAnchor), ADVANCE_TIMEOUT_MS) : null;
    if (!aliveRef.current) return;
    if (found?.kind === 'next' && onAdvance?.(from, found.detail)) {
      // 正常情况下马上换页、这个组件随之卸载；换页被打断（例如同时按了后退）时别让确认弹窗一直卡着
      window.setTimeout(() => {
        if (aliveRef.current) stay(null);
      }, 2000);
      return;
    }
    stay(found?.kind === 'stay' ? found.data : null);
  };

  /** 提交后留在本页（这个空间批完了，或者下一份没取到）：回到顶部看「批完了」或「下一份」，焦点放到它的主操作上。 */
  const stayAfterSubmit = (data: QueueData | null) => {
    const held = heldRef.current;
    heldRef.current = null;
    if (held) {
      setReview(held.review);
      setPageStatus(held.page.status);
    }
    setAdvancing(false);
    setBusy(false);
    setOneTap(null);
    setConfirm(null);
    setFocusNextUp((n) => n + 1);
    if (data) queueState.adopt(data);
    else queueState.reload();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast(isReport ? ackToast(reportFeedback(held?.review.comment ?? draftRef.current.comment)) : '已提交批阅');
  };

  /* ---------------- 按题提交：先交已答的几题 ---------------- */

  /** 「先交已答的 N 题」的确认框：要交的题（打开时定下，确认框开着时不变）。 */
  const [handConfirm, setHandConfirm] = useState<string[] | null>(null);
  /** 交完一部分后留在本页（这个空间批完了，或者下一份没取到）：页头下面给「批完了」「下一份」的入口。 */
  const [handedStay, setHandedStay] = useState(false);

  const startHandOver = () => {
    // 交完会跳到下一份：正在写的批注还没存，先让人保存或取消
    if (pop || sideEditorOpen()) {
      toast('先保存或取消正在写的批注，再交');
      return;
    }
    if (!online) {
      toast(OFFLINE_SUBMIT_MESSAGE);
      return;
    }
    // 草稿里已交的题本来就是交出去的答案（见 applyHandover）
    const plan = handoverPlan(decisions, draftRef.current.answers, handoverRef.current);
    if (!plan.available) return;
    setHandConfirm(plan.ready.map((d) => d.id));
  };

  const doHandOver = async (ids: string[]) => {
    setBusy(true);
    let left = 0;
    try {
      await flush();
      const d = draftRef.current;
      const req: HandOverRequest = { version, ids, answers: d.answers, comment: d.comment };
      const res = await writing(() => api<ReviewMutationResponse>('POST', `/api/web/pages/${encodeURIComponent(pageId)}/review/handover`, req));
      cancel();
      reviewRef.current = res.review;
      baseRef.current = res.review.updatedAt;
      setReview(res.review);
      setPageStatus(res.page.status);
      applyHandover(res.handover ?? null);
      // 草稿已经随这次一起存到服务端
      const local = readLocalDraft(storage, pageId, version);
      if (local) writeLocalDraft(storage, pageId, version, { ...local, synced: true, baseUpdatedAt: res.review.updatedAt });
      notifyPendingChanged();
      left = handoverProgress(decisions, res.handover ?? null).left;
    } catch (err) {
      setHandConfirm(null);
      setBusy(false);
      if (errorCode(err) === 'already_handed_over') {
        // 别的设备刚交过：拿最新的再看
        toast(errorMessage(err));
        onReload();
        return;
      }
      const id = issueDecisionId(errorField(err));
      if (id) scrollToDecision(id);
      handleWriteError(err, OFFLINE_SUBMIT_MESSAGE);
      return;
    }
    // 和提交别的结论一样进入下一份（跳过交了一部分的页面，这一份也不算）；handed 时提示不显示 verdict
    await advanceFrom({ id: pageId, title, verdict: 'approve', handed: { count: ids.length, left } }, (queue) => stayAfterHandOver(queue, ids.length, left));
  };

  /** 交完一部分后留在本页：回到顶部看「批完了」或「下一份」，剩下的题接着能答。 */
  const stayAfterHandOver = (data: QueueData | null, count: number, left: number) => {
    setAdvancing(false);
    setBusy(false);
    setHandConfirm(null);
    setHandedStay(true);
    setFocusNextUp((n) => n + 1);
    if (data) queueState.adopt(data);
    else queueState.reload();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast(handedToast(null, count, left));
  };

  /** 恢复已归档的页面，回到待批阅；重新载入后接着批（草稿还在）。 */
  const restore = async () => {
    setBusy(true);
    try {
      await writing(() => api('POST', `/api/web/pages/${encodeURIComponent(pageId)}/restore`));
      notifyPendingChanged();
      toast(isReport ? '已恢复，可以接着看' : '已恢复，可以接着批阅');
      onReload();
    } catch (err) {
      handleWriteError(err);
    } finally {
      setBusy(false);
    }
  };

  const reopen = async () => {
    setBusy(true);
    try {
      // 撤回的是先交的几批（整页还没提交）时页面还能编辑：先把还没存的草稿存上，免得下面换成服务端的草稿时丢掉
      if (reviewRef.current?.state !== 'submitted') await flush();
      const req: ReopenReviewRequest = { version };
      const wasSubmitted = reviewRef.current?.state === 'submitted';
      const res = await writing(() => api<ReviewMutationResponse>('POST', `/api/web/pages/${encodeURIComponent(pageId)}/review/reopen`, req));
      // 撤回后接着批：沿用过来、和上一版对不上的答案同样去掉（见 dropChangedCarries）
      const answers = dropChangedCarries(decisions, sanitizeAnswers(decisions, res.review.answers), data.previousReview).answers;
      const next: DraftState = { answers, comment: res.review.comment };
      draftRef.current = next;
      setDraft(next);
      // 撤回的是还没取走的几批时，那几题回到可以改的草稿；已经取走的还锁着
      applyHandover(res.handover ?? null);
      setHandedStay(false);
      reviewRef.current = res.review;
      baseRef.current = res.review.updatedAt;
      setReview(res.review);
      setPageStatus(res.page.status);
      // 提交后还没等到队列就撤回了：不再把焦点挪到「下一份」上
      setFocusNextUp(0);
      queueState.reload();
      notifyPendingChanged();
      toast(
        isReport
          ? '已撤回「已阅」，可以接着写批注；看完再点「已阅」'
          : wasSubmitted
            ? '已撤回提交，可以继续修改；改完需要重新提交'
            : '已撤回先交给 Agent 的题，可以接着改',
      );
      // 更早版本上没随批阅提交过的批注，这一版提交着时只能挂在「上一版没发出的批注」里；撤回后它们带进这一版，重新取一次批注
      if (prevAnnotations.some((a) => !a.submitted)) {
        try {
          const d = await api<PageDetailResponse>('GET', `/api/web/pages/${encodeURIComponent(pageId)}`);
          if (aliveRef.current && d.version.version === version) {
            setAnnotations(d.annotations);
            setPrevAnnotations(d.previousAnnotations);
          }
        } catch {
          /* 取不到时保持现状，刷新页面后会显示 */
        }
      }
    } catch (err) {
      handleWriteError(err);
    } finally {
      setBusy(false);
    }
  };

  const [promptFallback, setPromptFallback] = useState<string | null>(null);
  const copyPrompt = async () => {
    const verdict = verdictOf(review);
    if (!review || !verdict) return;
    const text = agentPrompt({
      publicUrl,
      title,
      version,
      verdict,
      ref: data.page.slug ?? pageId,
      report: isReport ? reportFeedback(review.comment) : undefined,
    });
    if (await copyText(text)) toast('已复制，发给 Agent 即可');
    else setPromptFallback(text);
  };

  /* ---------------- 回到前台、恢复联网时刷新 ---------------- */

  /** 刷新时要看的最新状态（请求回来时组件已经重新渲染过）。blocked：正在提交、确认弹窗开着，这时不刷新。 */
  const liveRef = useRef({ pageStatus, conflict, saveStatus, blocked: false });
  liveRef.current = { pageStatus, conflict, saveStatus, blocked: busy || confirm !== null || handConfirm !== null };

  /**
   * 刷新后正文上方多出、少了东西（例如新的回复卡片、页头折行）时正文不能跳。有滚动锚定的浏览器自己会补；
   * 没有的（iOS 26 及更早的 Safari）在换数据前记下屏幕上第一段正文的位置，渲染后把滚动位置补回来。
   */
  const scrollAnchorRef = useRef<{ el: Element; top: number } | null>(null);
  const rememberScrollAnchor = () => {
    if (scrollY <= 0 || typeof CSS === 'undefined' || CSS.supports('overflow-anchor', 'auto')) return;
    const el = Array.from(document.querySelectorAll('.doc [data-block]')).find((b) => b.getBoundingClientRect().bottom > 0);
    if (el) scrollAnchorRef.current = { el, top: el.getBoundingClientRect().top };
  };
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor) return;
    scrollAnchorRef.current = null;
    if (!anchor.el.isConnected) return;
    const delta = anchor.el.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) >= 1) window.scrollBy(0, delta);
  });

  const refreshSeqRef = useRef(0);
  /** 重新取详情，按 refresh.ts 的规则更新。取不到（断网、服务器出错）时保持现状，下次回到前台或联网后再取。 */
  const refreshDetail = async () => {
    const w = writesRef.current;
    if (liveRef.current.blocked || w.inFlight > 0) return;
    const count = w.count;
    // 两次刷新同时在途（回到前台和恢复联网挨着来）：只用最后发出的那次，先发后到的旧响应不要
    const seq = ++refreshSeqRef.current;
    let fresh: PageDetailResponse;
    try {
      fresh = await api<PageDetailResponse>('GET', refreshPath(pageId, version, isCurrent));
    } catch {
      return;
    }
    const live = liveRef.current;
    if (!aliveRef.current || live.blocked || w.count !== count || seq !== refreshSeqRef.current) return;
    const editingNow = popOpenRef.current || sideEditorOpen();
    const unsaved = live.saveStatus === 'pending' || live.saveStatus === 'saving' || live.saveStatus === 'error' || live.saveStatus === 'rejected';
    const plan = planRefresh(
      { version, isCurrent, conflict: live.conflict, review: reviewRef.current, pageStatus: live.pageStatus, editing: editingNow, draftUnsaved: unsaved, isReport },
      fresh,
    );
    switch (plan.kind) {
      case 'newer':
        // 和提交时收到 409 一样（detectConflict）：这一版的草稿不再发出，写的东西都留着，「去第 N 版」时带过去
        cancel();
        setConflict(plan.conflict);
        return;
      case 'update': {
        rememberScrollAnchor();
        onFreshDetail?.(fresh, false);
        setPageStatus(fresh.page.status);
        // 按题提交的情况跟着服务端换：别的设备上交了几题，这里也锁住
        const freshHandover = fresh.handover ?? null;
        const before = handoverRef.current;
        if (JSON.stringify(before) !== JSON.stringify(freshHandover)) {
          const gained = Object.keys(freshHandover?.decisions ?? {}).filter((id) => !handedOf(before, id)).length;
          applyHandover(freshHandover);
          if (gained > 0 && !plan.message) toast(`有 ${gained} 题在别处交给了 Agent，已经锁住`);
        }
        if (plan.takeReview) {
          reviewRef.current = fresh.review;
          setReview(fresh.review);
        }
        // 正在写、改批注时先不换这一版的批注（侧栏里正在改的那一条不能被换掉），下次刷新再换
        // 没变时保留原来的数组：不然正文里的批注高亮会全部重新定位一遍
        if (!editingNow) setAnnotations((prev) => sameJson(prev, fresh.annotations));
        setPrevAnnotations((prev) => sameJson(prev, fresh.previousAnnotations));
        if (plan.message) toast(plan.message);
        return;
      }
      case 'rebuild':
        toast(plan.message);
        if (onFreshDetail) onFreshDetail(fresh, true);
        else onReload();
        return;
      case 'hold':
        holdForCopy(plan.message);
        return;
      case 'skip':
        return;
    }
  };
  useForegroundRefresh(() => {
    if (liveRef.current.blocked) return;
    void refreshDetail();
    // 页头的上一份、下一份和位置，提交后的「批完了」「下一份」：新数据回来之前照旧显示
    queueState.refresh();
  });

  /* ---------------- 题目之间：下一题、上一题、去提交 ---------------- */

  const barRef = useRef<HTMLDivElement>(null);
  useDockHeight(barRef);
  useRevealTabFocus();
  const submitBtnRef = useRef<HTMLButtonElement>(null);

  /** 当前所在的题：最近作答、聚焦或跳到的那题还在屏幕上就用它；否则按滚动位置，取屏幕中线以上的最后一题。 */
  const currentDecision = (): string | null => {
    const vh = window.innerHeight;
    const last = lastDecRef.current;
    const rect = (id: string) => document.getElementById(`dec-${id}`)?.getBoundingClientRect();
    const r = last ? rect(last) : undefined;
    if (last && r && r.bottom > 0 && r.top < vh) return last;
    let cur: string | null = null;
    for (const d of decisions) {
      const rd = rect(d.id);
      if (rd && rd.top < vh / 2) cur = d.id;
    }
    return cur;
  };

  const jumpTo = (id: string, focus: boolean | 'choice') => {
    lastDecRef.current = id;
    scrollToDecision(id, focus);
  };

  /** 去提交：提交栏悬浮在底部，焦点放到「同意并提交」，提交栏闪一下。页面被放大时提交栏回到了页面末尾，先滚过去。 */
  const goSubmit = () => {
    const btn = submitBtnRef.current;
    if (!btn) return;
    if (dockClearance() === 0) btn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    btn.focus({ preventScroll: true });
    flash(barRef.current, 'bar-flash', 1400);
  };

  /** 下一题：下一道还没答的题（必答优先），全部答完就去提交。 */
  const goNext = (focus: boolean | 'choice') => {
    const target = nextUnanswered(decisions, draftRef.current.answers, currentDecision(), handedIds(handoverRef.current), collapsedRef.current);
    if (target) jumpTo(target.id, focus);
    else goSubmit();
  };

  /** 上一题：文档顺序里的前一题；焦点在提交栏（总评、三个结论）时回到最后一题。 */
  const goPrev = () => {
    const active = document.activeElement;
    // 「批注」「总评」按钮也在提交栏里，但焦点在它们上面（例如收起批注面板后）不算「在提交栏」
    const inBar = !!active && !!barRef.current?.contains(active) && !active.closest('.anno-btn, .comment-toggle');
    const cur = inBar ? null : currentDecision();
    // 收起的细项不算（和「下一题」一样跳过）
    const skip = collapsedRef.current;
    let target = inBar ? lastDecision(decisions, skip) : null;
    if (cur) {
      // 当前这题已经整个滚出了屏幕上方：先回到它
      const r = document.getElementById(`dec-${cur}`)?.getBoundingClientRect();
      target = r && r.bottom <= 0 && !skip.has(cur) ? (decisions.find((d) => d.id === cur) ?? null) : previousDecision(decisions, cur, skip);
      if (!target) toast('已经是第一题了');
    } else if (!inBar) {
      toast('前面没有题了');
    }
    if (target) jumpTo(target.id, 'choice');
  };

  // 快捷键 J 下一题、K 上一题：只在能作答时生效；在输入框里打字、弹窗或批注框打开时不触发
  const navRef = useRef({ jumpTo, goSubmit, goNext, goPrev, blocked: false });
  navRef.current = { jumpTo, goSubmit, goNext, goPrev, blocked: confirm !== null || handConfirm !== null || promptFallback !== null || sheetOpen || pop !== null };
  // 引用不变的回调，题目卡片不会因为它们每次渲染都重画
  const onCardNext = useCallback((id: string, viaKeyboard: boolean) => navRef.current.jumpTo(id, viaKeyboard), []);
  const onGoSubmit = useCallback(() => navRef.current.goSubmit(), []);
  /** 展开一道细项（正文里的「改」、概要卡里的细项）并跳过去：先同步渲染出完整的卡片，再按跳题的规则滚到顶栏和提交栏之间。 */
  const openMinor = useCallback((id: string, viaKeyboard: boolean) => {
    flushSync(() => setOpenedMinors((prev) => (prev.has(id) ? prev : new Set(prev).add(id))));
    navRef.current.jumpTo(id, viaKeyboard);
  }, []);
  /** 收起一道还没作答的细项：焦点放到收起后那一行的「改」上，键盘用户不丢位置。 */
  const collapseMinor = useCallback((id: string) => {
    flushSync(() =>
      setOpenedMinors((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      }),
    );
    document.getElementById(`dec-${id}`)?.querySelector<HTMLElement>('.mini-open')?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!editable || decisions.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if ((key !== 'j' && key !== 'k') || isTypingTarget(e.target) || navRef.current.blocked) return;
      e.preventDefault();
      if (key === 'j') navRef.current.goNext('choice');
      else navRef.current.goPrev();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [editable, decisions.length]);

  /* ---------------- 渲染 ---------------- */

  const actKind = touchActionKind({ touch, editable, writing: pop !== null, textSelected: sel?.via === 'touch', picked });

  const { answers, comment } = draft;
  const required = countRequiredSettled(decisions, answers, handover);
  const settled = useMemo(() => handedIds(handover), [handover]);
  // 按题提交：已交几题、还剩几题，现在能不能「先交已答的 N 题」（方案、两道题以上、至少留一题不交）
  const progress = handoverProgress(decisions, handover);
  const handPlan = handoverPlan(decisions, answers, handover);
  const canHandOverNow = editable && !isReport && handPlan.available;
  const handLabel = handoverActionLabel(handPlan.ready.length);
  const handHint = handoverActionHint(handPlan.left);
  // 沿用的题：沿用第几版、推荐已改、上一版的选项已经没有了、题目和上一版不同。只在能作答时标
  const previousReview = data.previousReview;
  const carry = useMemo<CarryMap>(
    () => (editable ? carryByDecision(decisions, answers, previousReview, init.changed) : {}),
    [editable, decisions, answers, previousReview, init.changed],
  );
  const recChangedAny = decisions.some((d) => carry[d.id]?.recChanged);
  // 正文里收起的细项（没作答、没展开），不展开就按推荐办
  // 要机主看一眼的细项（推荐和他上次见到的不一样、他以前答过而这一版没沿用上、沿用的答案推荐已改）：不收起，概要卡里列出来，确认框逐项列出
  // 只在能作答时提示（和沿用提示一样）：提交以后这些细项按结论照常显示成「按推荐」或「没展开」，和发给 Agent 的说法一致
  const notices = useMemo(() => (editable ? minorNotices(decisions, answers, previousReview) : NO_NOTICES), [editable, decisions, answers, previousReview]);
  const attention = useMemo(() => attentionMinors(decisions, handover, carry, notices), [decisions, handover, carry, notices]);
  const collapsed = useMemo(() => collapsedMinors(decisions, answers, openedMinors, handover, attention), [decisions, answers, openedMinors, handover, attention]);
  // 细项的「按推荐办」在这一页上成不成立：能作答时、提交的结论是同意或要求修改时成立；否决、不归我管、先放着时只说没展开（和给 Agent 的说法一致）
  const submittedVerdict = submitted ? verdictOf(review) : null;
  const minorApplies = editable || submittedVerdict === 'approve' || submittedVerdict === 'revise';
  collapsedRef.current = collapsed;
  // 和上一版比改了什么（服务端算好的；第 1 版、旧服务端没有）：章节标题和目录旁的记号、题目卡片上的记号
  const versionDiff = data.versionDiff;
  const marks = useMemo(() => sectionMarks(parsed.toc, versionDiff), [parsed.toc, versionDiff]);
  const decChanges = useMemo(() => decisionChanges(versionDiff), [versionDiff]);
  const answeredAll = decisions.filter((d) => isDecisionAnswered(d, answers[d.id])).length;
  // 只读时的「已答 x/y 题」：没作答的细项（按推荐办）不算进 y，没有细项的页面和以前一样
  const decisionTotal = decisions.filter((d) => !isMinor(d) || isDecisionAnswered(d, answers[d.id])).length;
  // 上一版的批注：已经发给 Agent 的（可标为已解决）和没随批阅提交过、等 Agent 发布下一版时带过去的（只读）
  const { sent: sentPrev, unsent: unsentPrev } = splitPrevious(prevAnnotations);
  // Agent 的回复和进展（旧服务端没有 notes）：只读 data.notes，回到前台刷新时跟着换。回复的批注在批注栏里的跟在那条批注下面，其余放进卡片
  const notes = data.notes;
  const freshNotes = useNotesSeen(pageId, notes);
  const listedAnnos = useMemo(() => new Set([...annotations, ...prevAnnotations].map((a) => a.id)), [annotations, prevAnnotations]);
  const placedNotes = useMemo(() => placeNotes(notes, listedAnnos), [notes, listedAnnos]);
  const origin = typeof window === 'undefined' ? null : window.location.origin;
  const replyView: ReplyView = { fresh: freshNotes, origin };
  const repliesOf = (a: AnnotationDTO) => annotationReplies(a, placedNotes.byAnnotation.get(a.id), data.page.versions);
  const openPrev = sentPrev.filter((a) => a.status === 'open');
  const repliedPrev = openPrev.filter((a) => a.agentReply || placedNotes.byAnnotation.has(a.id)).length;
  /** 从更早版本带到这一版、还没发给 Agent 的批注（这一版提交后就随批阅发出了）。 */
  const carriedAnnos = carriedSummary(editable ? annotations : []);
  const annoView: AnnotationView = { version, submitted, current: isCurrent };
  const prevCardRef = useRef<HTMLElement>(null);
  const annoCardRef = useRef<HTMLElement>(null);
  const showSidebarSection = (ref: RefObject<HTMLElement | null>) => {
    if (window.matchMedia(SHEET_LAYOUT_QUERY).matches) setSheetOpen(true);
    else ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const handedRecord = (id: string) => {
    const record = handedOf(handover, id);
    return record ? { record, version } : null;
  };

  /** 题目卡片上「要看一眼」的那句：推荐和他上次见到的不一样、他以前答的没沿用上（选项没了、题目改了的由沿用提示说，不重复）。 */
  const noticeTip = (d: Decision): string | null => {
    const c = carry[d.id];
    return notices.has(d.id) && !c?.gone && !c?.changed ? attentionText(d, carry, notices) : null;
  };

  const renderDecision = useCallback(
    (block: BriefingBlock) => {
      const d = decisions.find((x) => x.id === block.decisionId);
      if (!d) return null;
      if (collapsed.has(d.id)) {
        // 收起的细项：一行「细项：题干，按推荐：…」和「改」；和上一版比的变化照样标出来
        return <MinorRow decision={d} changes={decisionTags(decChanges.get(d.id), null)} editable={editable && oneTap === null} applies={minorApplies} onOpen={openMinor} />;
      }
      const n = editable ? nextUnanswered(decisions, answers, d.id, settled, collapsed) : null;
      const next: NextTarget | null = n ? { id: n.id, index: numbers.get(n.id) ?? null, question: n.question, required: n.required } : null;
      // 点开的细项还没作答、也没写备注时可以收起（作答过的保持展开）
      // 点开过、还没作答的细项可以收起（作答过的、要看一眼的不给）
      const collapsible = canCollapseMinor(d, answers[d.id], openedMinors, attention, handover);
      return (
        <DecisionCard
          decision={d}
          index={numbers.get(d.id) ?? null}
          answer={answers[d.id]}
          editable={editable && oneTap === null}
          carry={carry[d.id] ?? null}
          changes={decisionTags(decChanges.get(d.id), carry[d.id] ?? null, (handedOf(handover, d.id)?.version ?? version) < version)}
          need={need.has(d.id)}
          onChange={onAnswer}
          next={next}
          onNext={onCardNext}
          onGoSubmit={onGoSubmit}
          handed={handedRecord(d.id)}
          onCollapse={collapsible ? collapseMinor : undefined}
          notice={noticeTip(d)}
        />
      );
    },
    [decisions, numbers, answers, editable, carry, decChanges, need, onAnswer, onCardNext, onGoSubmit, handover, version, settled, collapsed, openedMinors, oneTap, openMinor, collapseMinor, notices, minorApplies, attention],
  );

  /** 跳到某一节的标题（目录、页首总括里的章节名）：滚到顶栏下面，焦点跟到标题上，键盘用户接着往下读，面板收起后焦点也不会丢。 */
  const goHeading = (blockId: string) => {
    setSheetOpen(false);
    const h = document.getElementById(headingAnchorId(blockId));
    if (!h) return;
    h.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1');
    h.focus({ preventScroll: true });
  };
  const versionNote = (
    <VersionNote diff={versionDiff} changes={parsed.frontMatter?.changes} toc={parsed.toc} decisions={decisions} onJumpSection={goHeading} />
  );

  const breadcrumbs = data.page.breadcrumbs;
  const space = data.page.space;
  const verdict = verdictOf(review);
  /** 结论是「不归我管，别跟了」「先放着」：没有要改的，「修改批阅」叫「撤回」。 */
  const reopenLabel = isQuickVerdict(verdict) ? '撤回' : '修改批阅';

  let stateBanner: ReactNode = null;
  if (submitted && verdict && isReport) {
    // 汇报：结论只有「已阅」，说清楚随它交出去了几条批注、有没有总评
    const what = feedbackText(reportFeedback(review.comment));
    const said = review.comment ? <div className="said">总评：{review.comment}</div> : null;
    if (collected) {
      stateBanner = (
        <div className="banner collected">
          <span className="ico" aria-hidden="true">
            <IconCheck />
          </span>
          <div className="grow">
            <b>{review.collectedByKeyName ?? 'Agent'}</b> {atTime(review.collectedAt).trimStart()}取走了结果（<VerdictChip verdict={verdict} type="report" />
            {what ? `，${what}` : null}）。
            <div className="sub">页面已只读。如需补充意见，请让 Agent 发布新版本。</div>
            {said}
          </div>
        </div>
      );
    } else {
      stateBanner = (
        <div className="banner ack">
          <span className="ico" aria-hidden="true">
            <IconCheck />
          </span>
          <div className="grow">
            你{atTime(review.submittedAt)}标为 <VerdictChip verdict={verdict} type="report" />
            {ackSuffix(reportFeedback(review.comment))}。
            {isCurrent ? <div className="sub">Agent 取走之前你还可以撤回；取走后页面变为只读，Agent 发布新版本时会回到「待阅」。</div> : null}
            {said}
          </div>
          {isCurrent ? (
            <div className="acts">
              <button type="button" className="btn sm" onClick={() => void copyPrompt()}>
                复制给 Agent 的提示
              </button>
              <button type="button" className="btn sm" disabled={busy} onClick={() => void reopen()}>
                撤回已阅
              </button>
            </div>
          ) : null}
        </div>
      );
    }
  } else if (submitted && verdict) {
    if (collected) {
      stateBanner = (
        <div className="banner collected">
          <span className="ico" aria-hidden="true">
            <IconCheck />
          </span>
          <div className="grow">
            <b>{review.collectedByKeyName ?? 'Agent'}</b> {atTime(review.collectedAt).trimStart()}取走了批阅结果（结论 <VerdictChip verdict={verdict} />）。
            <div className="sub">页面已只读。如需补充意见，请让 Agent 发布新版本。</div>
            {review.comment ? <div className="said">总评：{review.comment}</div> : null}
          </div>
        </div>
      );
    } else {
      stateBanner = (
        <div className={`banner ${verdict === 'approve' ? 'ok' : verdict}`}>
          <span className="ico" aria-hidden="true">
            {MARK_GLYPH[VERDICT_MARK[verdict]]}
          </span>
          <div className="grow">
            你{atTime(review.submittedAt)}提交了批阅，结论 <VerdictChip verdict={verdict} />。
            {isCurrent ? <div className="sub">{isQuickVerdict(verdict) ? QUICK_SUBMITTED_SUB[verdict] : SUBMITTED_SUB}</div> : null}
            {review.comment ? <div className="said">总评：{review.comment}</div> : null}
          </div>
          {isCurrent ? (
            <div className="acts">
              <button type="button" className="btn sm" onClick={() => void copyPrompt()}>
                复制给 Agent 的提示
              </button>
              <button type="button" className="btn sm" disabled={busy} onClick={() => void reopen()}>
                {reopenLabel}
              </button>
            </div>
          ) : null}
        </div>
      );
    }
  }

  /** 批完之后的下一份待批阅（队列是最新的才显示，免得提交后先闪一下旧的；正在找下一份时也不显示）。 */
  const nextPage = submitted && isCurrent && !conflict && !advancing && queueState.fresh ? (queueState.queue ? autoNext(queueState.queue) : null) : null;

  let bar: ReactNode;
  const syncNote = editable ? draftSyncNote(saveStatus, online) : null;
  // 窄屏（没有右侧栏）打开批注与目录面板的按钮，放在提交栏里，不另外浮在提交栏上方挡内容。
  // 数的是面板里能看到的条数：这一版的（含带过来的）、已发给 Agent 还没解决的、没发出的上一版批注
  const annoBtn = (
    <button type="button" ref={annoBtnRef} className="btn sm fill anno-btn" aria-expanded={sheetOpen} onClick={() => setSheetOpen(true)}>
      <IconPencil />
      <span>
        批注 <b>{annotations.length + openPrev.length + unsentPrev.length}</b>
      </span>
    </button>
  );
  // 总评开关和总评框：方案和汇报共用（汇报的总评可选；方案选「否决」时必填）
  const commentToggle = (
    <button
      type="button"
      className={`btn sm fill comment-toggle${comment.trim() ? ' filled' : ''}`}
      aria-expanded={commentOpen}
      aria-controls="review-comment"
      aria-label={commentOpen ? '收起总评' : comment.trim() ? '总评（已填写）' : '总评'}
      title={!commentOpen && comment.trim() ? comment.trim() : undefined}
      // 按下时不让总评框失焦：点「收起」由 onClick 收起
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (!commentOpen) {
          openComment();
          return;
        }
        setCommentOpen(false);
        commentRef.current?.blur();
      }}
    >
      {commentOpen ? <IconClose /> : '总评'}
    </button>
  );
  const commentInput = (
    <input
      id="review-comment"
      ref={commentRef}
      className="input comment"
      aria-label="总评"
      placeholder={isReport ? '总评（可选）' : '总评（可选；选「否决」时必填）'}
      value={comment}
      maxLength={COMMENT_MAX_CHARS}
      // 汇报点了「已阅」、还在提交或找下一份时不再改（没有确认弹窗挡着）
      readOnly={oneTap !== null || (isReport && busy)}
      onChange={(e) => commit({ comment: e.target.value })}
      onBlur={() => {
        // 离开总评框就收回去（切到别的应用时也会失焦，那时不收）
        if (document.hasFocus()) setCommentOpen(false);
      }}
    />
  );
  if (editable && isReport) {
    // 汇报：没有题，不显示进度环和「必答」；只有一个「已阅」，有批注、总评时写明一起提交（手机窄屏上用短说法，读屏名称写全）
    const label = ackButtonLabel(reportFeedback(comment), advancing ? 'advancing' : busy ? 'submitting' : 'idle');
    bar = (
      <>
        {syncNote?.kind === 'unsynced' ? (
          <div className="progress">
            <div className="progress-text">
              <span className="unsaved" title={syncNote.title}>
                {syncNote.text}
              </span>
            </div>
          </div>
        ) : null}
        {/* 离线、或草稿被服务器拒绝时单独一行说清楚（一直挂着，读屏才会播报内容的变化） */}
        <div className="sync-note" role="status">
          {syncNote && syncNote.kind !== 'unsynced' ? syncNote.text : null}
        </div>
        {annoBtn}
        {commentToggle}
        {commentInput}
        <div className="btns ack">
          <button type="button" ref={submitBtnRef} className="btn primary" disabled={busy} aria-label={label.long} onClick={() => startSubmit('approve')}>
            <span className="lbl-long">{label.long}</span>
            <span className="lbl-short">{label.short}</span>
          </button>
        </div>
      </>
    );
  } else if (editable) {
    const pct = required.total === 0 ? 100 : Math.round((required.answered / required.total) * 100);
    const hasOpen = nextUnanswered(decisions, answers, null, settled, collapsed) !== null;
    // 有推荐已改的沿用题时不给「都好了」的暗示：进度照算，但不画对勾、「同意并提交」不突出
    // 有要看一眼、还没作答的细项时同样不给「都好了」的暗示
    const ready = required.total > 0 && required.answered === required.total && !recChangedAny && notices.size === 0;
    bar = (
      <>
        <div className="progress">
          <ProgressRing pct={pct} check={!recChangedAny && notices.size === 0} />
          <div className="progress-text">
            必答 <b>{required.answered}</b>/<b>{required.total}</b>
            <span className="pt-anno">
              {' '}
              {progress.done > 0 ? (
                <>
                  · 已交 <b>{progress.done}</b>/<b>{progress.total}</b>
                </>
              ) : (
                <>
                  · 批注 <b>{annotations.length}</b>
                </>
              )}
            </span>
            {syncNote?.kind === 'unsynced' ? (
              <span className="unsaved" title={syncNote.title}>
                {' '}
                · {syncNote.text}
              </span>
            ) : null}
          </div>
        </div>
        {/* 离线、或草稿被服务器拒绝时单独一行说清楚（一直挂着，读屏才会播报内容的变化） */}
        <div className="sync-note" role="status">
          {syncNote && syncNote.kind !== 'unsynced' ? syncNote.text : null}
        </div>
        {hasOpen ? (
          <button
            type="button"
            className="btn sm fill next-btn"
            aria-label="下一题：跳到下一道还没答的题"
            aria-keyshortcuts="J"
            title="跳到下一道还没答的题（快捷键 J）"
            onClick={(e) => goNext(e.detail === 0)}
          >
            下一题
            <kbd aria-hidden="true">J</kbd>
          </button>
        ) : null}
        {annoBtn}
        {commentToggle}
        {commentInput}
        <div className="btns">
          <Dropdown
            className="more-verdicts"
            buttonClassName="btn more-btn"
            menuClassName="up quick-menu"
            label={canHandOverNow ? `更多：${handLabel}；不归我管，别跟了；先放着` : '更多结论：不归我管，别跟了；先放着'}
            title={canHandOverNow ? `更多：${handLabel}；不归我管，别跟了；先放着` : '更多结论：不归我管，别跟了；先放着'}
            button={
              <>
                <IconMore />
                <span className="more-lbl">更多</span>
              </>
            }
          >
            {(close) => [
              canHandOverNow ? (
                <button
                  key="handover"
                  type="button"
                  role="menuitem"
                  className="menu-item quick-item handover-item"
                  disabled={busy}
                  onClick={() => {
                    close();
                    startHandOver();
                  }}
                >
                  <StatusMark kind="done" />
                  <span className="qi-text">
                    <span className="qi-label">{handLabel}</span>
                    <span className="qi-sub">{handHint}</span>
                  </span>
                </button>
              ) : null,
              ...QUICK_VERDICTS.map((v) => (
                <button
                  key={v}
                  type="button"
                  role="menuitem"
                  className="menu-item quick-item"
                  disabled={busy}
                  onClick={() => {
                    close();
                    startSubmit(v);
                  }}
                >
                  <StatusMark kind={VERDICT_MARK[v]} />
                  <span className="qi-text">
                    <span className="qi-label">{VERDICT_LABEL[v]}</span>
                    <span className="qi-sub">{progress.done > 0 ? `只管还没交的 ${progress.left} 题：` : ''}{QUICK_VERDICT_HINT[v]}</span>
                  </span>
                </button>
              )),
            ]}
          </Dropdown>
          <button type="button" className="btn danger" disabled={busy} onClick={() => startSubmit('reject')}>
            否决
          </button>
          <button type="button" className="btn warn" disabled={busy} onClick={() => startSubmit('revise')}>
            要求修改
          </button>
          <button type="button" ref={submitBtnRef} className={`btn primary${ready ? ' ready' : ''}`} disabled={busy} onClick={() => startSubmit('approve')}>
            同意并提交
          </button>
        </div>
      </>
    );
  } else {
    const summary = isReport ? `批注 ${annotations.length} 条` : `已答 ${answeredAll}/${decisionTotal} 题 · 批注 ${annotations.length} 条`;
    let chip: ReactNode;
    let text: string;
    let actions: ReactNode = null;
    if (submitted && verdict) {
      chip = <StatusChip status={collected ? 'collected' : 'reviewed'} type={pageType} spin={!collected && isCurrent && !conflict} />;
      // 方案：「结论：同意 · 已答 x/y 题 · 批注 N 条」。汇报：没取走时左边的状态已经写了「已阅」，只写「批注 N 条」；取走后状态是「已被取走」，补上「已阅」
      const result = isReport ? (collected ? `${ACKNOWLEDGED_LABEL} · ${summary}` : summary) : `结论：${VERDICT_LABEL[verdict]} · ${summary}`;
      text = collected ? `${review.collectedByKeyName ?? 'Agent'} ${formatRelative(review.collectedAt)}取走 · ${result}` : result;
      const nextLink = nextPage ? (
        <Link
          className="btn sm primary"
          to={pageHref(nextPage.id)}
          state={FROM_QUEUE}
          aria-label={`${isReport ? '下一份待处理' : '下一份待批阅'}：${nextPage.title || '（无标题）'}`}
          title={nextPage.title || undefined}
        >
          下一份
          <IconCaretRight />
        </Link>
      ) : null;
      if (!isCurrent || conflict) actions = null;
      else if (collected)
        actions = (
          <>
            <span className="ro-tag">只读</span>
            {nextLink}
          </>
        );
      else
        actions = (
          <>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void reopen()}>
              {isReport ? '撤回已阅' : reopenLabel}
            </button>
            <button type="button" className={`btn sm${nextLink ? '' : ' primary'}`} onClick={() => void copyPrompt()}>
              <span className="lbl-long">复制给 Agent 的提示</span>
              <span className="lbl-short">复制提示</span>
            </button>
            {nextLink}
          </>
        );
    } else if (conflict) {
      chip = (
        <MarkLabel kind="conflict" tone="conflict">
          有新版本
        </MarkLabel>
      );
      text = conflict.latest ? `Agent 刚发布了第 ${conflict.latest} 版，这一版不能再提交` : 'Agent 刚发布了新版本，这一版不能再提交';
    } else if (held) {
      chip = <MarkLabel kind="idle">已在别处提交</MarkLabel>;
      text = '这里没保存的内容还在，复制下来后再刷新';
      actions = (
        <button type="button" className="btn sm primary" onClick={onReload}>
          换成提交后的样子
        </button>
      );
    } else if (archived) {
      chip = <MarkLabel kind="idle">已归档</MarkLabel>;
      text = isReport ? '页面已归档，恢复后才能点「已阅」' : '页面已归档，恢复后才能批阅';
      actions = (
        <button type="button" className="btn sm primary" disabled={busy} onClick={() => void restore()}>
          恢复
        </button>
      );
    } else {
      chip = <MarkLabel kind="idle">只读</MarkLabel>;
      text = isReport ? `第 ${version} 版是旧版本，没有点过「已阅」` : `第 ${version} 版是旧版本，没有提交过批阅`;
    }
    if (!isCurrent || conflict) {
      actions = (
        <button type="button" className="btn sm primary" onClick={conflict ? goLatestCarrying : () => onGoVersion(null)}>
          {conflict?.latest ? `去第 ${conflict.latest} 版` : '查看最新版'}
        </button>
      );
    }
    bar = (
      <div className="done-bar">
        {chip}
        <span className="grow">{text}</span>
        {annoBtn}
        {actions ? <span className={`done-acts${nextPage ? ' has-next' : ''}`}>{actions}</span> : null}
      </div>
    );
  }

  // 概要卡里「这是什么事」下面的两个结论：不用作答，点一下就交出去（和提交栏「更多结论」里的是同一个动作）
  const quickActions = editable ? (
    <div className="ov-quick" role="group" aria-label="不用逐题作答的结论">
      {QUICK_VERDICTS.map((v) => (
        <button key={v} type="button" className="btn sm quick-btn" disabled={busy} aria-describedby={quickHintId} onClick={() => startSubmit(v)}>
          <StatusMark kind={VERDICT_MARK[v]} />
          {oneTap === v ? (advancing ? '正在找下一份…' : '正在提交…') : VERDICT_LABEL[v]}
        </button>
      ))}
      <span className="ov-quick-hint" id={quickHintId}>
        点一下就交给 Agent，不用作答；取走之前可以撤回
      </span>
    </div>
  ) : null;

  // 确认框里的「细节」一行：几项细项没展开、按推荐办（没有这样的细项时不显示）
  const minorRecap = confirm ? minorRecapText(decisions, answers, handover, confirm, attention) : null;

  const floating = (
    <div className="review-page">
      {sel && sel.via === 'mouse' && !pop ? (
        <button type="button" className="sel-btn" style={{ left: sel.x, top: sel.y }} onMouseDown={(e) => e.preventDefault()} onClick={openPopFromSelection}>
          <IconPencil />
          批注
        </button>
      ) : null}
      {pop ? <AnnotationPopover state={pop} onSave={createAnnotation} onCancel={closePop} /> : null}
    </div>
  );

  return (
    <div className={`review-page${editable ? '' : ' locked'}${sheetOpen ? ' sheet-on' : ''}`}>
      <div className="review-wrap">
        <div className="review-main">
          <header className="r-header">
            <div className="r-top">
              <PageCrumbs space={space} breadcrumbs={breadcrumbs} />
              <QueueNav queue={queueState.queue} />
            </div>
            <div className="r-head">
              <h1 ref={h1Ref} tabIndex={-1} aria-describedby={advancedFrom ? advancedMsgId : undefined}>
                {title}
              </h1>
              <div className="r-status">
                <TypeTag type={pageType} />
                {isCurrent ? <StatusChip status={pageStatus} type={pageType} /> : <MarkLabel kind="idle">旧版本 · 只读</MarkLabel>}
              </div>
            </div>
            <div className="r-meta">
              <select
                className="ver"
                aria-label="切换版本"
                value={version}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  // 发现了新版本：选最新版和「去第 N 版」一样（带上这一版没提交的答案）；载入时的 currentVersion 已经不是最新了
                  if (conflict) {
                    if (v === conflict.latest) goLatestCarrying();
                    else onGoVersion(v);
                    return;
                  }
                  onGoVersion(v === data.page.currentVersion ? null : v);
                }}
              >
                {versionOptions(data.page.versions, data.page.currentVersion, conflict).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <span className="meta-item">
                <span className="faint">来源</span> {data.version.keyName ?? '未知来源'} 提交
              </span>
              <span className="dot" aria-hidden="true" />
              <span className="meta-item" title={formatDateTime(data.version.createdAt)}>
                {formatRelative(data.version.createdAt)}
              </span>
              {data.page.slug ? (
                <>
                  <span className="dot" aria-hidden="true" />
                  <span className="meta-item mono slug">{data.page.slug}</span>
                </>
              ) : null}
            </div>
          </header>

          {advancedFrom ? <AdvanceNotice from={advancedFrom} msgId={advancedMsgId} onDismiss={() => onAdvancedDismiss?.()} /> : null}

          <div className="r-banners">
            {held && !conflict ? (
              <div className="banner revise" role="alert">
                <span className="ico" aria-hidden="true">
                  !
                </span>
                <div className="grow">
                  <b>{isReport ? '这份汇报已经在别处点了「已阅」。' : '这份批阅已经在别处提交。'}</b>
                  <div className="sub">这里还有没保存的内容，页面先不刷新：需要的话先复制下来，再换成提交后的样子。</div>
                </div>
                <div className="acts">
                  <button type="button" className="btn sm primary" onClick={onReload}>
                    换成提交后的样子
                  </button>
                </div>
              </div>
            ) : null}
            {conflict ? (
              <div className="banner revise" role="alert">
                <span className="ico" aria-hidden="true">
                  !
                </span>
                <div className="grow">
                  <b>Agent 刚发布了{conflict.latest ? `第 ${conflict.latest} 版` : '新版本'}。</b>
                  {submitted ? (
                    <div className="sub">{isReport ? '这一版你已经点过「已阅」，去新版本看看改了什么。' : '这一版你已经提交过，去新版本看看改了什么。'}</div>
                  ) : (
                    <>
                      {isReport ? '这一版不能再点「已阅」了。' : '这一版已不能再批阅。'}
                      <div className="sub">{conflictNote(conflict, annotations.length > 0)}</div>
                    </>
                  )}
                </div>
                <div className="acts">
                  <button type="button" className="btn sm primary" onClick={goLatestCarrying}>
                    {conflict.latest ? `去第 ${conflict.latest} 版` : '查看最新版'}
                  </button>
                </div>
              </div>
            ) : null}

            {!isCurrent ? (
              <div className="banner neutral">
                <span className="ico ver-ico" aria-hidden="true">
                  v{version}
                </span>
                <div className="grow">
                  你在看第 {version} 版，这是旧版本，只读。最新是第 {data.page.currentVersion} 版。
                </div>
                <div className="acts">
                  <button type="button" className="btn sm" onClick={() => onGoVersion(null)}>
                    查看最新版
                  </button>
                </div>
              </div>
            ) : null}

            {archived ? (
              <div className="banner neutral">
                <span className="ico" aria-hidden="true">
                  <StatusMark kind="idle" />
                </span>
                <div className="grow">
                  这个页面已归档。
                  {submitted ? null : (
                    <div className="sub">
                      {isReport
                        ? '归档后不能点「已阅」，Agent 也不会再等结果。要接着看，先恢复；写过的批注和总评都还在。'
                        : '归档后不能提交批阅，Agent 也不会再等结果。要接着批，先恢复；填过的内容都还在。'}
                    </div>
                  )}
                </div>
                {submitted ? null : (
                  <div className="acts">
                    <button type="button" className="btn sm" disabled={busy} onClick={() => void restore()}>
                      恢复
                    </button>
                  </div>
                )}
              </div>
            ) : null}

            {stateBanner}

            {(submitted || handedStay) && isCurrent && !conflict && !advancing && queueState.fresh && queueState.queue ? (
              <NextUp queue={queueState.queue} others={queueState.others} space={space} actionRef={nextActionRef} report={isReport} />
            ) : null}

            {isCurrent && !submitted && !conflict && progress.done > 0 ? (
              <div className="banner info handover-banner">
                <span className="ico" aria-hidden="true">
                  <StatusMark kind="done" />
                </span>
                <div className="grow">
                  已交 <b>{progress.done}/{progress.total}</b> 题给 Agent，还剩 <b>{progress.left}</b> 题。
                  <div className="sub">
                    {handover && handover.batches === 0
                      ? '这几题在之前的版本交给了 Agent，题目没变，不用再答。'
                      : handover && handover.uncollected > 0
                        ? 'Agent 还没取走，取走之前可以撤回，撤回后这几题回到可以改。'
                        : 'Agent 已经取走了交出去的题。'}
                    剩下的题可以以后再交，也可以给整页结论；整页结论只管还没交的题。
                  </div>
                </div>
                {handover && handover.uncollected > 0 && editable ? (
                  <div className="acts">
                    <button type="button" className="btn sm" disabled={busy} onClick={() => void reopen()}>
                      撤回
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {editable && init.source === 'older-local' && !isReport ? (
              <div className="banner warn older-draft">
                <span className="ico" aria-hidden="true">
                  <IconPencil />
                </span>
                <div className="grow">
                  你在第 {init.fromVersion} 版填的内容还没同步到服务器，Agent 就发了第 {version} 版。
                  <div className="sub">这份草稿存在这台设备上，已按题目带到这一版（标「沿用第 {init.fromVersion} 版」），检查一遍再提交。</div>
                </div>
              </div>
            ) : null}
            {editable && init.source === 'older-local' && isReport && init.comment.trim() ? (
              // 汇报没有题，带过来的只有总评
              <div className="banner warn older-draft">
                <span className="ico" aria-hidden="true">
                  <IconPencil />
                </span>
                <div className="grow">
                  你在第 {init.fromVersion} 版写的总评还没同步到服务器，Agent 就发了第 {version} 版。
                  <div className="sub">这份草稿存在这台设备上，已带到这一版的总评里，看一遍再点「已阅」。</div>
                </div>
              </div>
            ) : null}

            {carriedAnnos.count > 0 ? (
              <div className="banner info carried-banner">
                <span className="ico" aria-hidden="true">
                  <IconPencil />
                </span>
                <div className="grow">
                  你在{carriedAnnos.from !== null ? `第 ${carriedAnnos.from} 版` : '更早版本上'}写的 <b>{carriedAnnos.count} 条批注</b>还没发给 Agent，已带到这一版，
                  {isReport ? '点「已阅」时一起发出。' : '提交时一起发出。'}
                </div>
                <div className="acts">
                  <button type="button" className="btn sm" onClick={() => showSidebarSection(annoCardRef)}>
                    查看
                  </button>
                </div>
              </div>
            ) : null}

            {editable && openPrev.length > 0 ? (
              <div className="banner info">
                <span className="ico" aria-hidden="true">
                  <IconSparkle />
                </span>
                <div className="grow">
                  这是第 {version} 版。之前的版本里还有 <b>{openPrev.length} 条批注</b>没标为已解决
                  {repliedPrev > 0 ? `，Agent 已回复其中 ${repliedPrev} 条` : ''}，见批注栏。
                </div>
                <div className="acts">
                  <button type="button" className="btn sm" onClick={() => showSidebarSection(prevCardRef)}>
                    查看
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <AgentNotesCard
            items={placedNotes.card}
            inList={placedNotes.inList}
            fresh={freshNotes}
            origin={origin}
            onShowAnnotations={() => showSidebarSection(annotations.some((a) => placedNotes.byAnnotation.has(a.id)) ? annoCardRef : prevCardRef)}
          />

          {itemBar}
          {isReport ? (
            <ReportOverview
              frontMatter={parsed.frontMatter}
              editable={editable}
              origin={origin}
              lead={versionNote}
            />
          ) : (
            <Overview
              frontMatter={parsed.frontMatter}
              decisions={decisions}
              answers={answers}
              carry={carry}
              editable={editable}
              onJump={jumpTo}
              onAllRecommended={onAllRecommended}
              lead={versionNote}
              quickActions={quickActions}
              handover={handover}
              version={version}
              onOpenMinor={openMinor}
              attention={attention}
              notices={notices}
              minorApplies={minorApplies}
              handoverAction={
                // 一页两道题以上就一直摆着（答之前、全答完时按钮不能点）：答第一题时它才冒出来的话，正文会被往下推一截，
                // 没有滚动锚定的 Safari 上正在答的题会跳走
                editable && decisions.length >= 2 ? (
                  <div className="ov-handover">
                    <button
                      type="button"
                      className="btn sm handover-btn"
                      disabled={busy || !canHandOverNow}
                      title={canHandOverNow ? undefined : handPlan.ready.length > 0 && handPlan.left === 0 ? '都答完了：直接给整页结论' : '先答几题再交'}
                      onClick={startHandOver}
                    >
                      <StatusMark kind="done" />
                      {canHandOverNow ? handLabel : '先交已答的题'}
                    </button>
                    <span className="ov-quick-hint">{HANDOVER_HINT}</span>
                  </div>
                ) : null
              }
            />
          )}

          <article
            className="doc"
            ref={docRef}
            onClick={onDocClick}
            onFocus={(e) => {
              // 用 Tab 或点选进到某道题里：「下一题」「上一题」从这道题算起
              const id = (e.target as Element).closest('.dec')?.id;
              if (id?.startsWith('dec-')) lastDecRef.current = id.slice(4);
              if (isTypingTarget(e.target)) setTypingInDoc(true);
            }}
            onBlur={(e) => {
              const next = e.relatedTarget;
              if (!(next instanceof Node && docRef.current?.contains(next) && isTypingTarget(next))) setTypingInDoc(false);
            }}
          >
            <div className="doc-body">
              <BriefingDocument
                blocks={blocks}
                renderDecision={renderDecision}
                onBlockAnnotate={annotatable ? onBlockAnnotate : undefined}
                annotatedBlocks={annotatedBlocks}
                flashBlock={flashBlock}
                pickedBlock={picked}
                origin={origin}
                sectionMarks={marks}
              />
            </div>
          </article>

          <div className={`dock${actKind ? ' has-act' : ''}${pop?.sheet ? ' writing' : ''}${touch && editable && typingInDoc ? ' away' : ''}`}>
            {actKind ? (
              // 触屏上选好文字或点选段落后，在拇指够得到的屏幕下方给出入口，提交栏先让开（见 touch.ts）
              <button
                type="button"
                className="touch-act"
                onMouseDown={(e) => e.preventDefault()}
                onClick={actKind === 'text' ? openPopFromSelection : openPickedBlock}
              >
                <IconPencil />
                {TOUCH_ACTION_LABEL[actKind]}
              </button>
            ) : null}
            <div
              ref={barRef}
              className={`submit-bar${editable ? '' : ' ro'}${syncNote && syncNote.kind !== 'unsynced' ? ' has-note' : ''}${editable && commentOpen ? ' comment-open' : ''}`}
              role="region"
              aria-label={isReport ? (editable ? '标为已阅' : '汇报状态') : editable ? '提交批阅' : '批阅状态'}
            >
              {bar}
            </div>
          </div>
        </div>

        <aside className="r-side" aria-label="目录与批注">
          <div className="sheet-head">
            <span className="sheet-grip" aria-hidden="true" />
            <span className="sheet-title">批注与目录</span>
            <button type="button" ref={sheetCloseRef} className="btn sm sheet-close" onClick={closeSheet}>
              收起
            </button>
          </div>
          {parsed.toc.length > 0 ? (
            <section className="side-sec outline-sec">
              <h4 className="side-h">本页</h4>
              <nav className="toc" aria-label="本页目录">
                {parsed.toc.map((t) => {
                  const mark = marks.get(t.blockId);
                  return (
                    <a
                      key={t.blockId}
                      href={`#${headingAnchorId(t.blockId)}`}
                      className={mark ? 'has-mark' : undefined}
                      onClick={(e) => {
                        e.preventDefault();
                        goHeading(t.blockId);
                      }}
                    >
                      {mark ? (
                        <>
                          <span className="toc-t">{t.text}</span>
                          <span className={`toc-mark ${mark}`}>{SECTION_MARK_LABEL[mark]}</span>
                        </>
                      ) : (
                        t.text
                      )}
                    </a>
                  );
                })}
              </nav>
            </section>
          ) : null}
          <section className="side-sec" ref={annoCardRef}>
            <h4 className="side-h">
              批注 <span className="n">{annotations.length}</span>
            </h4>
            {annotations.length === 0 ? (
              <div className="side-empty">
                {!editable
                  ? '这一版没有批注。'
                  : touch
                    ? `长按选中正文里的文字，或点一下某一段，再点屏幕下方出现的按钮写批注。${isReport ? '批注会和「已阅」一起交给 Agent。' : '批注会和你的选择一起提交。'}`
                    : `选中正文里的文字，点「批注」写下意见；也可以给整段加批注。${isReport ? '批注会和「已阅」一起交给 Agent。' : '批注会和你的选择一起提交。'}`}
              </div>
            ) : (
              <div className="anno-list">
                {annotations.map((a) => (
                  <AnnotationItem
                    key={a.id}
                    annotation={a}
                    quote={quoteOf(a)}
                    view={annoView}
                    editable={annotatable}
                    keepEditing={keepEditors}
                    onJump={jumpToAnnotation}
                    onUpdate={updateAnnotation}
                    onDelete={(x) => void deleteAnnotation(x)}
                    replies={repliesOf(a)}
                    replyView={replyView}
                  />
                ))}
              </div>
            )}
          </section>
          {sentPrev.length > 0 ? (
            <section className="side-sec" ref={prevCardRef}>
              <h4 className="side-h">
                上一版的批注 · 已发给 Agent <span className="n">{openPrev.length}</span>
              </h4>
              <div className="anno-list">
                {sentPrev.map((a) => (
                  <PreviousAnnotationItem
                    key={a.id}
                    annotation={a}
                    canResolve={isCurrent}
                    busy={resolving === a.id}
                    onToggle={(x) => void toggleResolved(x)}
                    replies={repliesOf(a)}
                    replyView={replyView}
                  />
                ))}
              </div>
            </section>
          ) : null}
          {unsentPrev.length > 0 ? (
            <section className="side-sec">
              <h4 className="side-h">
                上一版没发出的批注 <span className="n">{unsentPrev.length}</span>
              </h4>
              <p className="side-note">这些批注写在更早的版本上，没有随批阅提交过。Agent 发布下一版时会带过去，提交下一版时一起发给 Agent。</p>
              <div className="anno-list">
                {unsentPrev.map((a) => (
                  <PreviousAnnotationItem key={a.id} annotation={a} canResolve={false} replies={repliesOf(a)} replyView={replyView} />
                ))}
              </div>
            </section>
          ) : null}
        </aside>
      </div>

      {sheetOpen ? <div className="sheet-mask" onClick={closeSheet} /> : null}

      {typeof document !== 'undefined' ? createPortal(floating, document.body) : null}

      {confirm ? (
        <Modal
          title={`确认提交：${VERDICT_LABEL[confirm]}`}
          width={560}
          onClose={() => !busy && setConfirm(null)}
          footer={
            <>
              <CancelButton label="再看看" aria-label="再看看" aria-keyshortcuts="Escape" disabled={busy} onClick={() => setConfirm(null)} />
              <button type="button" className="btn primary" disabled={busy} onClick={() => void doSubmit(confirm)}>
                {advancing ? '已提交，正在找下一份…' : busy ? '提交中…' : '确认提交'}
              </button>
            </>
          }
        >
          <p className="dialog-text">
            {progress.done > 0
              ? `已交给 Agent 的 ${progress.done} 题不受影响，这个结论只管还没交的 ${progress.left} 题。`
              : null}
            提交后 Agent 就能取走结果。Agent 取走之前，你还可以修改。
          </p>
          <dl className="recap">
            <div className="rc-row">
              <dt>结论</dt>
              <dd>
                <VerdictChip verdict={confirm} />
              </dd>
            </div>
            {decisions.map((d) => {
              if (handedOf(handover, d.id)) return null;
              // 没作答、也没写备注的细项不逐个列，下面合成一行「细节」；要看一眼的照样逐项列出，写明将按哪一项办、为什么要看
              const pending = isMinor(d) && !canHandOver(d, answers[d.id]);
              if (pending && !attention.has(d.id)) return null;
              return (
                <RecapDecision
                  key={d.id}
                  decision={d}
                  index={numbers.get(d.id) ?? null}
                  answer={answers[d.id]}
                  carry={carry[d.id] ?? null}
                  pending={pending ? { text: pendingMinorText(d, confirm), why: attentionText(d, carry, notices) } : undefined}
                />
              );
            })}
            {minorRecap ? (
              <div className="rc-row rc-minor">
                <dt>细节</dt>
                <dd>{minorRecap}</dd>
              </div>
            ) : null}
            {progress.done > 0 ? (
              <div className="rc-row">
                <dt>已交给 Agent</dt>
                <dd>{progress.done} 题，不受这个结论影响</dd>
              </div>
            ) : null}
            <div className="rc-row">
              <dt>批注</dt>
              <dd>{annotationCountText(annotations)}</dd>
            </div>
            {comment.trim() ? (
              <div className="rc-row">
                <dt>总评</dt>
                <dd>{comment.trim()}</dd>
              </div>
            ) : null}
          </dl>
        </Modal>
      ) : null}

      {handConfirm ? (
        <Modal
          title={`先交这 ${handConfirm.length} 题给 Agent？`}
          width={560}
          onClose={() => !busy && setHandConfirm(null)}
          footer={
            <>
              <CancelButton label="再看看" aria-label="再看看" aria-keyshortcuts="Escape" disabled={busy} onClick={() => setHandConfirm(null)} />
              <button type="button" className="btn primary" disabled={busy} onClick={() => void doHandOver(handConfirm)}>
                {advancing ? '已交，正在找下一份…' : busy ? '提交中…' : '交给 Agent'}
              </button>
            </>
          }
        >
          <p className="dialog-text">
            其余 {progress.left - handConfirm.filter((id) => !isMinor(decisions.find((d) => d.id === id) ?? {})).length} 题留着以后再批。交出去的题 Agent 取走之前可以撤回。
            {comment.trim() || annotations.length > 0 ? '总评和批注不随这次交出，整页提交时再交。' : null}
          </p>
          <dl className="recap">
            {decisions.map((d) =>
              handConfirm.includes(d.id) ? <RecapDecision key={d.id} decision={d} index={numbers.get(d.id) ?? null} answer={answers[d.id]} carry={null} handing /> : null,
            )}
          </dl>
        </Modal>
      ) : null}

      {promptFallback ? (
        <Modal
          title="复制给 Agent 的提示"
          onClose={() => setPromptFallback(null)}
          footer={
            <button type="button" className="btn primary" onClick={() => setPromptFallback(null)}>
              关闭
            </button>
          }
        >
          <p className="dialog-text">浏览器没有允许自动复制，请手动选中下面的文字复制。</p>
          <textarea className="input prompt-box" readOnly value={promptFallback} rows={5} onFocus={(e) => e.currentTarget.select()} />
        </Modal>
      ) : null}
    </div>
  );
}
