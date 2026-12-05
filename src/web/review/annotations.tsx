import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AnnotationKind } from '../../shared/briefing/types';
import { ANNOTATION_BODY_MAX, ANNOTATION_KIND_LABEL } from '../../shared/review';
import type { AnnotationDTO } from '../../shared/web-api';
import { IconSparkle } from '../components/icons';
import { StatusMark } from '../ui/StatusChip';
import { useInputModality } from '../ui/viewport';

/** 批注类型标签（base 的 .chip 变体）：评论=中性，要修改=橙（和「要求修改」同色），提问=描边。 */
const KIND_CLASS: Record<AnnotationKind, string> = { comment: 'chip kind', change_request: 'chip revise kind', question: 'chip outline kind' };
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

/** 本版批注（侧栏）。点击跳回原文；未提交时可编辑、删除。 */
export function AnnotationItem({
  annotation: a,
  quote,
  editable,
  onJump,
  onUpdate,
  onDelete,
}: {
  annotation: AnnotationDTO;
  quote: string;
  editable: boolean;
  onJump: (a: AnnotationDTO) => void;
  onUpdate: (a: AnnotationDTO, kind: AnnotationKind, body: string) => Promise<boolean>;
  onDelete: (a: AnnotationDTO) => void;
}) {
  const [editing, setEditing] = useState(false);
  // 触屏上点「编辑」后立刻聚焦，iOS 才会弹出键盘
  const touch = useInputModality() === 'touch';
  if (editing && editable) {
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
      <div className="row2">
        <span>
          v{a.version} · {editable ? '未提交' : '已随批阅提交'}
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

/** 上一版的批注：带 Agent 回复，可标为已解决 / 取消。 */
export function PreviousAnnotationItem({
  annotation: a,
  canResolve,
  busy,
  onToggle,
}: {
  annotation: AnnotationDTO;
  canResolve: boolean;
  busy: boolean;
  onToggle: (a: AnnotationDTO) => void;
}) {
  const resolved = a.status === 'resolved';
  const anchor = a.anchor;
  const quote = anchor.type === 'text' ? anchor.quote.exact : `整段${anchor.section ? `：${anchor.section}` : ''}`;
  return (
    <div className={`anno-item old${resolved ? ' resolved' : ''}`}>
      <div className="qt">{quote}</div>
      <div className="body">
        <span className={KIND_CLASS[a.kind]}>{ANNOTATION_KIND_LABEL[a.kind]}</span> {a.body}
      </div>
      {a.agentReply ? (
        <div className="reply">
          <b>
            <IconSparkle />
            Agent 回复{a.agentReplyVersion ? `（v${a.agentReplyVersion}）` : ''}
          </b>
          <div className="reply-text">{a.agentReply}</div>
        </div>
      ) : null}
      <div className="row2">
        <span className="row2-meta">
          {resolved ? <StatusMark kind="done" /> : null}
          v{a.version}
          {anchor.section ? ` · ${anchor.section}` : ''}
          {resolved ? ' · 已解决' : ''}
        </span>
        {canResolve ? (
          <button type="button" className="link-btn quiet" disabled={busy} onClick={() => onToggle(a)}>
            {resolved ? '取消已解决' : '标为已解决'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
