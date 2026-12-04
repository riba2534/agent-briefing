import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, errorMessage, errorStatus } from '../api';
import { useSession } from '../session';
import type { AuthResponse, LoginRequest } from '../../shared/web-api';
import { usePageTitle } from '../components/hooks';
import { retryAfterSeconds, safeNextPath } from './lib/nav';
import '../styles/app.css';

/** 登录：用户名 + 密码。成功后回到 ?next= 指定的站内地址。 */
export default function LoginPage() {
  usePageTitle('登录');
  const { status, user, setAuth } = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNextPath(params.get('next'));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 被限速时，到这个时间点（毫秒）之前不能再提交 */
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (lockedUntil <= now) return;
    const t = window.setTimeout(() => setNow(Date.now()), 1000);
    return () => window.clearTimeout(t);
  }, [lockedUntil, now]);

  if (status === 'loading') return <div className="center-pad">加载中…</div>;
  if (user) return <Navigate to={next} replace />;

  const waitSec = Math.max(0, Math.ceil((lockedUntil - now) / 1000));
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
        const t = Date.now();
        setNow(t);
        setLockedUntil(t + sec * 1000);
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
    <div className="login-wrap">
      <form className="card login" onSubmit={(e) => void submit(e)} noValidate>
        <div className="logo">
          <i />
          <span>Agent Briefing</span>
        </div>
        <h1>登录</h1>
        <p className="muted login-lead">让 Agent 把方案做成网页，你在页面上批阅。</p>
        <label className="field">
          <span>用户名</span>
          <input
            className="input"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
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
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {waitSec > 0 ? (
          <p className="form-error" role="alert">
            尝试次数过多，请 {waitSec} 秒后再试
          </p>
        ) : error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="btn primary block" disabled={busy || waitSec > 0}>
          {busy ? '登录中…' : '登录'}
        </button>
        <p className="faint login-foot">没有账号？请向管理员索取邀请链接。</p>
      </form>
    </div>
  );
}
