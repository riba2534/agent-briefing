import { useId, useState, type RefObject } from 'react';
import { copyWithToast } from '../../ui/clipboard';
import { useToast } from '../../ui/toast';
import { MarkLabel } from '../../ui/StatusChip';
import type { InviteStatusDTO } from '../../../shared/web-api';
import { INVITE_STATUS_TEXT, expiryValue, parseExpiryValue, type InviteTermsErrors, type InviteTermsForm } from '../../pages/lib/admin';
import { INVITE_EXPIRY_CHOICES, INVITE_MAX_USES_LIMIT, INVITE_NOTE_MAX } from '../../../shared/invite-code';
import { IconCopy } from '../icons';

/** 行内的小复制按钮（只有图标，读屏念 label）。 */
export function CopyButton({ text, label, toastText }: { text: string; label: string; toastText: string }) {
  const toast = useToast();
  return (
    <button type="button" className="icon-btn copy-btn" aria-label={label} title={label} onClick={() => copyWithToast(text, toast, toastText)}>
      <IconCopy />
    </button>
  );
}

/** 等宽显示的邀请码 + 复制按钮。 */
export function CodeCopy({ code }: { code: string }) {
  return (
    <span className="code-copy">
      <span className="code-text">{code}</span>
      <CopyButton text={code} label={`复制邀请码 ${code}`} toastText="已复制邀请码" />
    </span>
  );
}

/** 邀请码状态：记号 + 文字。 */
export function InviteStatusLabel({ status }: { status: InviteStatusDTO }) {
  const s = INVITE_STATUS_TEXT[status];
  return (
    <MarkLabel kind={s.mark} tone={s.dim ? 'archived' : 'pending'}>
      {s.label}
    </MarkLabel>
  );
}

/** 接口错误里的 field 是不是这三项之一（是就把错误显示在那一项下面）。 */
export function isTermsField(field: string | null): field is keyof InviteTermsForm {
  return field === 'note' || field === 'maxUses' || field === 'expiresInDays';
}

/** 三项参数的表单状态；改哪一项就清掉哪一项的错误。 */
export function useInviteTermsForm(initial: InviteTermsForm) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<InviteTermsErrors>({});
  const change = (patch: Partial<InviteTermsForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setErrors((e) => {
      const next = { ...e };
      for (const k of Object.keys(patch) as (keyof InviteTermsForm)[]) delete next[k];
      return next;
    });
  };
  return { form, errors, setErrors, change };
}

/** 新建邀请码、通过申请共用的三项：备注、可用次数、有效期。 */
export function InviteTermsFields({
  form,
  errors,
  onChange,
  noteRef,
  notePlaceholder,
}: {
  form: InviteTermsForm;
  errors: InviteTermsErrors;
  onChange: (patch: Partial<InviteTermsForm>) => void;
  noteRef?: RefObject<HTMLInputElement | null>;
  notePlaceholder?: string;
}) {
  const id = useId();
  const err = (k: keyof InviteTermsForm) =>
    errors[k] ? (
      <small className="error-text" id={`${id}-${k}-err`} role="alert">
        {errors[k]}
      </small>
    ) : null;
  const described = (k: keyof InviteTermsForm, hint?: string) =>
    [errors[k] ? `${id}-${k}-err` : null, hint ?? null].filter(Boolean).join(' ') || undefined;
  return (
    <>
      <label className="field">
        <span>备注（可选，只有管理员能看到）</span>
        <input
          ref={noteRef}
          className={`input${errors.note ? ' invalid' : ''}`}
          value={form.note}
          placeholder={notePlaceholder}
          autoComplete="off"
          aria-invalid={errors.note ? true : undefined}
          aria-describedby={described('note', `${id}-note-hint`)}
          onChange={(e) => onChange({ note: e.target.value })}
        />
        <small className="hint" id={`${id}-note-hint`}>
          最多 {INVITE_NOTE_MAX} 个字符
        </small>
        {err('note')}
      </label>
      <div className="terms-row">
        <label className="field">
          <span>可用次数</span>
          <input
            className={`input${errors.maxUses ? ' invalid' : ''}`}
            type="number"
            inputMode="numeric"
            min={1}
            max={INVITE_MAX_USES_LIMIT}
            step={1}
            value={form.maxUses}
              aria-invalid={errors.maxUses ? true : undefined}
            aria-describedby={described('maxUses', `${id}-uses-hint`)}
            onChange={(e) => onChange({ maxUses: e.target.value })}
          />
          <small className="hint" id={`${id}-uses-hint`}>
            能注册几个账号，1–{INVITE_MAX_USES_LIMIT}
          </small>
          {err('maxUses')}
        </label>
        <label className="field">
          <span>有效期</span>
          <select
            className={`input${errors.expiresInDays ? ' invalid' : ''}`}
            value={expiryValue(form.expiresInDays)}
              aria-invalid={errors.expiresInDays ? true : undefined}
            aria-describedby={described('expiresInDays')}
            onChange={(e) => onChange({ expiresInDays: parseExpiryValue(e.target.value) })}
          >
            {INVITE_EXPIRY_CHOICES.map((c) => (
              <option key={expiryValue(c.days)} value={expiryValue(c.days)}>
                {c.label}
              </option>
            ))}
          </select>
          {err('expiresInDays')}
        </label>
      </div>
    </>
  );
}
