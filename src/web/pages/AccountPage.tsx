import { useId, useRef, useState, type FormEvent } from 'react';
import { api, errorCode, errorMessage } from '../api';
import { useSession } from '../session';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/toast';
import { formatDateTime, formatRelative } from '../ui/format';
import { MarkLabel, type MarkKind } from '../ui/StatusChip';
import type { ChangePasswordRequest, CreateInviteResponse, InviteDTO, UserDTO } from '../../shared/web-api';
import { AppShell, useLogout } from '../components/AppShell';
import { ConfirmDialog, FormFooter, useGuardedClose, useInitialFocus } from '../components/dialogs';
import { useApiGet, usePageTitle } from '../components/hooks';
import { IconLogout, IconPlus } from '../components/icons';
import { Groove, OnceBanner } from '../components/KeyCreated';
import { Loading, LoadError } from '../components/StateViews';
import { PASSWORD_MIN } from '../../shared/account';
import { validatePasswordChange, type FieldErrors, type PasswordForm } from './lib/account';
import { inviteStatus } from './lib/admin';

/** 用户设置（/account）：账号信息、修改密码；管理员另有邀请和用户列表。 */
export default function AccountPage() {
  usePageTitle('用户设置');
  const { user, version } = useSession();
  const { busy: loggingOut, logout } = useLogout();
  if (!user) return null;

  return (
    <AppShell>
      <div className="settings">
        <h1 className="settings-title">用户设置</h1>
        <p className="page-lead account-lead">账号信息和密码{user.isAdmin ? '；你是管理员，下面还有邀请和用户' : ''}。</p>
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
        {user.isAdmin ? (
          <div className="admin-stack">
            <InvitesCard />
            <UsersCard currentUserId={user.id} />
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

/* ---------------- 管理员：邀请 ---------------- */

/** 邀请状态的记号：未使用=光环（等对方注册），已使用=对勾，撤销或过期=空心圈。 */
const INVITE_MARK: Record<'pending' | 'reviewed' | 'archived', MarkKind> = { pending: 'halo', reviewed: 'done', archived: 'idle' };

function InvitesCard() {
  const toast = useToast();
  const invites = useApiGet<{ items: InviteDTO[] }>('/api/web/admin/invites');
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<InviteDTO | null>(null);
  const now = new Date();

  let body;
  if (invites.data) {
    body =
      invites.data.items.length === 0 ? (
        <p className="card-empty">还没有邀请。生成链接发给对方，对方打开后设置用户名和密码就能用。</p>
      ) : (
        <div className="lines">
          {invites.data.items.map((inv) => {
            const st = inviteStatus(inv, now);
            return (
              <div key={inv.id} className={`sess${st.tone === 'archived' ? ' is-dim' : ''}`}>
                <div className="sess-main">
                  <div className="sess-title">{inv.note || <span className="faint">（无备注）</span>}</div>
                  <div className="sess-sub" title={formatDateTime(inv.createdAt)}>
                    创建于 {formatRelative(inv.createdAt, now)}
                  </div>
                </div>
                <MarkLabel kind={INVITE_MARK[st.tone]} tone={st.tone === 'archived' ? 'archived' : undefined}>
                  {st.label}
                </MarkLabel>
                {inv.status === 'active' ? (
                  <button type="button" className="btn sm ghost sess-act" onClick={() => setRevoking(inv)}>
                    撤销
                  </button>
                ) : (
                  <span className="sess-act-ph" />
                )}
              </div>
            );
          })}
        </div>
      );
  } else if (invites.error) {
    body = <LoadError compact error={invites.error} onRetry={invites.reload} />;
  } else {
    body = <Loading />;
  }

  return (
    <div className="card set-card">
      <div className="card-head">
        <div>
          <h3>邀请</h3>
          <p className="card-lead">只有管理员能看到这一栏。邀请链接只能用一次，7 天后过期。</p>
        </div>
        <button type="button" className="btn sm primary" onClick={() => setCreating(true)}>
          <IconPlus /> 生成邀请链接
        </button>
      </div>
      {body}
      {creating ? <NewInviteDialog onCreated={invites.reload} onClose={() => setCreating(false)} /> : null}
      {revoking ? (
        <ConfirmDialog
          title="撤销邀请"
          confirmText="撤销"
          danger
          onClose={() => setRevoking(null)}
          onConfirm={async () => {
            await api('POST', `/api/web/admin/invites/${encodeURIComponent(revoking.id)}/revoke`);
            toast('邀请已撤销');
            invites.reload();
          }}
        >
          撤销后这条邀请链接立即失效{revoking.note ? `（备注：${revoking.note}）` : ''}。
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

/** 生成邀请：可填备注；生成后只显示一次链接。 */
function NewInviteDialog({ onCreated, onClose }: { onCreated: () => void; onClose: () => void }) {
  const formId = useId();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateInviteResponse | null>(null);
  const close = useGuardedClose(onClose, busy || created !== null);
  const input = useRef<HTMLInputElement>(null);
  useInitialFocus(input);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<CreateInviteResponse>('POST', '/api/web/admin/invites', { note: note.trim() || undefined });
      setCreated(res);
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <Modal
        key="created"
        title="邀请链接已生成"
        onClose={close}
        width={540}
        footer={
          <button type="button" className="btn primary" onClick={onClose}>
            我已保存
          </button>
        }
      >
        <OnceBanner>
          <b>链接只显示这一次。</b>
          <div className="sub">7 天内有效，只能注册一个账号。</div>
        </OnceBanner>
        <div className="groove-label">邀请链接</div>
        <Groove text={created.invite.registerUrl ?? ''} copyLabel="复制邀请链接" toastText="已复制链接" />
      </Modal>
    );
  }

  return (
    <Modal
      key="form"
      title="生成邀请链接"
      onClose={close}
      width={460}
      footer={<FormFooter formId={formId} busy={busy} onCancel={close} label="生成" busyLabel="生成中…" />}
    >
      <form id={formId} onSubmit={(e) => void submit(e)}>
        <label className="field">
          <span>备注（可选，只有管理员能看到）</span>
          <input
            className="input"
            value={note}
            maxLength={100}
            placeholder="例如：给朋友 A"
            autoComplete="off"
            ref={input}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

/* ---------------- 管理员：用户 ---------------- */

function UsersCard({ currentUserId }: { currentUserId: string }) {
  const users = useApiGet<{ items: UserDTO[] }>('/api/web/admin/users');
  let body;
  if (users.data) {
    body = (
      <div className="lines">
        {users.data.items.map((u) => (
          <div key={u.id} className="sess">
            <span className="sess-avatar" aria-hidden="true">
              {u.username.slice(0, 1).toUpperCase()}
            </span>
            <div className="sess-main">
              <div className="sess-title">
                {u.username}
                {u.id === currentUserId ? <span className="faint">（你）</span> : null}
              </div>
              <div className="sess-sub">{u.email ?? '未填写邮箱'}</div>
            </div>
            <span className={`chip${u.isAdmin ? '' : ' outline'}`}>{u.isAdmin ? '管理员' : '用户'}</span>
            <span className="sess-time" title={formatDateTime(u.createdAt)}>
              {formatRelative(u.createdAt)} 注册
            </span>
          </div>
        ))}
      </div>
    );
  } else if (users.error) {
    body = <LoadError compact error={users.error} onRetry={users.reload} />;
  } else {
    body = <Loading />;
  }
  return (
    <div className="card set-card">
      <h3>用户</h3>
      {body}
    </div>
  );
}
