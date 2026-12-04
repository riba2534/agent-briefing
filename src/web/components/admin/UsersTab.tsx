import { useId, useRef, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../../api';
import { Modal } from '../../ui/Modal';
import { useToast } from '../../ui/toast';
import { formatDateTime, formatRelative } from '../../ui/format';
import type { AdminUserDTO, AdminUserListResponse, DeleteUserRequest } from '../../../shared/web-api';
import { canDeleteUser, userInviteText } from '../../pages/lib/admin';
import { FormFooter, useGuardedClose, useInitialFocus } from '../dialogs';
import { useApiGet } from '../hooks';
import { Loading, LoadError } from '../StateViews';

const LIST_PATH = '/api/web/admin/users';

/** 用户 tab：全部用户和注册时用的邀请码；普通用户可以删除。 */
export function UsersTab({ currentUserId }: { currentUserId: string }) {
  const list = useApiGet<AdminUserListResponse>(LIST_PATH);
  const [deleting, setDeleting] = useState<AdminUserDTO | null>(null);
  const now = new Date();

  let body;
  if (list.data) {
    body = <UserTable items={list.data.items} currentUserId={currentUserId} now={now} onDelete={setDeleting} />;
  } else if (list.error) {
    body = <LoadError compact error={list.error} onRetry={list.reload} />;
  } else {
    body = <Loading />;
  }

  return (
    <>
      <div className="adm-bar">
        <p className="adm-bar-text">
          {list.data ? `共 ${list.data.items.length} 个账号。` : ''}删除用户会一并删除他的全部空间、页面和 key，不能恢复；管理员不能在这里删除。
        </p>
      </div>
      {body}
      {deleting ? <DeleteUserDialog user={deleting} onDeleted={list.reload} onClose={() => setDeleting(null)} /> : null}
    </>
  );
}

export interface UserTableProps {
  items: AdminUserDTO[];
  currentUserId: string;
  now: Date;
  onDelete: (u: AdminUserDTO) => void;
}

/** 用户列表：宽屏是纸面表格，窄屏折成卡片。 */
export function UserTable({ items, currentUserId, now, onDelete }: UserTableProps) {
  return (
    <div className="adm-table" role="table" aria-label="用户列表">
      <div className="usrow head" role="row">
        <div role="columnheader">用户</div>
        <div role="columnheader">身份</div>
        <div role="columnheader">注册时间</div>
        <div role="columnheader">注册时用的邀请码</div>
        <div role="columnheader">
          <span className="sr-only">操作</span>
        </div>
      </div>
      {items.map((u) => {
        const inv = userInviteText(u);
        return (
          <div key={u.id} className="usrow" role="row">
            <div className="us-user" role="cell">
              <span className="sess-avatar" aria-hidden="true">
                {u.username.slice(0, 1).toUpperCase()}
              </span>
              <div className="us-main">
                <div className="us-name">
                  {u.username}
                  {u.id === currentUserId ? <span className="faint">（你）</span> : null}
                </div>
                <div className="us-email">{u.email ?? '未填写邮箱'}</div>
              </div>
            </div>
            <div className="us-role" role="cell">
              <span className={`chip${u.isAdmin ? '' : ' outline'}`}>{u.isAdmin ? '管理员' : '用户'}</span>
            </div>
            <div className="us-time" role="cell" title={formatDateTime(u.createdAt)}>
              {formatRelative(u.createdAt, now)} 注册
            </div>
            <div className="us-invite" role="cell">
              <div className={u.invite?.code ? 'code-text' : u.invite ? undefined : 'faint'}>{inv.title}</div>
              {inv.note ? (
                <div className="us-invite-note" title={inv.note}>
                  {inv.note}
                </div>
              ) : null}
            </div>
            <div className="us-acts" role="cell">
              {canDeleteUser(u, currentUserId) ? (
                <button type="button" className="btn sm danger" aria-label={`删除用户 ${u.username}`} onClick={() => onDelete(u)}>
                  删除
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 删除用户：输入用户名确认。 */
function DeleteUserDialog({ user, onDeleted, onClose }: { user: AdminUserDTO; onDeleted: () => void; onClose: () => void }) {
  const toast = useToast();
  const formId = useId();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useGuardedClose(onClose, busy);
  const input = useRef<HTMLInputElement>(null);
  useInitialFocus(input);
  const matches = typed.trim() === user.username;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !matches) return;
    setBusy(true);
    setError(null);
    try {
      const body: DeleteUserRequest = { confirmUsername: typed.trim() };
      await api('DELETE', `${LIST_PATH}/${encodeURIComponent(user.id)}`, body);
      toast(`已删除用户「${user.username}」`);
      onDeleted();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="删除用户"
      onClose={close}
      width={480}
      footer={<FormFooter formId={formId} busy={busy} onCancel={close} label="永久删除" busyLabel="删除中…" danger disabled={!matches} />}
    >
      <form id={formId} onSubmit={(e) => void submit(e)}>
        <p className="dialog-text">
          将删除用户「{user.username}」和他的全部空间、页面、批阅记录和 API key，不能恢复。他的登录会立即失效，用他的 key 的 Agent 之后都会收到 401。
        </p>
        <label className="field">
          <span>
            输入用户名 <b className="confirm-name">{user.username}</b> 确认
          </span>
          <input
            ref={input}
            className="input"
            value={typed}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(e) => setTyped(e.target.value)}
          />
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
