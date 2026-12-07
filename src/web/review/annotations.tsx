import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AnnotationKind } from '../../shared/briefing/types';
import { ANNOTATION_BODY_MAX, ANNOTATION_KIND_LABEL } from '../../shared/review';
import type { AnnotationDTO, AnnotationResponse, OkResponse, ResolveAnnotationRequest, UpdateAnnotationRequest } from '../../shared/web-api';
import { api } from '../api';
import { IconSparkle } from '../components/icons';
import { formatDateTime, formatRelative } from '../ui/format';
import { StatusMark } from '../ui/StatusChip';
import { useInputModality } from '../ui/viewport';
import { annotationReplies, type ReplyEntry } from './agent-notes';
import { NoteLinks, NoteText } from './note-text';

/** 批注类型标签（base 的 .chip 变体）：评论=中性，要修改=橙（和「要求修改」同色），提问=描边。 */
export const KIND_CLASS: Record<AnnotationKind, string> = { comment: 'chip kind', change_request: 'chip revise kind', question: 'chip outline kind' };
const KINDS: AnnotationKind[] = ['comment', 'change_request', 'question'];
/** 保存快捷键的修饰键：苹果设备显示 ⌘，其他显示 Ctrl。 */
const MOD_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';

function KindSeg({ value, onChange }: { value: AnnotationKind; onChange: (k: AnnotationKind) => void }) {
  return (
    <div className="seg block kind-seg" role="radiogroup" aria-label="批注类型">
      {KINDS.map((k) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} className={value === k ? 'on' : undefined} onClick={() => onChange(k)}>
          {ANNOTATION_KIND_LABEL[k]}
        </button>
      ))}
    </div>
  );
}

/**
 * 批注编辑区：类型 + 内容 + 取消 / 保存。Ctrl/⌘+Enter 保存，Esc 取消。
 * focusNow：挂载时立刻把焦点放进输入框（底部面板）。iOS 只在用户点按的同一轮事件里聚焦才弹出键盘，晚一拍就不弹。
 */
function AnnotationEditor({
  initialKind,
  initialBody,
  saveLabel,
  focusNow = false,
  onSave,
  onCancel,
}: {
  initialKind: AnnotationKind;
  initialBody: string;
  saveLabel: string;
  focusNow?: boolean;
  onSave: (kind: AnnotationKind, body: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState(initialKind);
  const [body, setBody] = useState(initialBody);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusNow) return;
    const t = window.setTimeout(() => ref.current?.focus(), 30);
    return () => window.clearTimeout(t);
  }, [focusNow]);
  const save = async () => {
    const text = body.trim();
    if (!text) {
      ref.current?.focus();
      return;
    }
    setSaving(true);
    const ok = await onSave(kind, text);
    if (!ok) setSaving(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onCancel();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void save();
    }
  };
  return (
    <div className="anno-editor" onKeyDown={onKey}>
      <KindSeg value={kind} onChange={setKind} />
      <textarea
        ref={ref}
        className="input"
        aria-label="批注内容"
        placeholder="写下你的意见"
        value={body}
        maxLength={ANNOTATION_BODY_MAX}
        autoFocus={focusNow}
        onChange={(e) => setBody(e.target.value)}
      />
      <div className="edit-acts">
        <span className="edit-hint" aria-hidden="true">
          <kbd>{MOD_KEY}</kbd>
          <kbd>↵</kbd> 保存
        </span>
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="btn sm primary" disabled={saving || !body.trim()} onClick={() => void save()}>
          {saving ? '保存中…' : saveLabel}
        </button>
      </div>
    </div>
  );
}

export interface PopoverState {
  x: number;
  y: number;
  /** 气泡顶部显示的引文。 */
  preview: string;
  /** 从屏幕底部出现的面板（触屏），x、y 不用；否则是按文档坐标定位在选区旁的气泡（鼠标）。 */
  sheet?: boolean;
}

/**
 * 新建批注：鼠标是选区旁、按文档坐标绝对定位的气泡；触屏是贴在屏幕底部的面板，软键盘弹出时停在键盘上方
 * （review.css 里 bottom: var(--kb-inset)），输入框在拇指够得到的地方，也不和系统的选择菜单抢位置。
 */
export function AnnotationPopover({
  state,
  onSave,
  onCancel,
}: {
  state: PopoverState;
  onSave: (kind: AnnotationKind, body: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  if (state.sheet) {
    return (
      <div className="pop as-sheet" role="dialog" aria-label="写批注">
        <span className="sheet-grip" aria-hidden="true" />
        <div className="qt">{state.preview}</div>
        <AnnotationEditor initialKind="comment" initialBody="" saveLabel="保存批注" focusNow onSave={onSave} onCancel={onCancel} />
      </div>
    );
  }
  return (
    <div className="pop" style={{ left: state.x, top: state.y }} role="dialog" aria-label="写批注">
      <div className="qt">{state.preview}</div>
      <AnnotationEditor initialKind="comment" initialBody="" saveLabel="保存批注" onSave={onSave} onCancel={onCancel} />
    </div>
  );
}

/* ---------------- 改、删、标为已解决的请求 ---------------- */

const annotationUrl = (id: string) => `/api/web/annotations/${encodeURIComponent(id)}`;

/**
 * 改、删、标为已解决一条批注。都带上页面所在的版本 pageVersion（正在看的那一版）：Agent 已经发了新版本、页面还停在旧版本时，
 * 服务端回 version_conflict，和新建批注一样走「有新版本」，不管这条批注写在哪一版、是不是带过来的。
 * 删除没有请求体，版本放在查询参数里。
 */
export const annotationApi = {
  update(id: string, pageVersion: number, kind: AnnotationKind, body: string): Promise<AnnotationResponse> {
    const req: UpdateAnnotationRequest = { kind, body, pageVersion };
    return api<AnnotationResponse>('PATCH', annotationUrl(id), req);
  },
  remove(id: string, pageVersion: number): Promise<OkResponse> {
    return api<OkResponse>('DELETE', `${annotationUrl(id)}?pageVersion=${pageVersion}`);
  },
  resolve(id: string, pageVersion: number, resolved: boolean): Promise<AnnotationResponse> {
    const req: ResolveAnnotationRequest = { resolved, pageVersion };
    return api<AnnotationResponse>('POST', `${annotationUrl(id)}/resolve`, req);
  },
};

/* ---------------- 从更早版本带过来的批注：分组和文案 ---------------- */

/** 从更早版本带过来的批注：写的那一版没有随批阅提交，跟着所属版本（version）一起提交。 */
function isCarried(a: AnnotationDTO): boolean {
  return a.fromVersion < a.version;
}

/** 挂在整页（原文、同内容的段落、同名章节都没找到）。 */
export function isPageAnchor(a: AnnotationDTO): boolean {
  return a.anchor.block === '';
}

/**
 * 正在看的那一版和它的批阅状态。submitted 用页面上的批阅状态（提交、撤回提交后马上跟着变），
 * 不用批注上的 submitted：那是载入详情时的值。
 */
export interface AnnotationView {
  version: number;
  submitted: boolean;
  /** 当前版本（还能批阅的那一版）。 */
  current: boolean;
}

/**
 * 「批注」区每条批注底部的状态：
 * - 这一版写的：「v2 · 未提交」「v2 · 已随批阅提交」；旧版本上没提交的写「没有随批阅提交」。
 * - 从更早版本带过来的：「来自第 1 版 · 还没发给 Agent」，提交后「来自第 1 版 · 已随批阅提交」。
 * - 旧版本上写的、后来带到更新版本的（version 大于正在看的版本）：「随第 3 版提交」或「没有随这一版提交，已带到第 3 版」。
 */
export function annotationStatusText(a: AnnotationDTO, view: AnnotationView): string {
  if (a.version > view.version) {
    return `v${a.fromVersion} · ${a.submitted ? `随第 ${a.version} 版提交` : `没有随这一版提交，已带到第 ${a.version} 版`}`;
  }
  if (isCarried(a)) return `来自第 ${a.fromVersion} 版 · ${view.submitted ? '已随批阅提交' : '还没发给 Agent'}`;
  return `v${a.version} · ${view.submitted ? '已随批阅提交' : view.current ? '未提交' : '没有随批阅提交'}`;
}

/** 带过来的批注在这一版里没找到原文时，说明挂在了哪里；按原文或同内容的段落找到的不用说明。 */
export function placementNote(a: AnnotationDTO, view: AnnotationView): string | null {
  if (!isCarried(a) || a.version !== view.version) return null;
  if (a.placement === 'section') return `原文在这一版里没找到，挂在「${a.anchor.section ?? '同名章节'}」`;
  if (a.placement === 'page' || isPageAnchor(a)) return '原文在这一版里没找到，挂在整页';
  return null;
}

/** 「上一版的批注」分两组：已经随批阅发给 Agent 的（sent），和没随批阅提交过、Agent 发布下一版时才会带过去的（unsent）。 */
export function splitPrevious(list: AnnotationDTO[]): { sent: AnnotationDTO[]; unsent: AnnotationDTO[] } {
  const sent: AnnotationDTO[] = [];
  const unsent: AnnotationDTO[] = [];
  for (const a of list) (a.submitted ? sent : unsent).push(a);
  return { sent, unsent };
}

/** 带到这一版、还没发给 Agent 的批注：条数，以及都来自同一版时是第几版（来自多个版本时为 null）。 */
export function carriedSummary(list: AnnotationDTO[]): { count: number; from: number | null } {
  const carried = list.filter(isCarried);
  const versions = new Set(carried.map((a) => a.fromVersion));
  return { count: carried.length, from: versions.size === 1 ? carried[0]!.fromVersion : null };
}

/** 提交确认框里「批注」那一行：「3 条」，有带过来的时「3 条（其中 1 条来自更早的版本）」。 */
export function annotationCountText(list: AnnotationDTO[]): string {
  const carried = list.filter(isCarried).length;
  return carried > 0 ? `${list.length} 条（其中 ${carried} 条来自更早的版本）` : `${list.length} 条`;
}

/** 批注下面显示 Agent 回复要用到的：哪些回复这次打开时是新的、当前页面的来源（站内链接在应用里打开）。 */
export interface ReplyView {
  fresh: ReadonlySet<string>;
  origin: string | null;
}

/**
 * 批注下面 Agent 的回复，按时间先后（见 annotationReplies）：发新版本时 front matter 写的照旧显示成「Agent 回复（vN）」+ 原文；
 * 不发版本写的回复（notes）同样的样子，另外标时间、「新」，文字里的地址显示成链接，带上附的链接。
 */
function AgentReplies({ replies, view }: { replies: readonly ReplyEntry[]; view?: ReplyView }) {
  return (
    <>
      {replies.map((r) => {
        const fresh = !!r.note && (!r.note.seen || !!view?.fresh.has(r.note.id));
        return (
          <div key={r.key} className={`reply${fresh ? ' is-new' : ''}`}>
            <b>
              <IconSparkle />
              Agent 回复{r.version ? `（v${r.version}）` : ''}
              {r.note ? (
                <span className="reply-when" title={formatDateTime(r.note.createdAt)}>
                  {formatRelative(r.note.createdAt)}
                </span>
              ) : null}
              {fresh ? <span className="chip an-new">新</span> : null}
            </b>
            <div className="reply-text">{r.note ? <NoteText text={r.text} origin={view?.origin ?? null} /> : r.text}</div>
            {r.note ? <NoteLinks links={r.note.links} origin={view?.origin ?? null} /> : null}
          </div>
        );
      })}
    </>
  );
}

/** 侧栏里有没有正在改的批注（AnnotationItem 的编辑框，class 是 anno-item editing）。 */
export function sideEditorOpen(): boolean {
  return !!document.querySelector('.r-side .anno-item.editing');
}

/**
 * 本版批注（侧栏），也包括从更早版本带过来的。点击跳回原文；未提交时可编辑、删除。下面跟着 Agent 的回复（replies）。
 * keepEditing：页面变成只读时（发现了新版本、在别处归档），正在改的这一条不收起，改了一半的文字留着。
 */
export function AnnotationItem({
  annotation: a,
  quote,
  view,
  editable,
  keepEditing = false,
  onJump,
  onUpdate,
  onDelete,
  replies = [],
  replyView,
}: {
  annotation: AnnotationDTO;
  quote: string;
  view: AnnotationView;
  editable: boolean;
  keepEditing?: boolean;
  onJump: (a: AnnotationDTO) => void;
  onUpdate: (a: AnnotationDTO, kind: AnnotationKind, body: string) => Promise<boolean>;
  onDelete: (a: AnnotationDTO) => void;
  replies?: readonly ReplyEntry[];
  replyView?: ReplyView;
}) {
  const [editing, setEditing] = useState(false);
  // 触屏上点「编辑」后立刻聚焦，iOS 才会弹出键盘
  const touch = useInputModality() === 'touch';
  const note = placementNote(a, view);
  // 带过来、还没发给 Agent：琥珀点，和「需要你处理」同一个记号
  const waiting = isCarried(a) && a.version === view.version && !view.submitted;
  if (editing && (editable || keepEditing)) {
    return (
      <div className="anno-item editing">
        <div className="qt">{quote}</div>
        <AnnotationEditor
          initialKind={a.kind}
          initialBody={a.body}
          saveLabel="保存"
          focusNow={touch}
          onSave={async (kind, body) => {
            const ok = await onUpdate(a, kind, body);
            if (ok) setEditing(false);
            return ok;
          }}
          onCancel={() => setEditing(false)}
        />
      </div>
    );
  }
  return (
    <div
      className="anno-item"
      role="button"
      tabIndex={0}
      onClick={() => onJump(a)}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault();
          onJump(a);
        }
      }}
    >
      <div className="qt">{quote}</div>
      <div className="body">
        <span className={KIND_CLASS[a.kind]}>{ANNOTATION_KIND_LABEL[a.kind]}</span> {a.body}
      </div>
      {note ? <div className="place-note">{note}</div> : null}
      <AgentReplies replies={replies} view={replyView} />
      <div className="row2">
        <span className="row2-meta">
          {waiting ? <StatusMark kind="needs" /> : null}
          {annotationStatusText(a, view)}
        </span>
        {editable ? (
          <span className="acts">
            <button
              type="button"
              className="link-btn quiet"
              onClick={(e) => {
                e.stopPropagation();
                setEditing(true);
              }}
            >
              编辑
            </button>
            <button
              type="button"
              className="link-btn danger"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(a);
              }}
            >
              删除
            </button>
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** 「上一版的批注」底部写在哪一版：已发给 Agent 的带过版本时「写在 v1，随 v2 提交」，其余「v1」。 */
export function previousVersionText(a: AnnotationDTO): string {
  if (!a.submitted) return `v${a.fromVersion}`;
  return isCarried(a) ? `写在 v${a.fromVersion}，随 v${a.version} 提交` : `v${a.version}`;
}

/**
 * 上一版的批注：带 Agent 回复（replies 不传时只有发新版本时写的那条）。已经发给 Agent 的可标为已解决 / 取消（canResolve，这时要传 busy、onToggle）；
 * 没发出的只读，等 Agent 发布下一版时带过去。
 */
export function PreviousAnnotationItem({
  annotation: a,
  canResolve,
  busy = false,
  onToggle,
  replies,
  replyView,
}: {
  annotation: AnnotationDTO;
  canResolve: boolean;
  busy?: boolean;
  onToggle?: (a: AnnotationDTO) => void;
  replies?: readonly ReplyEntry[];
  replyView?: ReplyView;
}) {
  const resolved = a.status === 'resolved';
  const anchor = a.anchor;
  const quote = anchor.type === 'text' ? anchor.quote.exact : isPageAnchor(a) ? '整页' : `整段${anchor.section ? `：${anchor.section}` : ''}`;
  return (
    <div className={`anno-item old${resolved ? ' resolved' : ''}`}>
      <div className="qt">{quote}</div>
      <div className="body">
        <span className={KIND_CLASS[a.kind]}>{ANNOTATION_KIND_LABEL[a.kind]}</span> {a.body}
      </div>
      <AgentReplies replies={replies ?? annotationReplies(a, [], [])} view={replyView} />
      <div className="row2">
        <span className="row2-meta">
          {resolved ? <StatusMark kind="done" /> : null}
          {previousVersionText(a)}
          {anchor.section ? ` · ${anchor.section}` : ''}
          {resolved ? ' · 已解决' : ''}
        </span>
        {canResolve ? (
          <button type="button" className="link-btn quiet" disabled={busy} onClick={() => onToggle?.(a)}>
            {resolved ? '取消已解决' : '标为已解决'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
