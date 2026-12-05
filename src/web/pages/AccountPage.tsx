import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, errorCode, errorMessage } from '../api';
import { useSession } from '../session';
import { useToast } from '../ui/toast';
import { formatDateTime } from '../ui/format';
import { MarkLabel } from '../ui/StatusChip';
import type { ChangePasswordRequest } from '../../shared/web-api';
import { AppShell, useLogout } from '../components/AppShell';
import { Crumbs } from '../components/Crumbs';
import { usePageTitle } from '../components/hooks';
import { IconLogout } from '../components/icons';
import { adminHref, pendingLabel } from '../components/admin/nav';
import { PASSWORD_MIN } from '../../shared/account';
import { validatePasswordChange, type FieldErrors, type PasswordForm } from './lib/account';
import { InstallCard } from '../pwa/install';
import '../styles/admin.css';

/** 用户设置（/account）：账号信息、修改密码；管理员另有进入管理后台的卡片。 */
export default function AccountPage() {
  usePageTitle('用户设置');
  const { user, version, publicUrl } = useSession();
  const { busy: loggingOut, logout } = useLogout();
  if (!user) return null;

  return (
    <AppShell>
      <div className="settings">
        <Crumbs items={[{ to: '/', label: '全部空间' }, { label: '用户设置' }]} />
        <h1 className="settings-title">用户设置</h1>
        <p className="page-lead account-lead">账号信息和密码{user.isAdmin ? '；邀请码、申请和用户在管理后台' : ''}。</p>
        <div className="two-col">
          <div className="card set-card">
            <h3>账号</h3>
            <dl className="kv">
              <dt>用户名</dt>
              <dd>{user.username}</dd>
              <dt>邮箱</dt>
              <dd>{user.email ?? <span className="faint">未填写</span>}</dd>
              <dt>身份</dt>
              <dd>{user.isAdmin ? '管理员' : '普通用户'}</dd>
              <dt>注册时间</dt>
              <dd>{formatDateTime(user.createdAt)}</dd>
            </dl>
            <div className="card-actions">
              <button type="button" className="btn fill" onClick={() => void logout()} disabled={loggingOut}>
                <IconLogout />
                {loggingOut ? '正在退出…' : '退出登录'}
              </button>
            </div>
          </div>
          <PasswordCard username={user.username} />
        </div>
        <InstallCard publicUrl={publicUrl} />
        {user.isAdmin ? (
          <div className="admin-stack">
            <AdminEntryCard />
          </div>
        ) : null}
        <p className="version-line">Agent Briefing · 版本 {version || '未知'}</p>
      </div>
    </AppShell>
  );
}

function PasswordCard({ username }: { username: string }) {
  const toast = useToast();
  const [form, setForm] = useState<PasswordForm>({ current: '', next: '', confirm: '' });
  const [errors, setErrors] = useState<FieldErrors<keyof PasswordForm>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const errs = validatePasswordChange(form);
    setErrors(errs);
    setError(null);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const body: ChangePasswordRequest = { currentPassword: form.current, newPassword: form.next };
      await api('POST', '/api/web/account/password', body);
      setForm({ current: '', next: '', confirm: '' });
      toast('密码已修改，其他设备上的登录已退出');
    } catch (err) {
      if (errorCode(err) === 'wrong_password') setErrors({ current: errorMessage(err) });
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const field = (k: keyof PasswordForm, label: string, autoComplete: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        className={`input${errors[k] ? ' invalid' : ''}`}
        type="password"
        autoComplete={autoComplete}
        value={form[k]}
        aria-invalid={errors[k] ? true : undefined}
        onChange={(e) => {
          setForm((f) => ({ ...f, [k]: e.target.value }));
          if (errors[k]) setErrors((x) => ({ ...x, [k]: undefined }));
        }}
      />
      {errors[k] ? <small className="error-text">{errors[k]}</small> : null}
    </label>
  );

  return (
    <form className="card set-card" onSubmit={(e) => void submit(e)} noValidate>
      <h3>修改密码</h3>
      {/* 给密码管理器用的用户名字段 */}
      <input type="text" name="username" autoComplete="username" className="sr-only" tabIndex={-1} aria-hidden="true" value={username} readOnly />
      {field('current', '当前密码', 'current-password')}
      {field('next', `新密码（至少 ${PASSWORD_MIN} 位）`, 'new-password')}
      {field('confirm', '确认新密码', 'new-password')}
      {error ? <p className="form-error">{error}</p> : null}
      <div className="card-actions">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? '修改中…' : '修改密码'}
        </button>
        <span className="card-note">修改后其他设备需要重新登录</span>
      </div>
    </form>
  );
}

/** 管理员：进入管理后台（邀请码、申请、用户），带待处理申请数。 */
function AdminEntryCard() {
  const { adminPending: pending, inviteRequestsOpen } = useSession();
  return (
    <div className="card set-card admin-entry">
      <div className="grow">
        <h3>管理后台</h3>
        <p className="card-lead">邀请码、邀请申请和用户都在这里管理。网站不会发通知，有新申请时记得来处理。</p>
        <p className="admin-entry-stat">
          {pending > 0 ? (
            <MarkLabel kind="needs" tone="pending">
              {pendingLabel(pending)}
            </MarkLabel>
          ) : (
            <span className="faint">没有待处理的申请</span>
          )}
          <span className="faint">· 申请入口{inviteRequestsOpen ? '打开着' : '关着'}</span>
        </p>
      </div>
      <Link to={adminHref('requests')} className="btn primary">
        进入管理后台
      </Link>
    </div>
  );
}
