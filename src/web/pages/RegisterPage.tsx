import { useEffect, useId, useState, type ChangeEvent, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, errorMessage, errorStatus } from '../api';
import { useSession } from '../session';
import { useToast } from '../ui/toast';
import { formatDateTime } from '../ui/format';
import type { AuthResponse, InviteCheckResponse, RegisterRequest } from '../../shared/web-api';
import { AuthLayout, useRetryLock, waitText } from '../components/AuthLayout';
import { useApiGet, usePageTitle } from '../components/hooks';
import { Loading } from '../components/EmptyState';
import { PASSWORD_MIN } from '../../shared/account';
import {
  checkInviteCodeInput,
  inviteCheckText,
  registerFailure,
  tidyInviteCodeInput,
  validateRegister,
  type FieldErrors,
  type RegisterForm,
} from './lib/account';
import { retryAfterSeconds } from './lib/nav';
import '../styles/app.css';

const FIELD_ORDER: (keyof RegisterForm)[] = ['code', 'username', 'password', 'confirm', 'email'];

/**
 * 注册：
 * - /register：用邀请码注册，?code= 预填邀请码（可以改），预填时先检查一次；
 * - /invite/:token：上一版发出的一次性邀请链接，令牌从地址里取，不显示邀请码一栏。
 * 成功后直接登录。
 */
export default function RegisterPage() {
  usePageTitle('注册');
  const { token } = useParams();
  const [params] = useSearchParams();
  if (token !== undefined) return <LinkRegister key={token} token={token} />;
  const code = params.get('code') ?? '';
  return <RegisterCard key={code} initialCode={code} />;
}

/** 旧邀请链接失效。afterSubmit：提交时才发现失效（整页换掉，焦点移到标题）。 */
function InvalidInvite({ afterSubmit = false }: { afterSubmit?: boolean }) {
  const { inviteRequestsOpen } = useSession();
  return (
    <AuthLayout
      focusTitle={afterSubmit}
      title={
        <>
          <span>这个邀请链接</span>
          <span>不能用了。</span>
        </>
      }
      lead={`链接可能已经用过、已过期或已被撤销。请向管理员索取新的邀请码${inviteRequestsOpen ? '，或者申请一个' : ''}。`}
    >
      <div className="auth-acts">
        <Link to="/login" className="btn primary lg">
          去登录
        </Link>
        <Link to="/register" className="btn lg">
          用邀请码注册
        </Link>
        {inviteRequestsOpen ? (
          <Link to="/apply" className="btn lg">
            申请邀请码
          </Link>
        ) : null}
      </div>
    </AuthLayout>
  );
}

/** 旧邀请链接 /invite/:token：先检查链接，有效再显示表单。 */
function LinkRegister({ token }: { token: string }) {
  const invite = useApiGet<InviteCheckResponse>(`/api/web/invites/${encodeURIComponent(token)}`);
  const [gone, setGone] = useState(false);

  if (invite.loading) return <Loading block text="正在检查邀请链接…" />;
  if (invite.error && errorStatus(invite.error) !== 404) {
    const sec = retryAfterSeconds(invite.error);
    return (
      <AuthLayout title="暂时没法检查邀请链接。" lead={sec ? `尝试次数过多，请 ${waitText(sec)}后再试。` : errorMessage(invite.error)}>
        <div className="auth-acts">
          <button type="button" className="btn primary lg" onClick={invite.reload}>
            重试
          </button>
        </div>
      </AuthLayout>
    );
  }
  if (gone || !invite.data?.valid) return <InvalidInvite afterSubmit={gone} />;
  return <RegisterCard linkToken={token} linkExpiresAt={invite.data.expiresAt} onInviteGone={() => setGone(true)} />;
}

interface RegisterCardProps {
  /** 旧邀请链接的令牌：有它时不显示邀请码一栏，提交时作为 code */
  linkToken?: string;
  linkExpiresAt?: string | null;
  /** 旧邀请链接在提交时被告知失效 */
  onInviteGone?: () => void;
  /** ?code= 预填的邀请码 */
  initialCode?: string;
}

/** 注册表单：邀请码（旧链接模式下没有）、用户名、密码、确认密码、邮箱（可选）。 */
function RegisterCard({ linkToken, linkExpiresAt = null, onInviteGone, initialCode = '' }: RegisterCardProps) {
  const linkMode = linkToken !== undefined;
  const { user, setAuth, inviteRequestsOpen } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const uid = useId();
  const prefill = linkMode ? '' : initialCode.trim();
  const prefillError = prefill ? checkInviteCodeInput(prefill) : null;
  // 预填的邀请码先检查一次；格式就不对的不发请求（发了也算一次猜码失败）
  const check = useApiGet<InviteCheckResponse>(prefill && !prefillError ? `/api/web/invites/${encodeURIComponent(prefill)}` : null);
  const [form, setForm] = useState<RegisterForm>(() => ({
    code: prefill ? tidyInviteCodeInput(prefill) : '',
    username: '',
    password: '',
    confirm: '',
    email: '',
  }));
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<keyof RegisterForm>>(() => (prefillError ? { code: prefillError } : {}));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { waitSec, lock } = useRetryLock();

  // 检查邀请码时就被限速了：提交按钮同样要等
  const checkWait = check.error ? retryAfterSeconds(check.error) : null;
  useEffect(() => {
    if (checkWait) lock(checkWait);
  }, [checkWait, lock]);

  // 检查结果只对预填的那个码有效，改了邀请码就不再显示
  const checkShown = !!prefill && !prefillError && tidyInviteCodeInput(form.code) === tidyInviteCodeInput(prefill);
  const checked = checkShown && check.data ? inviteCheckText(check.data) : null;
  const codeError = fieldErrors.code ?? (checked && !checked.ok ? checked.text : undefined);
  let codeHint: ReactNode = '12 位字母和数字，不区分大小写';
  if (checked?.ok) codeHint = checked.text;
  else if (checkShown && check.loading) codeHint = '正在检查邀请码…';
  else if (checkShown && check.error) codeHint = '暂时没法检查这个邀请码，可以直接提交';

  const fieldId = (k: keyof RegisterForm) => `${uid}-${k}`;
  const focusField = (k: keyof RegisterForm) => document.getElementById(fieldId(k))?.focus();

  const set = (k: keyof RegisterForm) => (e: ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    if (fieldErrors[k]) setFieldErrors((fe) => ({ ...fe, [k]: undefined }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || waitSec > 0) return;
    const errs = validateRegister(form, { code: !linkMode });
    setFieldErrors(errs);
    setError(null);
    const first = FIELD_ORDER.find((k) => errs[k]);
    if (first) {
      focusField(first);
      return;
    }
    setBusy(true);
    try {
      const body: RegisterRequest = {
        code: linkMode ? linkToken : form.code.trim(),
        username: form.username.trim(),
        password: form.password,
        email: form.email.trim() || null,
      };
      const auth = await api<AuthResponse>('POST', '/api/web/register', body);
      setAuth(auth);
      toast('注册成功');
      navigate('/', { replace: true });
    } catch (err) {
      const f = registerFailure(err, linkMode);
      if (f.kind === 'invite-gone') onInviteGone?.();
      else if (f.kind === 'field') {
        setFieldErrors({ [f.field]: f.message });
        focusField(f.field);
      } else if (f.kind === 'wait') lock(f.sec);
      else setError(f.message);
      setBusy(false);
    }
  };

  const input = (
    k: keyof RegisterForm,
    label: string,
    props: InputHTMLAttributes<HTMLInputElement>,
    hint?: ReactNode,
    err = fieldErrors[k],
    hintOk = false,
  ) => (
    <label className="field">
      <span>{label}</span>
      <input
        id={fieldId(k)}
        className={`input${err ? ' invalid' : ''}`}
        value={form[k]}
        onChange={set(k)}
        aria-invalid={err ? true : undefined}
        {...props}
      />
      {err ? (
        <small className="error-text" role="alert">
          {err}
        </small>
      ) : hint ? (
        <small className={hintOk ? 'hint is-ok' : 'hint'}>{hint}</small>
      ) : null}
    </label>
  );

  const title = linkMode ? (
    <>
      <span>你被邀请来</span>
      <span>批阅 Agent 的方案。</span>
    </>
  ) : (
    <>
      <span>用邀请码加入，</span>
      <span>批阅 Agent 的方案。</span>
    </>
  );
  const lead = linkMode ? (
    <>
      邀请链接只能用一次
      {linkExpiresAt ? (
        <>
          ，<span className="nowrap">{formatDateTime(linkExpiresAt)}</span> 前有效
        </>
      ) : null}
      。注册后直接登录。
    </>
  ) : (
    '填上管理员给你的邀请码，注册后直接登录。'
  );

  return (
    <AuthLayout title={title} lead={lead}>
      <form className="auth-card paper" onSubmit={(e) => void submit(e)} noValidate>
        <h2 className="auth-card-title">注册账号</h2>
        {user ? <p className="note-line">当前已登录为 {user.username}，注册后会切换到新账号。</p> : null}
        {linkMode
          ? null
          : input(
              'code',
              '邀请码',
              {
                name: 'invite-code',
                autoComplete: 'off',
                autoCapitalize: 'characters',
                spellCheck: false,
                autoFocus: !prefill || !!prefillError,
                maxLength: 200,
                onBlur: () => setForm((f) => ({ ...f, code: tidyInviteCodeInput(f.code) })),
              },
              codeHint,
              codeError,
              !!checked?.ok,
            )}
        {input(
          'username',
          '用户名',
          {
            name: 'username',
            autoComplete: 'username',
            autoCapitalize: 'none',
            spellCheck: false,
            autoFocus: linkMode || (!!prefill && !prefillError),
            maxLength: 32,
          },
          '3–32 位字母、数字、下划线、点或连字符，登录时用',
        )}
        {input('password', '密码', { type: 'password', name: 'new-password', autoComplete: 'new-password' }, `至少 ${PASSWORD_MIN} 个字符`)}
        {input('confirm', '确认密码', { type: 'password', name: 'confirm-password', autoComplete: 'new-password' })}
        {input('email', '邮箱（可选）', { type: 'email', name: 'email', autoComplete: 'email' })}
        {waitSec > 0 ? (
          <p className="form-error" role="alert">
            尝试次数过多，请 {waitText(waitSec)}后再试
          </p>
        ) : error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="btn primary block lg auth-submit" disabled={busy || waitSec > 0}>
          {busy ? '注册中…' : '注册并登录'}
        </button>
        <p className="auth-foot">
          {!linkMode && inviteRequestsOpen ? (
            <>
              <span className="auth-foot-item">
                没有邀请码？<Link to="/apply">申请一个</Link>
              </span>
              <span className="auth-foot-sep" aria-hidden="true">
                ·
              </span>
            </>
          ) : null}
          <span className="auth-foot-item">
            已有账号？<Link to="/login">去登录</Link>
          </span>
        </p>
      </form>
    </AuthLayout>
  );
}
