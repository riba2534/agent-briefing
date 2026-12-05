import { useId, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, networkProblemText } from '../api';
import { useSession } from '../session';
import { checkInviteRequest, REQUEST_CONTACT_MAX, REQUEST_NAME_MAX, REQUEST_REASON_MAX, type InviteRequestForm } from '../../shared/invite-code';
import type { CreateInviteRequestResponse } from '../../shared/web-api';
import { lengthCounter } from '../ui/format';
import { useOnline } from '../ui/network';
import { AuthLayout, AuthRetry } from '../components/AuthLayout';
import { usePageTitle, useRetryLock } from '../components/hooks';
import { Loading } from '../components/EmptyState';
import { Groove, OnceBanner } from '../components/KeyCreated';
import type { FieldErrors } from './lib/account';
import { applyFailure, applyRequestBody } from './lib/apply';
import { waitText } from './lib/nav';
import '../styles/app.css';

const FIELD_ORDER: (keyof InviteRequestForm)[] = ['name', 'contact', 'reason'];

/** 申请邀请码（/apply）：称呼、联系方式、理由。入口关闭时显示已关闭；提交成功后给出专属查询链接。 */
export default function ApplyPage() {
  usePageTitle('申请邀请码');
  const { status, inviteRequestsOpen, refresh } = useSession();
  const online = useOnline();
  /** 提交时才发现入口已关闭 */
  const [closed, setClosed] = useState(false);
  const [created, setCreated] = useState<CreateInviteRequestResponse | null>(null);

  if (created) return <ApplySubmitted created={created} />;
  if (closed) return <ApplyClosed afterSubmit />;
  if (status === 'loading') return <Loading block />;
  if (status === 'error') {
    return (
      <AuthRetry
        title="暂时连不上服务器。"
        lead={online ? '服务器暂时没有响应，请稍后重试。' : `${networkProblemText()}，联网后会自动重试。`}
        onRetry={() => void refresh()}
      />
    );
  }
  if (!inviteRequestsOpen) return <ApplyClosed />;
  return (
    <ApplyForm
      onCreated={setCreated}
      onClosed={() => {
        setClosed(true);
        // 让登录页、注册页也不再显示申请入口
        void refresh();
      }}
    />
  );
}

function ApplyClosed({ afterSubmit = false }: { afterSubmit?: boolean }) {
  return (
    <AuthLayout
      focusTitle={afterSubmit}
      title={
        <>
          <span>申请入口</span>
          <span>暂时关闭。</span>
        </>
      }
      lead="管理员暂时关闭了邀请码申请。已经有邀请码的话，可以直接注册。"
    >
      <div className="auth-acts">
        <Link to="/login" className="btn primary lg">
          去登录
        </Link>
        <Link to="/register" className="btn lg">
          用邀请码注册
        </Link>
      </div>
    </AuthLayout>
  );
}

function ApplyForm({ onCreated, onClosed }: { onCreated: (res: CreateInviteRequestResponse) => void; onClosed: () => void }) {
  const uid = useId();
  const [form, setForm] = useState<InviteRequestForm>({ name: '', contact: '', reason: '' });
  /** 给机器人的隐藏字段：真人看不到也聚焦不到，应当一直是空的 */
  const [website, setWebsite] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<keyof InviteRequestForm>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { waitSec, lock } = useRetryLock();
  const reasonCount = lengthCounter(form.reason, REQUEST_REASON_MAX);

  const fieldId = (k: keyof InviteRequestForm) => `${uid}-${k}`;
  const focusField = (k: keyof InviteRequestForm) => document.getElementById(fieldId(k))?.focus();

  const set = (k: keyof InviteRequestForm) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    if (fieldErrors[k]) setFieldErrors((fe) => ({ ...fe, [k]: undefined }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || waitSec > 0) return;
    const errs = checkInviteRequest(form);
    setFieldErrors(errs);
    setError(null);
    const first = FIELD_ORDER.find((k) => errs[k]);
    if (first) {
      focusField(first);
      return;
    }
    setBusy(true);
    try {
      onCreated(await api<CreateInviteRequestResponse>('POST', '/api/web/invite-requests', applyRequestBody(form, website)));
    } catch (err) {
      const f = applyFailure(err);
      if (f.kind === 'closed') onClosed();
      else if (f.kind === 'field') {
        setFieldErrors({ [f.field]: f.message });
        focusField(f.field);
      } else if (f.kind === 'wait') lock(f.sec);
      else setError(f.message);
      setBusy(false);
    }
  };

  const errorText = (k: keyof InviteRequestForm) =>
    fieldErrors[k] ? (
      <small className="error-text" role="alert">
        {fieldErrors[k]}
      </small>
    ) : null;

  return (
    <AuthLayout
      title={
        <>
          <span>申请一个邀请码，</span>
          <span>来批阅 Agent 的方案。</span>
        </>
      }
      lead="说说你是谁、打算怎么用。管理员会在站外联系你，通过后用查询链接领取邀请码。"
    >
      <form className="auth-card paper apply-card" onSubmit={(e) => void submit(e)} noValidate>
        <h2 className="auth-card-title">申请邀请码</h2>
        <label className="field">
          <span>称呼</span>
          <input
            id={fieldId('name')}
            className={`input${fieldErrors.name ? ' invalid' : ''}`}
            name="name"
            autoComplete="name"
            maxLength={REQUEST_NAME_MAX}
            autoFocus
            value={form.name}
            onChange={set('name')}
            aria-invalid={fieldErrors.name ? true : undefined}
          />
          {errorText('name') ?? <small className="hint">管理员怎么称呼你</small>}
        </label>
        <label className="field">
          <span>联系方式</span>
          <input
            id={fieldId('contact')}
            className={`input${fieldErrors.contact ? ' invalid' : ''}`}
            name="contact"
            autoComplete="off"
            spellCheck={false}
            maxLength={REQUEST_CONTACT_MAX}
            value={form.contact}
            onChange={set('contact')}
            aria-invalid={fieldErrors.contact ? true : undefined}
          />
          {errorText('contact') ?? <small className="hint">邮箱、微信或其他方式，管理员会在站外联系你</small>}
        </label>
        <label className="field">
          <span>申请理由</span>
          <textarea
            id={fieldId('reason')}
            className={`input apply-reason${fieldErrors.reason || reasonCount.over ? ' invalid' : ''}`}
            name="reason"
            rows={5}
            value={form.reason}
            onChange={set('reason')}
            aria-invalid={fieldErrors.reason || reasonCount.over ? true : undefined}
          />
          <span className="apply-meta">
            {errorText('reason') ?? <small className="hint">你是谁、打算用它做什么</small>}
            <small className={reasonCount.over ? 'char-count is-over' : 'char-count'}>{reasonCount.text}</small>
          </span>
        </label>
        {/*
          给机器人的隐藏字段：放在屏幕外（不是 display:none），读屏和 Tab 都跳过它。
          名字和标签不像任何常见字段，并告诉密码管理器忽略它，免得浏览器自动填充把真人当成机器人
          （填了这个字段的申请不会入库）。提交时作为请求体里的 website 发出。
        */}
        <div className="apply-trap" aria-hidden="true">
          <label>
            请留空
            <input
              type="text"
              name="ab-trap"
              tabIndex={-1}
              autoComplete="off"
              data-1p-ignore="true"
              data-lpignore="true"
              data-bwignore="true"
              data-form-type="other"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
            />
          </label>
        </div>
        {waitSec > 0 ? (
          <p className="form-error" role="alert">
            提交申请过于频繁，请 {waitText(waitSec)}后再试
          </p>
        ) : error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="btn primary block lg auth-submit" disabled={busy || waitSec > 0}>
          {busy ? '提交中…' : '提交申请'}
        </button>
        <p className="apply-privacy">填写的内容只有管理员能看到。</p>
        <p className="auth-foot">
          <span className="auth-foot-item">
            有邀请码？<Link to="/register">去注册</Link>
          </span>
          <span className="auth-foot-sep" aria-hidden="true">
            ·
          </span>
          <span className="auth-foot-item">
            已有账号？<Link to="/login">去登录</Link>
          </span>
        </p>
      </form>
    </AuthLayout>
  );
}

/** 提交成功：专属查询链接（只在这里出现一次）+ 醒目提示 + 打开查询页。 */
function ApplySubmitted({ created }: { created: CreateInviteRequestResponse }) {
  return (
    <AuthLayout
      focusTitle
      title="申请已提交。"
      lead="管理员处理后，查询页会显示结果；通过的话，邀请码也在那里领取。"
    >
      <section className="auth-card paper apply-card" aria-label="专属查询链接">
        <OnceBanner>
          <b>网站不会发邮件或通知你。</b>
          <div className="sub">请保存这个链接，之后用它查看进度和领取邀请码。链接只在这里显示一次。</div>
        </OnceBanner>
        <div className="groove-label">专属查询链接</div>
        <Groove text={created.statusUrl} copyLabel="复制查询链接" toastText="已复制查询链接" testId="status-url" />
        <Link to={`/apply/${encodeURIComponent(created.token)}`} className="btn primary block lg apply-open">
          打开查询页
        </Link>
        <p className="auth-foot">
          <Link to="/login">回到登录页</Link>
        </p>
      </section>
    </AuthLayout>
  );
}
