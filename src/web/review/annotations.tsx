import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AnnotationKind } from '../../shared/briefing/types';
import type { AnnotationDTO } from '../../shared/web-api';

export const ANNOTATION_BODY_MAX = 4000;

export const KIND_LABEL: Record<AnnotationKind, string> = {
  comment: '评论',
  change_request: '要求修改',
  question: '疑问',
};

const KIND_CLASS: Record<AnnotationKind, string> = { comment: 'kind', change_request: 'kind change', question: 'kind ask' };
const KINDS: AnnotationKind[] = ['comment', 'change_request', 'question'];

function KindSeg({ value, onChange }: { value: AnnotationKind; onChange: (k: AnnotationKind) => void }) {
  return (
    <div className="seg" role="radiogroup" aria-label="批注类型">
      {KINDS.map((k) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} className={value === k ? 'on' : undefined} onClick={() => onChange(k)}>
          {KIND_LABEL[k]}
        </button>
      ))}
    </div>
  );
}

/** 批注编辑区：类型 + 内容 + 取消 / 保存。Ctrl/⌘+Enter 保存，Esc 取消。 */
function AnnotationEditor({
  initialKind,
  initialBody,
  saveLabel,
  onSave,
  onCancel,
}: {
  initialKind: AnnotationKind;
  initialBody: string;
  saveLabel: string;
  onSave: (kind: AnnotationKind, body: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState(initialKind);
  const [body, setBody] = useState(initialBody);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const t = window.setTimeout(() => ref.current?.focus(), 30);
    return () => window.clearTimeout(t);
  }, []);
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
    <div onKeyDown={onKey}>
      <KindSeg value={kind} onChange={setKind} />
      <textarea
        ref={ref}
        className="input"
        aria-label="批注内容"
        placeholder="写下你的意见"
        value={body}
        maxLength={ANNOTATION_BODY_MAX}
        onChange={(e) => setBody(e.target.value)}
      />
      <div className="acts edit-acts">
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
}

/** 新建批注的气泡（选中文字或整段按钮打开），按文档坐标绝对定位。 */
export function AnnotationPopover({
  state,
  onSave,
  onCancel,
}: {
  state: PopoverState;
  onSave: (kind: AnnotationKind, body: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  return (
    <div className="card pop" style={{ left: state.x, top: state.y }} role="dialog" aria-label="写批注">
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
  if (editing && editable) {
    return (
      <div className="anno-item editing">
        <div className="qt">{quote}</div>
        <AnnotationEditor
          initialKind={a.kind}
          initialBody={a.body}
          saveLabel="保存"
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
        if (e.key === 'Enter' && e.target === e.currentTarget) onJump(a);
      }}
    >
      <div className="qt">{quote}</div>
      <div className="body">
        <span className={KIND_CLASS[a.kind]}>{KIND_LABEL[a.kind]}</span> {a.body}
      </div>
      <div className="row2">
        <span>
          v{a.version} · {editable ? '未提交' : '已随批阅提交'}
        </span>
        {editable ? (
          <span className="acts">
            <button
              type="button"
              className="linkish"
              onClick={(e) => {
                e.stopPropagation();
                setEditing(true);
              }}
            >
              编辑
            </button>
            <button
              type="button"
              className="linkish danger"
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
        <span className={KIND_CLASS[a.kind]}>{KIND_LABEL[a.kind]}</span> {a.body}
      </div>
      {a.agentReply ? (
        <div className="reply">
          <b>Agent 回复{a.agentReplyVersion ? `（v${a.agentReplyVersion}）` : ''}：</b>
          {a.agentReply}
        </div>
      ) : null}
      <div className="row2">
        <span>
          v{a.version}
          {anchor.section ? ` · ${anchor.section}` : ''}
          {resolved ? ' · 已解决' : ''}
        </span>
        {canResolve ? (
          <button type="button" className="linkish" disabled={busy} onClick={() => onToggle(a)}>
            {resolved ? '取消已解决' : '标为已解决'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
