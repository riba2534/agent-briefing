import { useId, useRef, useState, type FormEvent } from 'react';
import { api, errorField, errorMessage } from '../../api';
import { Modal } from '../../ui/Modal';
import { useToast } from '../../ui/toast';
import { copyWithToast } from '../../ui/clipboard';
import { formatDateTime, formatRelative } from '../../ui/format';
import type { CreateInviteRequest, CreateInviteResponse, InviteDTO, InviteListResponse } from '../../../shared/web-api';
import { INVITE_DEFAULT_EXPIRES_IN_DAYS, INVITE_DEFAULT_MAX_USES } from '../../../shared/invite-code';
import {
  checkInviteTerms,
  effectiveInviteStatus,
  expiryText,
  inviteTermsText,
  usersText,
  usesText,
} from '../../pages/lib/admin';
import { ConfirmDialog, FormFooter, useGuardedClose, useInitialFocus } from '../dialogs';
import { useApiGet } from '../hooks';
import { IconPlus } from '../icons';
import { Groove } from '../KeyCreated';
import { EmptyState, Loading, LoadError } from '../StateViews';
import { CodeCopy, InviteStatusLabel, InviteTermsFields, isTermsField, useInviteTermsForm } from './common';

const LIST_PATH = '/api/web/admin/invites';
const enc = encodeURIComponent;

/** 邀请码 tab：新建 + 列表（复制注册链接、吊销、删除）。 */
export function InvitesTab() {
  const toast = useToast();
  const list = useApiGet<InviteListResponse>(LIST_PATH);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<InviteDTO | null>(null);
  const [deleting, setDeleting] = useState<InviteDTO | null>(null);
  const now = new Date();

  let body;
  if (list.data) {
    body =
      list.data.items.length === 0 ? (
        <EmptyState compact title="还没有邀请码">
          新建一个发给对方，对方在注册页填上就能注册。通过申请时也会自动生成。
        </EmptyState>
      ) : (
        <InviteTable items={list.data.items} now={now} onRevoke={setRevoking} onDelete={setDeleting} />
      );
  } else if (list.error) {
    body = <LoadError compact error={list.error} onRetry={list.reload} />;
  } else {
    body = <Loading />;
  }

  const label = (inv: InviteDTO) => (inv.code ? `邀请码 ${inv.code}` : '这条旧邀请链接');
  return (
    <>
      <div className="adm-bar">
        <p className="adm-bar-text">
          邀请码可以设可用次数和有效期，随时吊销。已经用它注册的账号不受吊销和删除影响。
        </p>
        <button type="button" className="btn primary" onClick={() => setCreating(true)}>
          <IconPlus /> 新建邀请码
        </button>
      </div>
      {body}
      {creating ? <NewInviteDialog onCreated={list.reload} onClose={() => setCreating(false)} /> : null}
      {revoking ? (
        <ConfirmDialog
          title="吊销邀请码"
          confirmText="吊销"
          danger
          onClose={() => setRevoking(null)}
          onConfirm={async () => {
            await api('POST', `${LIST_PATH}/${enc(revoking.id)}/revoke`);
            toast('已吊销');
            list.reload();
          }}
        >
          吊销后{label(revoking)}立即失效，不能恢复{revoking.note ? `（备注：${revoking.note}）` : ''}。
          {revoking.users.length ? `已经用它注册的 ${revoking.users.length} 个账号不受影响。` : ''}
          {revoking.request ? '申请人的查询页会显示邀请码已吊销。' : ''}
        </ConfirmDialog>
      ) : null}
      {deleting ? (
        <ConfirmDialog
          title="删除邀请码"
          confirmText="删除"
          danger
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await api('DELETE', `${LIST_PATH}/${enc(deleting.id)}`);
            toast('已删除');
            list.reload();
          }}
        >
          删除后{label(deleting)}不再出现在列表里，不能恢复。用它注册的账号不受影响，只是看不到是用哪个邀请码注册的。
          {deleting.request ? '申请人的查询页会显示邀请码已被删除。' : ''}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

export interface InviteTableProps {
  items: InviteDTO[];
  now: Date;
  onRevoke: (inv: InviteDTO) => void;
  onDelete: (inv: InviteDTO) => void;
}

/** 邀请码列表：宽屏是纸面表格，窄屏每条折成一张卡片。备注、用户名、申请人称呼都按纯文本输出。 */
export function InviteTable({ items, now, onRevoke, onDelete }: InviteTableProps) {
  const toast = useToast();
  return (
    <div className="adm-table" role="table" aria-label="邀请码列表">
      <div className="ivrow head" role="row">
        <div role="columnheader">邀请码</div>
        <div role="columnheader">备注</div>
        <div role="columnheader">已用</div>
        <div role="columnheader">有效期</div>
        <div role="columnheader">状态</div>
        <div role="columnheader">注册的用户</div>
        <div role="columnheader">来源申请</div>
        <div role="columnheader">
          <span className="sr-only">操作</span>
        </div>
      </div>
      {items.map((inv) => {
        const status = effectiveInviteStatus(inv, now);
        const exp = expiryText(inv.expiresAt, now);
        const users = usersText(inv.users);
        return (
          <div key={inv.id} className={`ivrow${status === 'active' ? '' : ' is-dim'}`} role="row">
            <div className="iv-code" role="cell">
              {inv.kind === 'code' && inv.code ? <CodeCopy code={inv.code} /> : <span className="iv-legacy">旧邀请链接</span>}
            </div>
            <div className="iv-note" role="cell">
              <div className="iv-note-text" title={inv.note || undefined}>
                {inv.note || <span className="faint">无备注</span>}
              </div>
              <div className="iv-sub" title={formatDateTime(inv.createdAt)}>
                {inv.createdByUsername ? `${inv.createdByUsername} ` : ''}
                {formatRelative(inv.createdAt, now)} 创建
              </div>
            </div>
            <div className="iv-uses" role="cell">
              <span className="m-label">已用 </span>
              {usesText(inv.useCount, inv.maxUses)}
            </div>
            <div className="iv-exp" role="cell" title={inv.expiresAt ? `${formatDateTime(inv.expiresAt)} 到期` : undefined}>
              <span className="m-label">有效期 </span>
              {exp.text}
              {exp.left && status === 'active' ? <span className="iv-left">{exp.left}</span> : null}
            </div>
            <div className="iv-status" role="cell">
              <InviteStatusLabel status={status} />
            </div>
            <div className={`iv-users${users ? '' : ' is-empty'}`} role="cell" title={inv.users.length > 3 ? inv.users.map((u) => u.username).join('、') : undefined}>
              <span className="m-label">注册的用户 </span>
              {users ?? <span className="faint">—</span>}
            </div>
            <div className={`iv-req${inv.request ? '' : ' is-empty'}`} role="cell">
              <span className="m-label">来源申请 </span>
              {inv.request ? inv.request.name : <span className="faint">—</span>}
            </div>
            <div className="iv-acts" role="cell">
              {inv.registerUrl ? (
                <button
                  type="button"
                  className="btn sm"
                  aria-label={`复制注册链接（${inv.code ?? ''}）`}
                  onClick={() => copyWithToast(inv.registerUrl!, toast, '已复制注册链接')}
                >
                  复制链接
                </button>
              ) : null}
              {status === 'active' ? (
                <button type="button" className="btn sm danger" onClick={() => onRevoke(inv)}>
                  吊销
                </button>
              ) : (
                <button type="button" className="btn sm ghost" onClick={() => onDelete(inv)}>
                  删除
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 新建邀请码：备注、可用次数、有效期 → 显示邀请码和带码的注册链接（之后在列表里也能复制）。 */
function NewInviteDialog({ onCreated, onClose }: { onCreated: () => void; onClose: () => void }) {
  const formId = useId();
  const { form, errors, setErrors, change } = useInviteTermsForm({
    note: '',
    maxUses: String(INVITE_DEFAULT_MAX_USES),
    expiresInDays: INVITE_DEFAULT_EXPIRES_IN_DAYS,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ invite: InviteDTO; terms: string } | null>(null);
  const close = useGuardedClose(onClose, busy);
  const noteRef = useRef<HTMLInputElement>(null);
  useInitialFocus(noteRef);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const checked = checkInviteTerms(form);
    setError(null);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    const { note, maxUses, expiresInDays } = checked.value;
    try {
      const body: CreateInviteRequest = { note: note || undefined, maxUses, expiresInDays };
      const res = await api<CreateInviteResponse>('POST', LIST_PATH, body);
      setCreated({ invite: res.invite, terms: inviteTermsText(maxUses, expiresInDays) });
      onCreated();
    } catch (err) {
      const field = errorField(err);
      if (isTermsField(field)) setErrors({ [field]: errorMessage(err) });
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    const { invite } = created;
    return (
      <Modal
        key="created"
        title="邀请码已生成"
        onClose={close}
        width={540}
        footer={
          <button type="button" className="btn primary" onClick={onClose}>
            完成
          </button>
        }
      >
        <p className="dialog-text">把邀请码或注册链接发给对方。{created.terms}。</p>
        <div className="groove-label">邀请码</div>
        <Groove text={invite.code ?? ''} copyLabel="复制邀请码" toastText="已复制邀请码" testId="invite-code" />
        <div className="groove-label">注册链接（打开后自动填好邀请码）</div>
        <Groove text={invite.registerUrl ?? ''} copyLabel="复制注册链接" toastText="已复制注册链接" />
        <p className="note-line">之后在邀请码列表里也能复制，不用现在就存下来。</p>
      </Modal>
    );
  }

  return (
    <Modal
      key="form"
      title="新建邀请码"
      onClose={close}
      width={500}
      footer={<FormFooter formId={formId} busy={busy} onCancel={close} label="生成" busyLabel="生成中…" />}
    >
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate>
        <InviteTermsFields
          form={form}
          errors={errors}
          onChange={change}
          noteRef={noteRef}
          notePlaceholder="例如：给朋友 A"
        />
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
