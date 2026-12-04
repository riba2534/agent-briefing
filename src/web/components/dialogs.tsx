import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode, type RefObject } from 'react';
import { errorMessage } from '../api';
import { Modal } from '../ui/Modal';
import { moveTargets } from '../pages/lib/folders';
import type { FolderNodeDTO } from '../../shared/web-api';
import { IconCheck, IconFolder, IconTray } from './icons';

/**
 * 给 Modal 用的关闭回调：引用保持不变（Modal 的 effect 依赖 onClose，引用一变就会把焦点抢回弹窗本身），
 * 请求进行中（busy）时忽略 Esc 和点遮罩。
 */
export function useGuardedClose(onClose: () => void, busy = false): () => void {
  const ref = useRef({ onClose, busy });
  useEffect(() => {
    ref.current = { onClose, busy };
  });
  return useCallback(() => {
    if (!ref.current.busy) ref.current.onClose();
  }, []);
}

/** 弹窗打开后把焦点放到指定输入框（要在 Modal 自己聚焦之后执行，所以用父组件的 effect）。 */
export function useInitialFocus(ref: RefObject<HTMLInputElement | HTMLTextAreaElement | null>): void {
  useEffect(() => {
    ref.current?.focus();
  }, [ref]);
}

export type CancelButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className' | 'children'> & {
  /** 可见文字，默认「取消」 */
  label?: string;
};

/** 弹窗的取消按钮（fill 药丸）：这些弹窗按 Esc 也能关，所以带一个 Esc 键帽。其余属性（aria-*、disabled、onClick）透传给 button。 */
export function CancelButton({ label = '取消', ...rest }: CancelButtonProps) {
  return (
    <button type="button" className="btn fill" {...rest}>
      {label}
      <kbd aria-hidden="true">Esc</kbd>
    </button>
  );
}

/** 表单弹窗底部的「取消 + 提交」（次要在左、主按钮在右）；提交按钮用 form 属性关联弹窗里的表单。 */
export function FormFooter({
  formId,
  busy,
  onCancel,
  label,
  busyLabel,
  danger = false,
  disabled = false,
}: {
  formId: string;
  busy: boolean;
  onCancel: () => void;
  label: string;
  busyLabel: string;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <>
      <CancelButton onClick={onCancel} disabled={busy} />
      <button type="submit" form={formId} className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy || disabled}>
        {busy ? busyLabel : label}
      </button>
    </>
  );
}

export interface ConfirmDialogProps {
  title: ReactNode;
  children: ReactNode;
  confirmText: string;
  /** 危险操作用红色按钮 */
  danger?: boolean;
  /** 返回的 Promise 成功后关闭弹窗；失败时在弹窗里显示错误。 */
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/** 二次确认弹窗。请求进行中按钮禁用，关不掉也不会重复提交。 */
export function ConfirmDialog({ title, children, confirmText, danger, onConfirm, onClose }: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useGuardedClose(onClose, busy);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={title}
      onClose={close}
      width={440}
      footer={
        <>
          <CancelButton onClick={close} disabled={busy} />
          <button type="button" className={`btn ${danger ? 'danger' : 'primary'}`} onClick={() => void run()} disabled={busy}>
            {busy ? '处理中…' : confirmText}
          </button>
        </>
      }
    >
      <div className="muted dialog-text">{children}</div>
      {error ? <p className="form-error">{error}</p> : null}
    </Modal>
  );
}

export interface TextInputDialogProps {
  title: ReactNode;
  label: string;
  initial?: string;
  placeholder?: string;
  maxLength?: number;
  submitText: string;
  /** 前端校验：返回错误信息或 null */
  validate?: (value: string) => string | null;
  onSubmit: (value: string) => Promise<void>;
  onClose: () => void;
  children?: ReactNode;
}

/** 只有一个输入框的表单弹窗（新建目录、重命名、新建 key）。回车提交。 */
export function TextInputDialog({
  title,
  label,
  initial = '',
  placeholder,
  maxLength,
  submitText,
  validate,
  onSubmit,
  onClose,
  children,
}: TextInputDialogProps) {
  const formId = useId();
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useGuardedClose(onClose, busy);
  const input = useRef<HTMLInputElement>(null);
  useInitialFocus(input);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const v = value.trim();
    const invalid = validate ? validate(v) : v ? null : `请填写${label}`;
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(v);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={title}
      onClose={close}
      width={440}
      footer={<FormFooter formId={formId} busy={busy} onCancel={close} label={submitText} busyLabel="处理中…" />}
    >
      <form id={formId} onSubmit={(e) => void submit(e)}>
        {children}
        <label className="field">
          <span>{label}</span>
          <input
            className={`input${error ? ' invalid' : ''}`}
            value={value}
            placeholder={placeholder}
            maxLength={maxLength}
            ref={input}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

export interface MoveDialogProps {
  title: ReactNode;
  tree: FolderNodeDTO[];
  /** 现在所在的目录（null 为根目录），这一项不能选 */
  currentId: string | null;
  /** 移动目录时传入它自己的 id：它和它的子孙不能作为目标 */
  excludeId?: string;
  onSubmit: (targetId: string | null) => Promise<void>;
  onClose: () => void;
}

/** 选择目标目录（含根目录）的弹窗，页面和目录的「移动」共用。 */
export function MoveDialog({ title, tree, currentId, excludeId, onSubmit, onClose }: MoveDialogProps) {
  const formId = useId();
  const targets = moveTargets(tree, excludeId);
  const [selected, setSelected] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useGuardedClose(onClose, busy);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || selected === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(selected);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={title}
      onClose={close}
      width={460}
      footer={
        <FormFooter formId={formId} busy={busy} onCancel={close} label="移动到这里" busyLabel="移动中…" disabled={selected === undefined} />
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)}>
        <div className="pick-list" role="radiogroup" aria-label="目标目录">
          {targets.map((t) => {
            const isCurrent = t.id === currentId;
            const isSel = selected === t.id;
            const key = t.id ?? 'root';
            return (
              <label
                key={key}
                className={`pick-opt lvl${Math.min(t.depth, 8)}${isSel ? ' sel' : ''}${isCurrent ? ' current' : ''}`}
                title={t.path}
              >
                <input
                  type="radio"
                  name={`${formId}-target`}
                  checked={isSel}
                  disabled={isCurrent || busy}
                  onChange={() => setSelected(t.id)}
                />
                {t.id === null ? <IconTray className="pick-ico" /> : <IconFolder className="pick-ico" />}
                <span className="pick-name">{t.name}</span>
                {isCurrent ? <span className="pick-note">当前位置</span> : isSel ? <IconCheck className="pick-check" /> : null}
              </label>
            );
          })}
        </div>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}
