import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, errorMessage, errorStatus } from '../api';
import { useSession } from '../session';
import type { AuthResponse, LoginRequest } from '../../shared/web-api';
import { AuthLayout } from '../components/AuthLayout';
import { usePageTitle, useRetryLock } from '../components/hooks';
import { Loading } from '../components/EmptyState';
import { retryAfterSeconds, safeNextPath, waitText } from './lib/nav';
import '../styles/app.css';

/** 登录：用户名 + 密码。成功后回到 ?next= 指定的站内地址。 */
export default function LoginPage() {
  usePageTitle('登录');
  const { status, user, setAuth, inviteRequestsOpen } = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNextPath(params.get('next'));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 被限速时的倒计时，归零前不能再提交 */
  const { waitSec, lock } = useRetryLock();

  if (status === 'loading') return <Loading block />;
  if (user) return <Navigate to={next} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || waitSec > 0) return;
    if (!username.trim() || !password) {
      setError('请输入用户名和密码');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body: LoginRequest = { username: username.trim(), password };
      const auth = await api<AuthResponse>('POST', '/api/web/login', body);
      setAuth(auth);
      navigate(next, { replace: true });
    } catch (err) {
      const sec = retryAfterSeconds(err);
      if (sec !== null) {
        lock(sec);
        setError(null);
      } else if (errorStatus(err) === 429) {
        setError('尝试次数过多，请稍后再试');
      } else {
        setError(errorMessage(err));
      }
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title={
        <>
          <span>Agent 写方案，</span>
          <span>你来拍板。</span>
        </>
      }
      lead="Agent 把需要你决定的事做成网页：看清它推荐什么，逐项选择、写下批注，一次提交。"
    >
      <form className="auth-card paper" onSubmit={(e) => void submit(e)} noValidate>
        <h2 className="auth-card-title">登录</h2>
        <label className="field">
          <span>用户名</span>
          <input
            className="input"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            autoFocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <label className="field">
          <span>密码</span>
          <input
            className="input"
            type="password"
            name="password"
            autoComplete="current-password"
            enterKeyHint="go"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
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
          {busy ? '登录中…' : '登录'}
        </button>
        <p className="auth-foot">
          没有账号？<Link to="/register">用邀请码注册</Link>
          {inviteRequestsOpen ? (
            <>
              <span className="auth-foot-sep" aria-hidden="true">
                ·
              </span>
              <Link to="/apply">申请邀请码</Link>
            </>
          ) : null}
        </p>
      </form>
    </AuthLayout>
  );
}
