import { useState, type ChangeEvent, type FormEvent, type InputHTMLAttributes } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, errorCode, errorField, errorMessage, errorStatus } from '../api';
import { useSession } from '../session';
import { useToast } from '../ui/toast';
import { formatDateTime } from '../ui/format';
import type { AuthResponse, InviteCheckResponse, RegisterRequest } from '../../shared/web-api';
import { AuthLayout } from '../components/AuthLayout';
import { useApiGet, usePageTitle } from '../components/hooks';
import { Loading } from '../components/EmptyState';
import { PASSWORD_MIN } from '../../shared/account';
import { validateRegister, type FieldErrors, type RegisterForm } from './lib/account';
import '../styles/app.css';

function InvalidInvite({ message }: { message?: string }) {
  return (
    <AuthLayout
      title={
        <>
          <span>这个邀请链接</span>
          <span>不能用了。</span>
        </>
      }
      lead={message ?? '链接可能已经用过、已过期或已被撤销。请向管理员重新索取邀请链接。'}
    >
      <div className="auth-acts">
        <Link to="/login" className="btn primary lg">
          去登录
        </Link>
      </div>
    </AuthLayout>
  );
}

/** 邀请注册（/invite/:token）：用户名、密码、确认密码、邮箱（可选）。成功后直接登录。 */
export default function RegisterPage() {
  usePageTitle('注册');
  const { token = '' } = useParams();
  const { user, setAuth } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const invite = useApiGet<InviteCheckResponse>(`/api/web/invites/${encodeURIComponent(token)}`);
  const [form, setForm] = useState<RegisterForm>({ username: '', password: '', confirm: '', email: '' });
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<keyof RegisterForm>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inviteGone, setInviteGone] = useState(false);

  if (invite.loading) return <Loading block text="正在检查邀请链接…" />;
  if (invite.error && errorStatus(invite.error) !== 404) {
    return (
      <AuthLayout title="暂时没法检查邀请链接。" lead={errorMessage(invite.error)}>
        <div className="auth-acts">
          <button type="button" className="btn primary lg" onClick={invite.reload}>
            重试
          </button>
        </div>
      </AuthLayout>
    );
  }
  if (!invite.data?.valid || inviteGone) return <InvalidInvite />;
  const expiresAt = invite.data.expiresAt;

  const set = (k: keyof RegisterForm) => (e: ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    if (fieldErrors[k]) setFieldErrors((fe) => ({ ...fe, [k]: undefined }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const errs = validateRegister(form);
    setFieldErrors(errs);
    setError(null);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const body: RegisterRequest = {
        code: token,
        username: form.username.trim(),
        password: form.password,
        email: form.email.trim() || null,
      };
      const auth = await api<AuthResponse>('POST', '/api/web/register', body);
      setAuth(auth);
      toast('注册成功');
      navigate('/', { replace: true });
    } catch (err) {
      const code = errorCode(err);
      const field = errorField(err);
      if (code === 'invalid_invite') {
        setInviteGone(true);
      } else if (code === 'username_taken') {
        setFieldErrors({ username: errorMessage(err) });
      } else if (field === 'username' || field === 'password' || field === 'email') {
        setFieldErrors({ [field]: errorMessage(err) });
      } else {
        setError(errorMessage(err));
      }
      setBusy(false);
    }
  };

  const input = (k: keyof RegisterForm, label: string, props: InputHTMLAttributes<HTMLInputElement>, hint?: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        className={`input${fieldErrors[k] ? ' invalid' : ''}`}
        value={form[k]}
        onChange={set(k)}
        aria-invalid={fieldErrors[k] ? true : undefined}
        {...props}
      />
      {fieldErrors[k] ? <small className="error-text">{fieldErrors[k]}</small> : hint ? <small className="hint">{hint}</small> : null}
    </label>
  );

  return (
    <AuthLayout
      title={
        <>
          <span>你被邀请来</span>
          <span>批阅 Agent 的方案。</span>
        </>
      }
      lead={
        <>
          邀请链接只能用一次
          {expiresAt ? (
            <>
              ，<span className="nowrap">{formatDateTime(expiresAt)}</span> 前有效
            </>
          ) : null}
          。注册后直接登录。
        </>
      }
    >
      <form className="auth-card paper" onSubmit={(e) => void submit(e)} noValidate>
        <h2 className="auth-card-title">注册账号</h2>
        {user ? <p className="note-line">当前已登录为 {user.username}，注册后会切换到新账号。</p> : null}
        {input(
          'username',
          '用户名',
          { name: 'username', autoComplete: 'username', autoCapitalize: 'none', spellCheck: false, autoFocus: true, maxLength: 32 },
          '3–32 位字母、数字、下划线、点或连字符，登录时用',
        )}
        {input('password', '密码', { type: 'password', name: 'new-password', autoComplete: 'new-password' }, `至少 ${PASSWORD_MIN} 个字符`)}
        {input('confirm', '确认密码', { type: 'password', name: 'confirm-password', autoComplete: 'new-password' })}
        {input('email', '邮箱（可选）', { type: 'email', name: 'email', autoComplete: 'email' })}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="btn primary block lg auth-submit" disabled={busy}>
          {busy ? '注册中…' : '注册并登录'}
        </button>
        <p className="auth-foot">
          已有账号？<Link to="/login">去登录</Link>
        </p>
      </form>
    </AuthLayout>
  );
}
