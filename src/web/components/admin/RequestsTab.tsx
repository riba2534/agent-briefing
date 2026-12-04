import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api, errorCode, errorField, errorMessage } from '../../api';
import { useSession } from '../../session';
import { Modal } from '../../ui/Modal';
import { useToast } from '../../ui/toast';
import { formatDateTime, formatRelative } from '../../ui/format';
import { MarkLabel } from '../../ui/StatusChip';
import type {
  ApproveInviteRequestRequest,
  InviteRequestDTO,
  InviteRequestListResponse,
  InviteRequestResponse,
  InviteRequestSettings,
  RejectInviteRequestRequest,
} from '../../../shared/web-api';
import {
  checkRejectReason,
  INVITE_DEFAULT_MAX_USES,
  REQUEST_INVITE_DEFAULT_EXPIRES_IN_DAYS,
  REQUEST_REJECT_REASON_MAX,
} from '../../../shared/invite-code';
import { charCount } from '../../../shared/briefing/issues';
import {
  checkInviteTerms,
  defaultApproveNote,
  groupRequests,
  inviteTermsText,
  REQUEST_STATUS_TEXT,
  usesText,
} from '../../pages/lib/admin';
import { ConfirmDialog, FormFooter, useGuardedClose, useInitialFocus } from '../dialogs';
import { useApiGet } from '../hooks';
import { IconInbox } from '../icons';
import { Groove } from '../KeyCreated';
import { EmptyState, Loading, LoadError } from '../StateViews';
import { CodeCopy, CopyButton, InviteStatusLabel, InviteTermsFields, isTermsField, useInviteTermsForm } from './common';
import { setAdminSummary } from './summary';

const LIST_PATH = '/api/web/admin/invite-requests';
const enc = encodeURIComponent;

/** 申请 tab：入口开关 + 申请列表（待处理在前）。 */
export function RequestsTab({ userId }: { userId: string }) {
  const toast = useToast();
  const list = useApiGet<InviteRequestListResponse>(LIST_PATH);
  const [approving, setApproving] = useState<InviteRequestDTO | null>(null);
  const [rejecting, setRejecting] = useState<InviteRequestDTO | null>(null);
  const [deleting, setDeleting] = useState<InviteRequestDTO | null>(null);
  const now = new Date();

  // 列表里的待处理数和开关同步给头像、分段控件
  const data = list.data;
  useEffect(() => {
    if (data) setAdminSummary(userId, { pending: data.pending, open: data.open });
  }, [data, userId]);

  let body;
  if (data) {
    const { pending, decided } = groupRequests(data.items);
    body = (
      <>
        <IntakeCard open={data.open} onChanged={list.reload} />
        {data.items.length === 0 ? (
          <EmptyState compact icon={<IconInbox />} title="还没有申请">
            {data.open
              ? '有人提交申请后会出现在这里。网站不会通知你，记得过来看看。'
              : '申请入口关着，登录页和注册页不显示入口。打开后才会收到申请。'}
          </EmptyState>
        ) : (
          <>
            <section aria-labelledby="req-pending-title">
              <h2 className="adm-section" id="req-pending-title">
                待处理 <span className="adm-section-n">{pending.length}</span>
              </h2>
              {pending.length === 0 ? (
                <p className="adm-none">没有待处理的申请。</p>
              ) : (
                <div className="req-list">
                  {pending.map((r) => (
                    <RequestCard key={r.id} request={r} now={now} onApprove={setApproving} onReject={setRejecting} onDelete={setDeleting} />
                  ))}
                </div>
              )}
            </section>
            {decided.length ? (
              <section aria-labelledby="req-decided-title">
                <h2 className="adm-section" id="req-decided-title">
                  已处理 <span className="adm-section-n">{decided.length}</span>
                </h2>
                <div className="req-list">
                  {decided.map((r) => (
                    <RequestCard key={r.id} request={r} now={now} onApprove={setApproving} onReject={setRejecting} onDelete={setDeleting} />
                  ))}
                </div>
              </section>
            ) : null}
          </>
        )}
      </>
    );
  } else if (list.error) {
    body = <LoadError compact error={list.error} onRetry={list.reload} />;
  } else {
    body = <Loading />;
  }

  return (
    <>
      {body}
      {approving ? <ApproveDialog request={approving} onDone={list.reload} onClose={() => setApproving(null)} /> : null}
      {rejecting ? <RejectDialog request={rejecting} onDone={list.reload} onClose={() => setRejecting(null)} /> : null}
      {deleting ? (
        <ConfirmDialog
          title="删除申请"
          confirmText="删除"
          danger
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await api('DELETE', `${LIST_PATH}/${enc(deleting.id)}`);
            toast(`已删除「${deleting.name}」的申请`);
            list.reload();
          }}
        >
          删除「{deleting.name}」的申请后，对方的查询链接会显示找不到这条申请，不能恢复。
          {deleting.invite ? `已生成的邀请码 ${deleting.invite.code} 会保留，可以在邀请码里吊销或删除。` : ''}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

/** 申请入口开关。 */
function IntakeCard({ open, onChanged }: { open: boolean; onChanged: () => void }) {
  const toast = useToast();
  const { refresh } = useSession();
  const [busy, setBusy] = useState(false);
  const set = async (next: boolean) => {
    if (busy || next === open) return;
    setBusy(true);
    try {
      const body: InviteRequestSettings = { open: next };
      await api<InviteRequestSettings>('PUT', `${LIST_PATH}/settings`, body);
      toast(next ? '申请入口已打开' : '申请入口已关闭');
      onChanged();
      // 会话里的开关决定登录页、注册页是否显示入口，退出登录后要是对的
      void refresh();
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card set-card intake">
      <div className="grow">
        <h3 id="intake-title">申请入口</h3>
        <p className="card-lead">
          {open ? '现在打开着：' : '现在关着：'}
          打开时登录页和注册页显示「申请邀请码」；关闭后入口隐藏，新申请会被拒绝，已提交的申请仍能查看进度。
        </p>
      </div>
      <div className="seg" role="group" aria-labelledby="intake-title">
        <button type="button" aria-pressed={open} onClick={() => void set(true)}>
          打开
        </button>
        <button type="button" aria-pressed={!open} onClick={() => void set(false)}>
          关闭
        </button>
      </div>
    </div>
  );
}

export interface RequestCardProps {
  request: InviteRequestDTO;
  now: Date;
  onApprove: (r: InviteRequestDTO) => void;
  onReject: (r: InviteRequestDTO) => void;
  onDelete: (r: InviteRequestDTO) => void;
}

/** 一条申请。称呼、联系方式、理由、拒绝原因都是申请人填的，一律按纯文本输出。 */
export function RequestCard({ request: r, now, onApprove, onReject, onDelete }: RequestCardProps) {
  const st = REQUEST_STATUS_TEXT[r.status];
  const pending = r.status === 'pending';
  const by = r.decidedByUsername ? `${r.decidedByUsername} ` : '';
  return (
    <article className={`card req${pending ? '' : ' is-decided'}`} aria-label={`${r.name} 的申请`}>
      <div className="req-head">
        <h3 className="req-name">{r.name}</h3>
        <MarkLabel kind={st.mark} tone={r.status === 'rejected' ? 'archived' : 'pending'}>
          {st.label}
        </MarkLabel>
        <span className="req-time" title={formatDateTime(r.createdAt)}>
          {formatRelative(r.createdAt, now)} 提交
        </span>
      </div>
      <dl className="req-fields">
        <dt>联系方式</dt>
        <dd className="req-contact">
          <span className="req-contact-text">{r.contact}</span>
          <CopyButton text={r.contact} label="复制联系方式" toastText="已复制联系方式" />
        </dd>
        <dt>申请理由</dt>
        <dd className="req-reason">{r.reason}</dd>
      </dl>
      {r.status === 'approved' ? (
        <div className="req-result">
          <div className="req-result-line" title={formatDateTime(r.decidedAt)}>
            {by}
            {formatRelative(r.decidedAt, now)} 通过
          </div>
          {r.invite ? (
            <div className="req-invite">
              <CodeCopy code={r.invite.code} />
              <InviteStatusLabel status={r.invite.status} />
              <span className="req-uses">已用 {usesText(r.invite.useCount, r.invite.maxUses)}</span>
            </div>
          ) : (
            <div className="faint">生成的邀请码已被删除。</div>
          )}
        </div>
      ) : null}
      {r.status === 'rejected' ? (
        <div className="req-result">
          <div className="req-result-line" title={formatDateTime(r.decidedAt)}>
            {by}
            {formatRelative(r.decidedAt, now)} 拒绝
          </div>
          {r.rejectReason ? <div className="req-reject">原因：{r.rejectReason}</div> : <div className="faint">没有填写原因。</div>}
        </div>
      ) : null}
      <div className="req-acts">
        {pending ? (
          <>
            <button type="button" className="btn sm primary" onClick={() => onApprove(r)}>
              通过
            </button>
            <button type="button" className="btn sm" onClick={() => onReject(r)}>
              拒绝
            </button>
          </>
        ) : null}
        <button type="button" className="btn sm ghost req-del" onClick={() => onDelete(r)}>
          删除
        </button>
      </div>
    </article>
  );
}

/** 通过：可用次数、有效期、备注 → 生成邀请码后显示出来。 */
function ApproveDialog({ request, onDone, onClose }: { request: InviteRequestDTO; onDone: () => void; onClose: () => void }) {
  const formId = useId();
  const { form, errors, setErrors, change } = useInviteTermsForm({
    note: defaultApproveNote(request.name),
    maxUses: String(INVITE_DEFAULT_MAX_USES),
    expiresInDays: REQUEST_INVITE_DEFAULT_EXPIRES_IN_DAYS,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState<{ request: InviteRequestDTO; terms: string } | null>(null);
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
      const body: ApproveInviteRequestRequest = { maxUses, expiresInDays, note: note || undefined };
      const res = await api<InviteRequestResponse>('POST', `${LIST_PATH}/${enc(request.id)}/approve`, body);
      setApproved({ request: res.request, terms: inviteTermsText(maxUses, expiresInDays) });
      onDone();
    } catch (err) {
      const field = errorField(err);
      if (isTermsField(field)) setErrors({ [field]: errorMessage(err) });
      else setError(errorMessage(err));
      // 别人刚处理过、或者已被删除：刷新列表
      const code = errorCode(err);
      if (code === 'request_decided' || code === 'request_not_found') onDone();
    } finally {
      setBusy(false);
    }
  };

  if (approved) {
    const inv = approved.request.invite;
    return (
      <Modal
        key="done"
        title="已通过申请"
        onClose={close}
        width={500}
        footer={
          <button type="button" className="btn primary" onClick={onClose}>
            完成
          </button>
        }
      >
        <p className="dialog-text">
          已给「{approved.request.name}」生成邀请码。申请人打开自己的查询链接就能看到邀请码；你也可以把码复制给对方。
        </p>
        {inv ? (
          <>
            <div className="groove-label">邀请码</div>
            <Groove text={inv.code} copyLabel="复制邀请码" toastText="已复制邀请码" testId="approved-code" />
          </>
        ) : null}
        <p className="note-line">{approved.terms}。</p>
      </Modal>
    );
  }

  return (
    <Modal
      key="form"
      title={<>通过「{request.name}」的申请</>}
      onClose={close}
      width={500}
      footer={<FormFooter formId={formId} busy={busy} onCancel={close} label="通过并生成邀请码" busyLabel="处理中…" />}
    >
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate>
        <p className="dialog-text">会生成一个绑定这条申请的邀请码，申请人在查询页上就能看到。</p>
        <InviteTermsFields form={form} errors={errors} onChange={change} noteRef={noteRef} />
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/** 拒绝：可选一句原因，会显示在申请人的查询页上。 */
function RejectDialog({ request, onDone, onClose }: { request: InviteRequestDTO; onDone: () => void; onClose: () => void }) {
  const toast = useToast();
  const formId = useId();
  const hintId = useId();
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = useGuardedClose(onClose, busy);
  const input = useRef<HTMLInputElement>(null);
  useInitialFocus(input);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const v = reason.trim();
    const invalid = checkRejectReason(v);
    setFieldError(invalid);
    setError(null);
    if (invalid) return;
    setBusy(true);
    try {
      const body: RejectInviteRequestRequest = { reason: v || undefined };
      await api<InviteRequestResponse>('POST', `${LIST_PATH}/${enc(request.id)}/reject`, body);
      toast(`已拒绝「${request.name}」的申请`);
      onDone();
      onClose();
    } catch (err) {
      if (errorField(err) === 'reason') setFieldError(errorMessage(err));
      else setError(errorMessage(err));
      const code = errorCode(err);
      if (code === 'request_decided' || code === 'request_not_found') onDone();
      setBusy(false);
    }
  };

  const n = charCount(reason.trim());
  return (
    <Modal
      title={<>拒绝「{request.name}」的申请</>}
      onClose={close}
      width={480}
      footer={<FormFooter formId={formId} busy={busy} onCancel={close} label="拒绝" busyLabel="处理中…" danger />}
    >
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate>
        <label className="field">
          <span>原因（可选）</span>
          <input
            ref={input}
            className={`input${fieldError ? ' invalid' : ''}`}
            value={reason}
            autoComplete="off"
            placeholder="例如：暂时不开放给新用户"
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={hintId}
            onChange={(e) => {
              setReason(e.target.value);
              if (fieldError) setFieldError(null);
            }}
          />
          <small className="hint" id={hintId}>
            原因会显示在申请人的查询页上。{n} / {REQUEST_REJECT_REASON_MAX}
          </small>
          {fieldError ? (
            <small className="error-text" role="alert">
              {fieldError}
            </small>
          ) : null}
        </label>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
